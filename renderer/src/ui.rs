//! DOM layer: element handles + pure rendering helpers.
//!
//! All event *wiring* lives in `app.rs` (it needs the shared app state); this
//! module only owns "find elements by id" and "push state into the DOM".

use wasm_bindgen::JsCast;
use web_sys::{Document, HtmlElement, HtmlInputElement, HtmlTextAreaElement};

macro_rules! need {
    ($doc:expr, $id:expr, $ty:ty) => {{
        let el = $doc
            .get_element_by_id($id)
            .ok_or_else(|| format!("missing #{}", $id))?;
        el.dyn_into::<$ty>()
            .map_err(|_| format!("#{} is not a {}", $id, stringify!($ty)))?
    }};
}

/// Every DOM node the renderer drives. Ids mirror the classic client so the
/// two pages stay visually and structurally comparable.
pub struct Ui {
    pub score: HtmlElement,
    pub best: HtmlElement,
    pub mode_btn: HtmlElement,
    pub pause_btn: HtmlElement,
    pub reset_btn: HtmlElement,
    pub sound_btn: HtmlElement,
    pub overlay: HtmlElement,
    pub overlay_score: HtmlElement,
    pub restart_btn: HtmlElement,
    pub manual_controls: HtmlElement,
    pub pilot_pill: HtmlElement,
    pub bar_left: HtmlElement,
    pub bar_straight: HtmlElement,
    pub bar_right: HtmlElement,
    pub env_editor: HtmlTextAreaElement,
    pub auto_apply: HtmlInputElement,
    pub apply_btn: HtmlElement,
    pub run_count: HtmlElement,
    pub latency: HtmlElement,
    pub heard_chips: HtmlElement,
    pub pill_speed: HtmlElement,
    pub pill_theme: HtmlElement,
    pub pill_walls: HtmlElement,
    pub pill_obstacles: HtmlElement,
    pub pill_food: HtmlElement,
    pub pill_atmos: HtmlElement,
    pub pill_scene: HtmlElement,
    pub pill_clouds: HtmlElement,
    pub pill_time: HtmlElement,
    pub toast: HtmlElement,
    pub toast_msg: HtmlElement,
    pub engine_pill: HtmlElement,
    pub canvas: HtmlElement,
    pub api_out: HtmlElement,
    /// Hidden fatal-error banner; `show_error` reveals it with a message.
    pub fatal: HtmlElement,
    /// (button, attribute name, value) triples for the world-control buttons.
    /// Rows are generated from the world catalog at boot, so attr/val are
    /// owned Strings rather than 'static literals.
    pub wc_buttons: Vec<(HtmlElement, String, String)>,
    /// (button, direction index) for the d-pad.
    pub dpad_buttons: Vec<(HtmlElement, usize)>,
    /// (button, prompt text) for the vibe presets.
    pub vibe_buttons: Vec<(HtmlElement, String)>,
    /// Panels wired into the generic minimize utility (see `build_collapse`).
    pub collapse_panels: Vec<CollapsePanel>,
}

impl Ui {
    pub fn new(document: &Document) -> Result<Ui, String> {
        let ui = Ui {
            score: need!(document, "score-val", HtmlElement),
            best: need!(document, "best-val", HtmlElement),
            mode_btn: need!(document, "btn-mode", HtmlElement),
            pause_btn: need!(document, "btn-pause", HtmlElement),
            reset_btn: need!(document, "btn-reset", HtmlElement),
            sound_btn: need!(document, "btn-sound", HtmlElement),
            overlay: need!(document, "gameover-overlay", HtmlElement),
            overlay_score: need!(document, "gameover-score", HtmlElement),
            restart_btn: need!(document, "btn-restart-overlay", HtmlElement),
            manual_controls: need!(document, "manual-controls", HtmlElement),
            pilot_pill: need!(document, "pilot-action-pill", HtmlElement),
            bar_left: need!(document, "bar-left", HtmlElement),
            bar_straight: need!(document, "bar-straight", HtmlElement),
            bar_right: need!(document, "bar-right", HtmlElement),
            env_editor: need!(document, "env-editor", HtmlTextAreaElement),
            auto_apply: need!(document, "auto-apply", HtmlInputElement),
            apply_btn: need!(document, "btn-apply-env", HtmlElement),
            run_count: need!(document, "env-run-count", HtmlElement),
            latency: need!(document, "env-latency", HtmlElement),
            heard_chips: need!(document, "heard-chips", HtmlElement),
            pill_speed: need!(document, "pill-speed", HtmlElement),
            pill_theme: need!(document, "pill-theme", HtmlElement),
            pill_walls: need!(document, "pill-walls", HtmlElement),
            pill_obstacles: need!(document, "pill-obstacles", HtmlElement),
            pill_food: need!(document, "pill-food", HtmlElement),
            pill_atmos: need!(document, "pill-atmos", HtmlElement),
            pill_scene: need!(document, "pill-scene", HtmlElement),
            pill_clouds: need!(document, "pill-clouds", HtmlElement),
            pill_time: need!(document, "pill-time", HtmlElement),
            toast: need!(document, "toast", HtmlElement),
            toast_msg: need!(document, "toast-msg", HtmlElement),
            engine_pill: need!(document, "engine-pill", HtmlElement),
            canvas: need!(document, "game-canvas", HtmlElement),
            api_out: need!(document, "api-response", HtmlElement),
            fatal: need!(document, "fatal-error", HtmlElement),
            wc_buttons: Vec::new(),
            dpad_buttons: Vec::new(),
            vibe_buttons: Vec::new(),
            collapse_panels: Vec::new(),
        };

        let mut ui = ui;
        build_wc_rows(document);
        ui.wc_buttons = collect_wc_buttons(document);
        ui.dpad_buttons = collect_dpad_buttons(document);
        ui.vibe_buttons = collect_vibe_buttons(document);
        ui.collapse_panels = build_collapse(document);
        Ok(ui)
    }

    pub fn set_text(el: &HtmlElement, text: &str) {
        let _ = el.set_text_content(Some(text));
    }

    pub fn set_engine_pill(&self, label: &str) {
        Ui::set_text(&self.engine_pill, label);
    }

    /// Push the world pills + active states of the world-control buttons.
    pub fn sync_world_pills(&self, env: &crate::game::Env) {
        Ui::set_text(&self.pill_speed, env.speed.as_str());
        Ui::set_text(&self.pill_theme, env.theme.as_str());
        Ui::set_text(&self.pill_walls, env.walls.as_str());
        Ui::set_text(&self.pill_obstacles, env.obstacles.as_str());
        Ui::set_text(&self.pill_food, env.food.as_str());
        Ui::set_text(&self.pill_atmos, env.atmosphere.as_str());
        Ui::set_text(&self.pill_scene, env.scene.as_str());
        Ui::set_text(&self.pill_clouds, env.clouds.as_str());
        Ui::set_text(&self.pill_time, env.time.as_str());

        // (row attribute, current value) for every world-control axis.
        let current = [
            ("speed", env.speed.as_str()),
            ("theme", env.theme.as_str()),
            ("walls", env.walls.as_str()),
            ("obstacles", env.obstacles.as_str()),
            ("food", env.food.as_str()),
            ("atmosphere", env.atmosphere.as_str()),
            ("scene", env.scene.as_str()),
            ("clouds", env.clouds.as_str()),
            ("time", env.time.as_str()),
        ];
        for (btn, attr, val) in &self.wc_buttons {
            let now = current
                .iter()
                .find(|(a, _)| *a == attr.as_str())
                .map(|(_, v)| *v)
                .unwrap_or("");
            let on = val.as_str() == now;
            if on {
                swap_classes(
                    btn,
                    &["bg-cyan-500", "text-slate-950", "border-cyan-400", "font-bold"],
                    &["border-slate-700", "text-slate-300"],
                );
            } else {
                swap_classes(
                    btn,
                    &["border-slate-700", "text-slate-300"],
                    &["bg-cyan-500", "text-slate-950", "border-cyan-400", "font-bold"],
                );
            }
        }
    }

    /// "heard: turbo" chips under the editor (same markup as the classic page).
    pub fn render_heard_chips(&self, hits: &[String], muted: bool) {
        let mut html = String::new();
        if hits.is_empty() {
            if muted {
                html.push_str(
                    "<span class=\"px-2 py-0.5 rounded border bg-rose-500/15 text-rose-300 border-rose-500/30\">no cues matched — neural pilot only</span>",
                );
            }
        } else {
            for h in hits {
                html.push_str("<span class=\"px-2 py-0.5 rounded-full border bg-emerald-500/15 text-emerald-300 border-emerald-500/30\">heard: ");
                html.push_str(h);
                html.push_str("</span>");
            }
        }
        let _ = self.heard_chips.set_inner_html(&html);
    }

    pub fn show_overlay(&self, score: u32) {
        Ui::set_text(&self.overlay_score, &format!("Score: {score}"));
        swap_classes(&self.overlay, &[], &["hidden"]);
    }

    pub fn hide_overlay(&self) {
        swap_classes(&self.overlay, &["hidden"], &[]);
    }

    pub fn show_toast(&self, msg: &str) {
        Ui::set_text(&self.toast_msg, msg);
        swap_classes(&self.toast, &[], &["hidden"]);
    }

    pub fn hide_toast(&self) {
        swap_classes(&self.toast, &["hidden"], &[]);
    }

    pub fn set_mode_button(&self, ai_mode: bool) {
        Ui::set_text(
            &self.mode_btn,
            if ai_mode {
                "Mode: Server AI Pilot"
            } else {
                "Mode: Manual Play"
            },
        );
        if ai_mode {
            swap_classes(
                &self.mode_btn,
                &["bg-indigo-600", "hover:bg-indigo-500", "text-white"],
                &["bg-amber-500", "hover:bg-amber-400", "text-slate-950"],
            );
        } else {
            swap_classes(
                &self.mode_btn,
                &["bg-amber-500", "hover:bg-amber-400", "text-slate-950"],
                &["bg-indigo-600", "hover:bg-indigo-500", "text-white"],
            );
        }
        // Manual controls show only in manual mode.
        if self.manual_controls.class_list().contains("hidden") != ai_mode {
            let _ = self.manual_controls.class_list().toggle("hidden");
        }
    }

    pub fn sync_score(&self, score: u32, best: u32) {
        Ui::set_text(&self.score, &score.to_string());
        Ui::set_text(&self.best, &best.to_string());
    }

    pub fn set_pause_label(&self, paused: bool) {
        Ui::set_text(&self.pause_btn, if paused { "Resume" } else { "Pause" });
    }

    pub fn set_sound_label(&self, on: bool) {
        Ui::set_text(&self.sound_btn, if on { "Sound: on" } else { "Sound: off" });
    }

    /// Flip a collapsible panel (min-button or restore-chip click).
    pub fn toggle_collapse(&self, key: &str) {
        if let Some(p) = self.collapse_panels.iter().find(|p| p.key == key) {
            p.set_collapsed(!p.is_collapsed());
        }
    }

    /// Pilot bar: label + the three probability bars. Server probs order is
    /// [straight, left, right].
    pub fn set_pilot(&self, label: &str, probs: [f32; 3]) {
        Ui::set_text(&self.pilot_pill, label);
        let bars = [
            (&self.bar_straight, probs[0]),
            (&self.bar_left, probs[1]),
            (&self.bar_right, probs[2]),
        ];
        for (bar, p) in bars {
            let pct = (p.clamp(0.0, 1.0) * 100.0).round() as u32;
            let _ = bar.style().set_property("width", &format!("{pct}%"));
        }
    }

    /// Reveal the fatal-error banner (renderer could not start).
    pub fn show_error(&self, msg: &str) {
        Ui::set_text(&self.fatal, msg);
        swap_classes(&self.fatal, &[], &["hidden"]);
    }
}

/// One panel wired into the generic minimize utility.
#[derive(Clone)]
pub struct CollapsePanel {
    pub key: String,
    pub panel: HtmlElement,
    pub min_btn: HtmlElement,
    pub chip: HtmlElement,
    /// Optional companion swap while collapsed: (selector, class-when-open,
    /// class-when-collapsed) — e.g. the arena widening when the side panel
    /// collapses. Parsed from `data-collapsible-expand="#sel|from>to"`.
    expand: Option<(String, String, String)>,
}

impl CollapsePanel {
    pub fn is_collapsed(&self) -> bool {
        self.panel.class_list().contains("w-collapsed")
    }

    /// Collapse or expand: toggles the panel + restore chip, applies the
    /// companion class swap, and persists to localStorage.
    pub fn set_collapsed(&self, collapsed: bool) {
        let Some(doc) = web_sys::window().and_then(|w| w.document()) else {
            return;
        };
        if collapsed {
            swap_classes(&self.panel, &[], &["w-collapsed"]);
            swap_classes(&self.chip, &["hidden"], &[]);
            if let Some((sel, from, to)) = &self.expand {
                if let Some(el) = doc.query_selector(sel).ok().flatten() {
                    let cl = el.class_list();
                    let _ = cl.remove(&class_arr(&[from.as_str()]));
                    let _ = cl.add(&class_arr(&[to.as_str()]));
                }
            }
        } else {
            swap_classes(&self.panel, &["w-collapsed"], &[]);
            swap_classes(&self.chip, &[], &["hidden"]);
            if let Some((sel, from, to)) = &self.expand {
                if let Some(el) = doc.query_selector(sel).ok().flatten() {
                    let cl = el.class_list();
                    let _ = cl.remove(&class_arr(&[to.as_str()]));
                    let _ = cl.add(&class_arr(&[from.as_str()]));
                }
            }
        }
        if let Some(storage) = web_sys::window().and_then(|w| w.local_storage().ok().flatten()) {
            let _ = storage.set_item(
                &format!("worm-collapsed-{}", self.key),
                if collapsed { "1" } else { "0" },
            );
        }
    }
}

/// Wire the generic minimize utility: every `[data-collapsible]` panel gets
/// a min button (top-right) and a restore chip (in `#collapse-chips`); the
/// collapsed state persists in localStorage under `worm-collapsed-<key>`.
/// Panels may also swap a class on a companion element while collapsed via
/// `data-collapsible-expand="#selector|class-when-open>class-when-collapsed"`.
fn build_collapse(document: &Document) -> Vec<CollapsePanel> {
    let mut out = Vec::new();
    let nodes = match document.query_selector_all("[data-collapsible]") {
        Ok(n) => n,
        Err(_) => return out,
    };
    let chip_host = document.get_element_by_id("collapse-chips");
    for i in 0..nodes.length() {
        let Some(panel) = nodes.item(i).and_then(|e| e.dyn_into::<HtmlElement>().ok()) else {
            continue;
        };
        let Some(key) = panel.get_attribute("data-collapsible") else {
            continue;
        };
        let label = panel
            .get_attribute("data-collapsible-label")
            .unwrap_or_else(|| key.clone());
        let expand = panel
            .get_attribute("data-collapsible-expand")
            .and_then(|spec| {
                let mut parts = spec.split('|');
                let sel = parts.next()?.to_string();
                let mut swap = parts.next()?.split('>');
                let from = swap.next()?.to_string();
                let to = swap.next()?.to_string();
                Some((sel, from, to))
            });

        let _ = panel.class_list().add(&class_arr(&["w-host"]));

        let Ok(min_raw) = document.create_element("button") else {
            continue;
        };
        let Ok(min_btn) = min_raw.dyn_into::<HtmlElement>() else {
            continue;
        };
        let _ = min_btn.set_class_name("w-min-btn");
        let _ = min_btn.set_attribute("type", "button");
        let _ = min_btn.set_attribute("title", &format!("Minimize {label}"));
        let _ = min_btn.set_text_content(Some("\u{2013}"));
        let _ = panel.append_child(&min_btn);

        let Ok(chip_raw) = document.create_element("button") else {
            continue;
        };
        let Ok(chip) = chip_raw.dyn_into::<HtmlElement>() else {
            continue;
        };
        let _ = chip.set_class_name("w-restore-chip hidden");
        let _ = chip.set_attribute("type", "button");
        let _ = chip.set_attribute("data-for", &key);
        let _ = chip.set_text_content(Some(&format!("\u{25b8} {label}")));
        if let Some(host) = &chip_host {
            let _ = host.append_child(&chip);
        }

        let p = CollapsePanel {
            key: key.clone(),
            panel,
            min_btn,
            chip,
            expand,
        };
        let persisted = web_sys::window()
            .and_then(|w| w.local_storage().ok().flatten())
            .and_then(|s| s.get_item(&format!("worm-collapsed-{key}")).ok().flatten())
            .map(|v| v == "1")
            .unwrap_or(false);
        if persisted {
            p.set_collapsed(true);
        }
        out.push(p);
    }
    out
}

fn class_arr(items: &[&str]) -> js_sys::Array {
    let arr = js_sys::Array::new();
    for t in items {
        arr.push(&wasm_bindgen::JsValue::from_str(t));
    }
    arr
}

/// Swap CSS classes on an element. web-sys' `DomTokenList::add`/`remove`
/// take a `js_sys::Array` (not a single string), so build one here.
fn swap_classes(el: &HtmlElement, add: &[&str], remove: &[&str]) {
    let class_list = el.class_list();
    if !remove.is_empty() {
        let arr = js_sys::Array::new();
        for t in remove {
            arr.push(&wasm_bindgen::JsValue::from_str(t));
        }
        let _ = class_list.remove(&arr);
    }
    if !add.is_empty() {
        let arr = js_sys::Array::new();
        for t in add {
            arr.push(&wasm_bindgen::JsValue::from_str(t));
        }
        let _ = class_list.add(&arr);
    }
}

/// Generate the World Controls rows from the world catalog (`catalog.rs`):
/// one row per axis, one button per catalog entry. Called once at boot,
/// before `collect_wc_buttons`. Adding a catalog entry adds a button here
/// with no further UI work.
fn build_wc_rows(document: &Document) {
    use crate::catalog;

    let Some(container) = document
        .get_element_by_id("wc-rows")
        .and_then(|e| e.dyn_into::<HtmlElement>().ok())
    else {
        return;
    };

    // (data-attr, row label, [(value, button label)])
    let mut rows: Vec<(&str, &str, Vec<(&str, &str)>)> = Vec::new();
    rows.push((
        "speed",
        "Speed",
        vec![("SLOW", "Slow"), ("NORMAL", "Normal"), ("TURBO", "Turbo")],
    ));
    rows.push((
        "theme",
        "Theme",
        catalog::THEMES.iter().map(|t| (t.name, t.label)).collect(),
    ));
    rows.push((
        "walls",
        "Walls",
        vec![("SOLID", "Solid"), ("WRAP", "Wrap")],
    ));
    rows.push((
        "obstacles",
        "Obstacles",
        vec![("CLEAR", "Clear"), ("MAZE", "Maze")],
    ));
    rows.push((
        "food",
        "Food",
        vec![("SINGLE", "Single"), ("FEAST", "Feast"), ("FRENZY", "Frenzy")],
    ));
    rows.push((
        "atmosphere",
        "Atmos",
        catalog::ATMOSPHERES.iter().map(|a| (a.name, a.label)).collect(),
    ));
    rows.push((
        "scene",
        "Scene",
        catalog::SCENES.iter().map(|s| (s.name, s.label)).collect(),
    ));
    rows.push((
        "clouds",
        "Clouds",
        catalog::CLOUDS.iter().map(|c| (c.name, c.label)).collect(),
    ));
    rows.push((
        "time",
        "Time",
        catalog::TIMES.iter().map(|t| (t.name, t.label)).collect(),
    ));

    for (attr, label, values) in rows {
        let Ok(row) = document.create_element("div") else {
            continue;
        };
        let _ = row.set_class_name("wc-row flex items-center gap-1.5 flex-wrap");
        let _ = row.set_attribute("data-attr", attr);

        let Ok(span) = document.create_element("span") else {
            continue;
        };
        let _ = span.set_class_name("text-[10px] uppercase text-slate-500 w-16 shrink-0");
        let _ = span.set_text_content(Some(label));
        let _ = row.append_child(&span);

        for (val, vlabel) in values {
            let Ok(btn) = document.create_element("button") else {
                continue;
            };
            let _ = btn.set_class_name(
                "wc-btn px-2 py-0.5 rounded-md text-[11px] font-mono border border-slate-700 text-slate-300 hover:bg-slate-800 transition",
            );
            let _ = btn.set_attribute("data-val", val);
            let _ = btn.set_text_content(Some(vlabel));
            let _ = row.append_child(&btn);
        }
        let _ = container.append_child(&row);
    }
}

fn collect_wc_buttons(document: &Document) -> Vec<(HtmlElement, String, String)> {
    let mut out = Vec::new();
    let rows = document.query_selector_all(".wc-row");
    let Ok(rows) = rows else {
        return out;
    };
    for i in 0..rows.length() {
        let Some(row) = rows.item(i).and_then(|e| e.dyn_into::<HtmlElement>().ok()) else {
            continue;
        };
        // Rows come from `build_wc_rows`, so data-attr is always present;
        // skip anything malformed defensively.
        let Some(attr) = row.get_attribute("data-attr") else {
            continue;
        };
        let btns = row.query_selector_all(".wc-btn");
        let Ok(btns) = btns else { continue };
        for j in 0..btns.length() {
            let Some(btn) = btns.item(j).and_then(|e| e.dyn_into::<HtmlElement>().ok()) else {
                continue;
            };
            let Some(val) = btn.get_attribute("data-val") else {
                continue;
            };
            out.push((btn, attr.clone(), val));
        }
    }
    out
}

fn collect_dpad_buttons(document: &Document) -> Vec<(HtmlElement, usize)> {
    let mut out = Vec::new();
    let nodes = match document.query_selector_all(".dpad-btn") {
        Ok(n) => n,
        Err(_) => return out,
    };
    for i in 0..nodes.length() {
        let Some(el) = nodes.item(i).and_then(|e| e.dyn_into::<HtmlElement>().ok()) else {
            continue;
        };
        let dir = el.get_attribute("data-dir").unwrap_or_default();
        let idx = match dir.as_str() {
            "RIGHT" => 0,
            "DOWN" => 1,
            "LEFT" => 2,
            "UP" => 3,
            _ => continue,
        };
        out.push((el, idx));
    }
    out
}

fn collect_vibe_buttons(document: &Document) -> Vec<(HtmlElement, String)> {
    let mut out = Vec::new();
    let nodes = match document.query_selector_all(".vibe-btn") {
        Ok(n) => n,
        Err(_) => return out,
    };
    for i in 0..nodes.length() {
        let Some(el) = nodes.item(i).and_then(|e| e.dyn_into::<HtmlElement>().ok()) else {
            continue;
        };
        let prompt = el.get_attribute("data-prompt").unwrap_or_default();
        out.push((el, prompt));
    }
    out
}