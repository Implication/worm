//! Application glue: the requestAnimationFrame loop, DOM input wiring,
//! server-side AI ticks (`/api/step`), and the world-director pipeline
//! (`/api/director`).
//!
//! Concurrency model: everything runs on the single wasm thread. Event
//! closures capture an `Rc<RefCell<App>>` and borrow it only for the
//! duration of a synchronous handler; fetch continuations spawned with
//! `spawn_local` never hold a borrow across an `await`. Closures are
//! converted to `js_sys::Function` once at wiring time (the event target
//! keeps them alive), so there are no per-frame allocations.

use std::cell::RefCell;
use std::rc::Rc;

use wasm_bindgen::closure::Closure;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;
use web_sys::{Document, Event, HtmlCanvasElement, KeyboardEvent, TouchEvent, Window};

use crate::audio::{Audio, Tone};
use crate::cues::{heard_cues, CueAttr};
use crate::game::{
    Atmosphere, CloudKind, FoodMode, Game, Obstacles, Scene, Speed, StepOutcome, Theme, TimeOfDay, Walls,
};
use crate::net::{post_director, post_step, DirectorPatch};
use crate::palette::Palette;
use crate::render::{build_frame, Gpu};
use crate::ui::Ui;

/// Quiet period after the last editor keystroke before auto-apply fires.
const AUTO_APPLY_DEBOUNCE_MS: f64 = 450.0;
/// Max game ticks per animation frame — a long tab sleep must not turn into
/// a death spiral of catch-up ticks.
const MAX_TICKS_PER_FRAME: u32 = 4;
/// Toast visibility window, ms.
const TOAST_MS: f64 = 2600.0;
/// Swipe distance (CSS px) below which a touch counts as a tap, not a swipe.
const SWIPE_MIN_PX: f64 = 24.0;

pub struct App {
    game: Game,
    gpu: Option<Gpu>,
    ui: Ui,
    audio: Audio,
    pal: Palette,
    doc: Document,
    win: Window,
    canvas: HtmlCanvasElement,
    start_ms: f64,
    last_frame_ms: f64,
    tick_acc_ms: f64,
    last_css_w: i32,
    // --- server AI pilot ---
    /// True while a `/api/step` request is in flight (at most one).
    ai_busy: bool,
    /// The pilot's answer to the *previous* tick — pipelined so the worm
    /// always has an action ready when a tick fires.
    last_action: Option<usize>,
    last_probs: [f32; 3],
    last_label: String,
    pilot_dirty: bool,
    latency_ms: u32,
    // --- world director ---
    director_busy: bool,
    env_dirty_since_ms: f64,
    env_pending_apply: bool,
    env_runs: u32,
    // --- fx / hud ---
    shake: f32,
    toast_until_ms: f64,
    hud_dirty: bool,
    touch_start: Option<(f64, f64)>,
    /// The self-rescheduling rAF callback (kept so we never reallocate it).
    raf_fn: Option<js_sys::Function>,
    /// Set once `start()` wraps the app; handlers use it to spawn futures.
    me: Option<Rc<RefCell<App>>>,
}

impl App {
    fn rc(&self) -> Rc<RefCell<App>> {
        self.me.clone().expect("App not started")
    }

    // ------------------------------------------------------------------
    // Frame loop
    // ------------------------------------------------------------------

    /// One animation frame: resize check, debounced auto-apply, toast
    /// expiry, game ticks, fx decay, HUD sync, render.
    fn frame(&mut self) {
        let now = js_sys::Date::now();
        let dt = (now - self.last_frame_ms).clamp(0.0, 100.0);
        self.last_frame_ms = now;

        // Canvas resize (cheap clientWidth poll beats a resize listener on
        // mobile, where layout can change without one firing).
        let css_w = self.canvas.client_width();
        if css_w != self.last_css_w {
            self.last_css_w = css_w;
            if let Some(gpu) = self.gpu.as_mut() {
                gpu.resize(&self.canvas);
            }
        }

        // Debounced auto-apply of the world prompt.
        if self.env_pending_apply && now - self.env_dirty_since_ms >= AUTO_APPLY_DEBOUNCE_MS {
            self.env_pending_apply = false;
            self.apply_editor();
        }

        // Toast expiry.
        if self.toast_until_ms > 0.0 && now >= self.toast_until_ms {
            self.toast_until_ms = 0.0;
            self.ui.hide_toast();
        }

        // Game ticks — fixed-step accumulator on the current speed.
        if !self.game.paused && !self.game.game_over {
            self.tick_acc_ms += dt;
            let tick_ms = self.game.env.speed.tick_ms() as f64;
            let mut n = 0;
            while self.tick_acc_ms >= tick_ms && n < MAX_TICKS_PER_FRAME {
                self.tick_acc_ms -= tick_ms;
                n += 1;
                self.tick();
            }
            if self.tick_acc_ms > tick_ms * MAX_TICKS_PER_FRAME as f64 {
                self.tick_acc_ms = 0.0; // hopeless backlog; resync
            }
        }

        // Per-frame fx decay.
        self.game.update_particles();
        if self.shake > 0.0 {
            self.shake = (self.shake - (dt * 0.0025) as f32).max(0.0);
        }

        // HUD sync — only when something actually changed.
        if self.hud_dirty {
            self.hud_dirty = false;
            self.ui.sync_score(self.game.score, self.game.best);
        }
        if self.pilot_dirty {
            self.pilot_dirty = false;
            self.ui.set_pilot(&self.last_label, self.last_probs);
            Ui::set_text(
                &self.ui.latency,
                &format!("{} ms", self.latency_ms),
            );
            Ui::set_text(
                &self.ui.api_out,
                &format!(
                    "last /api/step → {} · straight {:.0}% · left {:.0}% · right {:.0}% · {} ms",
                    self.last_label,
                    self.last_probs[0] * 100.0,
                    self.last_probs[1] * 100.0,
                    self.last_probs[2] * 100.0,
                    self.latency_ms
                ),
            );
        }

        // Render.
        if let Some(gpu) = self.gpu.as_mut() {
            let t = ((now - self.start_ms) / 1000.0) as f32;
            let frame = build_frame(&self.game, &self.pal, self.shake, t, gpu.aspect());
            let _ = gpu.render_frame(&frame);
        }
    }

    /// One simulation tick: consume the pipelined pilot answer, apply fx for
    /// the outcome, and fire the next inference request.
    fn tick(&mut self) {
        let action = if self.game.ai_mode {
            self.last_action.take()
        } else {
            None
        };
        let outcome = self.game.step(action);
        match outcome {
            StepOutcome::Ate { pos } => {
                self.audio.eat(self.game.env.theme.as_str(), self.game.score as usize);
                let color = self.pal.food;
                self.game.spawn_burst(pos, 0.55, color);
                self.hud_dirty = true;
            }
            StepOutcome::Crashed { respawned } => {
                self.audio.death(self.game.env.theme.as_str());
                if let Some(&head) = self.game.worm.first() {
                    let color = self.pal.head;
                    self.game.spawn_burst(head, 0.55, color);
                }
                self.shake = 1.0;
                if !respawned {
                    self.ui.show_overlay(self.game.score);
                }
                self.hud_dirty = true;
            }
            StepOutcome::Idle | StepOutcome::Moved => {}
        }

        // Fire the next inference so the answer is ready before the next
        // tick (pipelined: `last_action` feeds the *next* tick).
        if self.game.ai_mode && !self.ai_busy && !self.game.game_over {
            let sensors = self.game.compute_sensors();
            self.ai_busy = true;
            let me = self.rc();
            request_ai(me, sensors);
        }
    }

    // ------------------------------------------------------------------
    // Input handlers
    // ------------------------------------------------------------------

    fn on_key(&mut self, ev: &Event) {
        self.audio.unlock();
        let kb = match ev.clone().dyn_into::<KeyboardEvent>() {
            Ok(kb) => kb,
            Err(_) => return,
        };
        // Inside the prompt textarea, keys type normally; only the
        // Ctrl/Cmd+Enter shortcut applies the world prompt.
        let in_textarea = self
            .doc
            .active_element()
            .map(|el| el.tag_name() == "TEXTAREA")
            .unwrap_or(false);
        if in_textarea {
            if kb.key() == "Enter" && (kb.meta_key() || kb.ctrl_key()) {
                ev.prevent_default();
                self.apply_editor();
            }
            return;
        }
        let dir = match kb.key().as_str() {
            "ArrowRight" | "d" | "D" => Some(0),
            "ArrowDown" | "s" | "S" => Some(1),
            "ArrowLeft" | "a" | "A" => Some(2),
            "ArrowUp" | "w" | "W" => Some(3),
            _ => None,
        };
        if let Some(dir) = dir {
            if !self.game.ai_mode {
                ev.prevent_default();
                self.game.queue_dir(dir);
            }
        }
    }

    fn on_touch_start(&mut self, ev: &Event) {
        self.audio.unlock();
        // Swipes belong to the game, not the page scroll.
        ev.prevent_default();
        if let Ok(te) = ev.clone().dyn_into::<TouchEvent>() {
            let list = te.touches();
            if let Some(t) = list.item(0) {
                self.touch_start = Some((t.client_x() as f64, t.client_y() as f64));
            }
        }
    }

    fn on_touch_end(&mut self, ev: &Event) {
        let start = match self.touch_start.take() {
            Some(s) => s,
            None => return,
        };
        if let Ok(te) = ev.clone().dyn_into::<TouchEvent>() {
            let list = te.changed_touches();
            if let Some(t) = list.item(0) {
                let dx = t.client_x() as f64 - start.0;
                let dy = t.client_y() as f64 - start.1;
                if dx * dx + dy * dy < SWIPE_MIN_PX * SWIPE_MIN_PX {
                    return; // tap, not swipe
                }
                let dir = if dx.abs() > dy.abs() {
                    if dx > 0.0 {
                        0
                    } else {
                        2
                    }
                } else if dy > 0.0 {
                    1
                } else {
                    3
                };
                if !self.game.ai_mode {
                    self.game.queue_dir(dir);
                }
            }
        }
    }

    fn toggle_mode(&mut self) {
        self.game.ai_mode = !self.game.ai_mode;
        self.ui.set_mode_button(self.game.ai_mode);
        self.ui.hide_overlay();
        if self.game.ai_mode {
            if self.game.game_over {
                self.game.reset();
                self.hud_dirty = true;
            }
            self.last_action = None;
            if !self.ai_busy {
                let sensors = self.game.compute_sensors();
                self.ai_busy = true;
                let me = self.rc();
                request_ai(me, sensors);
            }
            self.toast("server pilot engaged — hands off the keyboard");
        } else {
            self.toast("manual play — arrows / WASD / swipe");
        }
    }

    fn toggle_pause(&mut self) {
        self.game.paused = !self.game.paused;
        self.ui.set_pause_label(self.game.paused);
        if self.game.paused {
            self.toast("paused");
        }
    }

    fn do_reset(&mut self) {
        self.audio.reset();
        self.game.reset();
        self.ui.hide_overlay();
        self.tick_acc_ms = 0.0;
        self.shake = 0.0;
        self.hud_dirty = true;
    }

    fn toggle_sound(&mut self) {
        let on = self.audio.toggle();
        self.ui.set_sound_label(on);
        if on {
            self.audio.tone(440.0, 0.06, Tone::Sine, 0.2);
        }
    }

    fn editor_touched(&mut self) {
        self.env_dirty_since_ms = js_sys::Date::now();
        self.env_pending_apply = self.ui.auto_apply.checked();
    }

    fn wc_click(&mut self, attr: &str, val: &str) {
        let mut changed = false;
        let mut theme_changed = false;
        let mut atmos_changed = false;
        match attr {
            "speed" => {
                if let Some(s) = Speed::parse(val) {
                    if self.game.env.speed != s {
                        self.game.env.speed = s;
                        changed = true;
                    }
                }
            }
            "theme" => {
                if let Some(t) = Theme::parse(val) {
                    if self.game.env.theme != t {
                        self.game.env.theme = t;
                        changed = true;
                        theme_changed = true;
                    }
                }
            }
            "atmosphere" => {
                if let Some(a) = Atmosphere::parse(val) {
                    if self.game.env.atmosphere != a {
                        self.game.env.atmosphere = a;
                        changed = true;
                        atmos_changed = true;
                    }
                }
            }
            "scene" => {
                if let Some(s) = Scene::parse(val) {
                    if self.game.env.scene != s {
                        self.game.env.scene = s;
                        changed = true;
                    }
                }
            }
            "clouds" => {
                if let Some(c) = CloudKind::parse(val) {
                    if self.game.env.clouds != c {
                        self.game.env.clouds = c;
                        changed = true;
                    }
                }
            }
            "time" => {
                if let Some(t) = TimeOfDay::parse(val) {
                    if self.game.env.time != t {
                        self.game.env.time = t;
                        changed = true;
                    }
                }
            }
            "walls" => {
                if let Some(w) = Walls::parse(val) {
                    if self.game.env.walls != w {
                        self.game.env.walls = w;
                        changed = true;
                    }
                }
            }
            "obstacles" => {
                if let Some(o) = Obstacles::parse(val) {
                    if self.game.env.obstacles != o {
                        self.game.env.obstacles = o;
                        self.game.spawn_rocks();
                        changed = true;
                    }
                }
            }
            "food" => {
                if let Some(f) = FoodMode::parse(val) {
                    if self.game.env.food != f {
                        self.game.env.food = f;
                        self.game.sync_food_count();
                        changed = true;
                    }
                }
            }
            _ => {}
        }
        if changed {
            self.pal = Palette::for_env(&self.game.env);
            self.ui.sync_world_pills(&self.game.env);
            if theme_changed {
                self.audio.theme_sting(self.game.env.theme.as_str());
            }
            if atmos_changed {
                self.audio.weather(self.game.env.atmosphere.as_str());
            }
            if !theme_changed && !atmos_changed {
                self.audio.tone(520.0, 0.09, Tone::Triangle, 0.16);
            }
        }
    }

    // ------------------------------------------------------------------
    // World prompt pipeline
    // ------------------------------------------------------------------

    fn apply_editor(&mut self) {
        if self.director_busy {
            return;
        }
        let text = self.ui.env_editor.value();
        if text.trim().is_empty() {
            self.toast("type a world prompt first");
            return;
        }
        // The deterministic cue layer applies locally right away (same as
        // the JS client); the neural director refines it when the server
        // answers.
        let (hits, chips) = heard_cues(&text);
        self.apply_hits(&hits);
        self.ui.render_heard_chips(&chips, chips.is_empty());
        self.director_busy = true;
        let me = self.rc();
        request_director(me, text);
    }

    /// Apply locally-matched cue hits (first match wins per attribute).
    fn apply_hits(&mut self, hits: &[(CueAttr, &'static str)]) {
        let mut changed = false;
        let mut theme_changed = false;
        let mut atmos_changed = false;
        for (attr, value) in hits {
            match attr {
                CueAttr::Speed => {
                    if let Some(s) = Speed::parse(value) {
                        if self.game.env.speed != s {
                            self.game.env.speed = s;
                            changed = true;
                        }
                    }
                }
                CueAttr::Theme => {
                    if let Some(t) = Theme::parse(value) {
                        if self.game.env.theme != t {
                            self.game.env.theme = t;
                            changed = true;
                            theme_changed = true;
                        }
                    }
                }
                CueAttr::Walls => {
                    if let Some(w) = Walls::parse(value) {
                        if self.game.env.walls != w {
                            self.game.env.walls = w;
                            changed = true;
                        }
                    }
                }
                CueAttr::Obstacles => {
                    if let Some(o) = Obstacles::parse(value) {
                        if self.game.env.obstacles != o {
                            self.game.env.obstacles = o;
                            self.game.spawn_rocks();
                            changed = true;
                        }
                    }
                }
                CueAttr::Food => {
                    if let Some(f) = FoodMode::parse(value) {
                        if self.game.env.food != f {
                            self.game.env.food = f;
                            self.game.sync_food_count();
                            changed = true;
                        }
                    }
                }
                CueAttr::Atmosphere => {
                    if let Some(a) = Atmosphere::parse(value) {
                        if self.game.env.atmosphere != a {
                            self.game.env.atmosphere = a;
                            changed = true;
                            atmos_changed = true;
                        }
                    }
                }
                CueAttr::Scene => {
                    if let Some(s) = Scene::parse(value) {
                        if self.game.env.scene != s {
                            self.game.env.scene = s;
                            changed = true;
                        }
                    }
                }
                CueAttr::Clouds => {
                    if let Some(c) = CloudKind::parse(value) {
                        if self.game.env.clouds != c {
                            self.game.env.clouds = c;
                            changed = true;
                        }
                    }
                }
                CueAttr::TimeOfDay => {
                    if let Some(t) = TimeOfDay::parse(value) {
                        if self.game.env.time != t {
                            self.game.env.time = t;
                            changed = true;
                        }
                    }
                }
            }
        }
        if changed {
            self.pal = Palette::for_env(&self.game.env);
            self.ui.sync_world_pills(&self.game.env);
            if theme_changed {
                self.audio.theme_sting(self.game.env.theme.as_str());
            }
            if atmos_changed {
                self.audio.weather(self.game.env.atmosphere.as_str());
            }
            if !theme_changed && !atmos_changed {
                self.audio.tone(520.0, 0.09, Tone::Triangle, 0.16);
            }
        }
    }

    /// Apply the server director's patch (values are enum names like
    /// "TURBO"/"CYBER"). Counts as one director run for the UI.
    fn apply_patch(&mut self, patch: &DirectorPatch) {
        let mut changed = false;
        let mut theme_changed = false;
        let mut atmos_changed = false;
        if let Some(s) = patch.speed.as_deref().and_then(Speed::parse) {
            if self.game.env.speed != s {
                self.game.env.speed = s;
                changed = true;
            }
        }
        if let Some(t) = patch.theme.as_deref().and_then(Theme::parse) {
            if self.game.env.theme != t {
                self.game.env.theme = t;
                changed = true;
                theme_changed = true;
            }
        }
        if let Some(w) = patch.walls.as_deref().and_then(Walls::parse) {
            if self.game.env.walls != w {
                self.game.env.walls = w;
                changed = true;
            }
        }
        if let Some(o) = patch.obstacles.as_deref().and_then(Obstacles::parse) {
            if self.game.env.obstacles != o {
                self.game.env.obstacles = o;
                self.game.spawn_rocks();
                changed = true;
            }
        }
        if let Some(f) = patch.food.as_deref().and_then(FoodMode::parse) {
            if self.game.env.food != f {
                self.game.env.food = f;
                self.game.sync_food_count();
                changed = true;
            }
        }
        if let Some(a) = patch.atmosphere.as_deref().and_then(Atmosphere::parse) {
            if self.game.env.atmosphere != a {
                self.game.env.atmosphere = a;
                changed = true;
                atmos_changed = true;
            }
        }
        if let Some(s) = patch.scene.as_deref().and_then(Scene::parse) {
            if self.game.env.scene != s {
                self.game.env.scene = s;
                changed = true;
            }
        }
        if let Some(c) = patch.clouds.as_deref().and_then(CloudKind::parse) {
            if self.game.env.clouds != c {
                self.game.env.clouds = c;
                changed = true;
            }
        }
        if let Some(t) = patch.time.as_deref().and_then(TimeOfDay::parse) {
            if self.game.env.time != t {
                self.game.env.time = t;
                changed = true;
            }
        }
        self.env_runs += 1;
        Ui::set_text(&self.ui.run_count, &self.env_runs.to_string());
        if changed {
            self.pal = Palette::for_env(&self.game.env);
            self.ui.sync_world_pills(&self.game.env);
            // Theme changes get the soft chord, atmosphere changes swap the
            // ambient bed; anything else keeps the neutral confirm blip.
            if theme_changed {
                self.audio.theme_sting(self.game.env.theme.as_str());
            }
            if atmos_changed {
                self.audio.weather(self.game.env.atmosphere.as_str());
            }
            if !theme_changed && !atmos_changed {
                self.audio.tone(520.0, 0.1, Tone::Triangle, 0.18);
            }
        }
    }

    fn toast(&mut self, msg: &str) {
        self.ui.show_toast(msg);
        self.toast_until_ms = js_sys::Date::now() + TOAST_MS;
    }
}

// ----------------------------------------------------------------------
// Async server requests (spawned futures; never hold a borrow across await)
// ----------------------------------------------------------------------

fn request_ai(app: Rc<RefCell<App>>, sensors: [f32; 8]) {
    spawn_local(async move {
        let t0 = js_sys::Date::now();
        let result = post_step(sensors).await;
        let mut a = app.borrow_mut();
        a.ai_busy = false;
        match result {
            Ok(resp) => {
                a.latency_ms = (js_sys::Date::now() - t0) as u32;
                a.last_action = Some(resp.action);
                a.last_probs = resp.probs;
                a.last_label = resp.label;
                a.pilot_dirty = true;
            }
            Err(e) => {
                a.last_label = "pilot unreachable".to_string();
                a.pilot_dirty = true;
                web_sys::console::warn_1(&format!("/api/step failed: {e}").into());
            }
        }
    });
}

fn request_director(app: Rc<RefCell<App>>, text: String) {
    spawn_local(async move {
        let result = post_director(&text).await;
        let mut a = app.borrow_mut();
        a.director_busy = false;
        match result {
            Ok(patch) => a.apply_patch(&patch),
            Err(e) => a.toast(&format!("director unreachable: {e}")),
        }
    });
}

// ----------------------------------------------------------------------
// Event wiring
// ----------------------------------------------------------------------

fn ev_fn<C: FnMut(Event) + 'static>(f: C) -> js_sys::Function {
    Closure::wrap(Box::new(f) as Box<dyn FnMut(Event)>)
        .into_js_value()
        .dyn_into::<js_sys::Function>()
        .expect("event closure converts to a JS function")
}

fn listen(target: &web_sys::EventTarget, kind: &str, f: &js_sys::Function) {
    let _ = target.add_event_listener_with_callback(kind, f);
}

fn wire_events(app: &Rc<RefCell<App>>) {
    let win = app.borrow().win.clone();
    let canvas = app.borrow().canvas.clone();
    let mode_btn = app.borrow().ui.mode_btn.clone();
    let pause_btn = app.borrow().ui.pause_btn.clone();
    let reset_btn = app.borrow().ui.reset_btn.clone();
    let sound_btn = app.borrow().ui.sound_btn.clone();
    let restart_btn = app.borrow().ui.restart_btn.clone();
    let apply_btn = app.borrow().ui.apply_btn.clone();
    let env_editor = app.borrow().ui.env_editor.clone();
    let wc_buttons = app.borrow().ui.wc_buttons.clone();
    let dpad_buttons = app.borrow().ui.dpad_buttons.clone();
    let vibe_buttons = app.borrow().ui.vibe_buttons.clone();

    // Keyboard.
    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| a.borrow_mut().on_key(&ev));
    listen(&win, "keydown", &f);

    // Touch swipe on the canvas.
    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| a.borrow_mut().on_touch_start(&ev));
    listen(&canvas, "touchstart", &f);
    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| a.borrow_mut().on_touch_end(&ev));
    listen(&canvas, "touchend", &f);

    // Top buttons.
    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| {
        ev.prevent_default();
        let mut g = a.borrow_mut();
        g.audio.unlock();
        g.toggle_mode();
    });
    listen(&mode_btn, "click", &f);

    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| {
        ev.prevent_default();
        let mut g = a.borrow_mut();
        g.audio.unlock();
        g.toggle_pause();
    });
    listen(&pause_btn, "click", &f);

    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| {
        ev.prevent_default();
        let mut g = a.borrow_mut();
        g.audio.unlock();
        g.do_reset();
    });
    listen(&reset_btn, "click", &f);

    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| {
        ev.prevent_default();
        let mut g = a.borrow_mut();
        g.audio.unlock();
        g.toggle_sound();
    });
    listen(&sound_btn, "click", &f);

    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| {
        ev.prevent_default();
        let mut g = a.borrow_mut();
        g.audio.unlock();
        g.do_reset();
    });
    listen(&restart_btn, "click", &f);

    // World prompt: apply button + editor debounce.
    let a = Rc::clone(app);
    let f = ev_fn(move |ev: Event| {
        ev.prevent_default();
        let mut g = a.borrow_mut();
        g.audio.unlock();
        g.apply_editor();
    });
    listen(&apply_btn, "click", &f);

    let a = Rc::clone(app);
    let f = ev_fn(move |_ev: Event| a.borrow_mut().editor_touched());
    listen(&env_editor, "input", &f);

    // World-editor pill buttons.
    for (el, attr, val) in wc_buttons {
        let a = Rc::clone(app);
        let f = ev_fn(move |ev: Event| {
            ev.prevent_default();
            let mut g = a.borrow_mut();
            g.audio.unlock();
            g.wc_click(&attr, &val);
        });
        listen(&el, "click", &f);
    }

    // D-pad (manual mode).
    for (el, dir) in dpad_buttons {
        let a = Rc::clone(app);
        let f = ev_fn(move |ev: Event| {
            ev.prevent_default();
            let mut g = a.borrow_mut();
            g.audio.unlock();
            if !g.game.ai_mode {
                g.game.queue_dir(dir);
            }
        });
        listen(&el, "pointerdown", &f);
    }

    // Curated vibe prompts: fill the editor and apply immediately.
    for (el, prompt) in vibe_buttons {
        let a = Rc::clone(app);
        let f = ev_fn(move |ev: Event| {
            ev.prevent_default();
            let mut g = a.borrow_mut();
            g.audio.unlock();
            g.ui.env_editor.set_value(&prompt);
            g.apply_editor();
        });
        listen(&el, "click", &f);
    }

    // Generic minimize utility: min button + restore chip per panel.
    for panel in app.borrow().ui.collapse_panels.clone() {
        let key = panel.key.clone();
        let a = Rc::clone(app);
        let f = ev_fn(move |_ev: Event| a.borrow_mut().ui.toggle_collapse(&key));
        listen(&panel.min_btn, "click", &f);

        let key = panel.key.clone();
        let a = Rc::clone(app);
        let f = ev_fn(move |_ev: Event| a.borrow_mut().ui.toggle_collapse(&key));
        listen(&panel.chip, "click", &f);
    }
}

// ----------------------------------------------------------------------
// Boot
// ----------------------------------------------------------------------

/// Build the app, initialise the GPU, wire events, and start the frame loop.
/// Called from `lib.rs` via `#[wasm_bindgen(start)]`.
pub async fn start() -> Result<(), String> {
    let win = web_sys::window().ok_or_else(|| "no window".to_string())?;
    let doc = win.document().ok_or_else(|| "no document".to_string())?;
    let ui = Ui::new(&doc)?;
    let canvas: HtmlCanvasElement = ui
        .canvas
        .clone()
        .dyn_into::<HtmlCanvasElement>()
        .map_err(|_| "#game-canvas is not a <canvas>".to_string())?;

    let now = js_sys::Date::now();
    let game = Game::new(now as u64);
    let pal = Palette::for_env(&game.env);
    let app = App {
        game,
        gpu: None,
        ui,
        audio: Audio::new(),
        pal,
        doc,
        win: win.clone(),
        canvas: canvas.clone(),
        start_ms: now,
        last_frame_ms: now,
        tick_acc_ms: 0.0,
        last_css_w: -1,
        ai_busy: false,
        last_action: None,
        last_probs: [0.0, 0.0, 0.0],
        last_label: String::new(),
        pilot_dirty: false,
        latency_ms: 0,
        director_busy: false,
        env_dirty_since_ms: 0.0,
        env_pending_apply: false,
        env_runs: 0,
        shake: 0.0,
        toast_until_ms: 0.0,
        hud_dirty: true,
        touch_start: None,
        raf_fn: None,
        me: None,
    };

    // GPU init is async (adapter/device requests). WebGPU is preferred and
    // wgpu falls back to WebGL2 automatically when `navigator.gpu` is absent.
    let mut app = app;
    match Gpu::init(&canvas).await {
        Ok(gpu) => {
            app.ui
                .set_engine_pill(&format!("rust · wgpu · {}", gpu.backend_name));
            app.gpu = Some(gpu);
        }
        Err(e) => {
            app.ui.show_error(&e);
            return Err(e);
        }
    }

    let app = Rc::new(RefCell::new(app));
    app.borrow_mut().me = Some(Rc::clone(&app));
    wire_events(&app);

    // Kick off the first inference + the frame loop.
    {
        let mut a = app.borrow_mut();
        if a.game.ai_mode {
            let sensors = a.game.compute_sensors();
            a.ai_busy = true;
            let me = a.rc();
            request_ai(me, sensors);
        }
    }
    {
        let a2 = Rc::clone(&app);
        let cb = Closure::wrap(Box::new(move || {
            {
                let mut g = a2.borrow_mut();
                g.frame();
            }
            // Reschedule (the borrow above is dropped before this runs).
            let (f, win) = {
                let g = a2.borrow();
                (g.raf_fn.clone(), g.win.clone())
            };
            if let Some(f) = f {
                let _ = win.request_animation_frame(&f);
            }
        }) as Box<dyn FnMut()>);
        let f: js_sys::Function = cb
            .into_js_value()
            .dyn_into()
            .map_err(|_| "rAF closure conversion failed".to_string())?;
        app.borrow_mut().raf_fn = Some(f.clone());
        let _ = win.request_animation_frame(&f);
    }
    Ok(())
}