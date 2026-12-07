//! The Worm Lab game simulation — a faithful port of the original JS client
//! engine (`ui/index.html`), rewritten in pure Rust so it compiles to wasm and
//! runs inside the renderer.
//!
//! This module is deliberately free of wasm/DOM dependencies: it is plain Rust
//! state + rules, which keeps it unit-testable on the host and easy to read.
//! The render + UI layers call into it once per game tick.

/// Board width in cells (same as the JS client).
pub const COLS: i32 = 22;
/// Board height in cells.
pub const ROWS: i32 = 16;
/// Movement directions indexed exactly like the JS client:
/// 0 = RIGHT, 1 = DOWN, 2 = LEFT, 3 = UP (grid coords, +y is "down" the board).
pub const DIRS: [(i32, i32); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];

/// A grid cell.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Pos {
    pub x: i32,
    pub y: i32,
}

/// Tick interval per speed setting (milliseconds), same table as the JS client.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Speed {
    Slow,
    Normal,
    Turbo,
}

impl Speed {
    pub fn tick_ms(self) -> u64 {
        match self {
            Speed::Slow => 155,
            Speed::Normal => 95,
            Speed::Turbo => 52,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Speed::Slow => "SLOW",
            Speed::Normal => "NORMAL",
            Speed::Turbo => "TURBO",
        }
    }
    pub fn parse(s: &str) -> Option<Speed> {
        match s {
            "SLOW" => Some(Speed::Slow),
            "NORMAL" => Some(Speed::Normal),
            "TURBO" => Some(Speed::Turbo),
            _ => None,
        }
    }
}

/// Generates the `as_str`/`parse` pair for a catalog-driven world axis.
macro_rules! world_axis {
    ($name:ident { $($variant:ident => $value:literal),+ $(,)? }) => {
        #[derive(Clone, Copy, PartialEq, Eq, Debug)]
        pub enum $name {
            $($variant),+
        }
        impl $name {
            pub fn as_str(self) -> &'static str {
                match self {
                    $($name::$variant => $value),+
                }
            }
            pub fn parse(s: &str) -> Option<Self> {
                match s {
                    $($value => Some($name::$variant)),+,
                    _ => None,
                }
            }
        }
    };
}

// Visual theme; drives palette + audio + aura (see `catalog.rs`).
world_axis!(Theme {
    Cyber => "CYBER",
    Matrix => "MATRIX",
    Garden => "GARDEN",
    Volcano => "VOLCANO",
    Arctic => "ARCTIC",
    Dusk => "DUSK",
    Christmas => "CHRISTMAS",
    Halloween => "HALLOWEEN",
    Thanksgiving => "THANKSGIVING",
    NewYear => "NEWYEAR",
    Valentine => "VALENTINE",
    StPatricks => "STPATRICK",
    Easter => "EASTER",
    July4 => "JULY4",
    Lunar => "LUNAR",
    Diwali => "DIWALI",
});

/// Edge behaviour: solid walls kill, wrap portals around.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Walls {
    Solid,
    Wrap,
}

impl Walls {
    pub fn as_str(self) -> &'static str {
        match self {
            Walls::Solid => "SOLID",
            Walls::Wrap => "WRAP",
        }
    }
    pub fn parse(s: &str) -> Option<Walls> {
        match s {
            "SOLID" => Some(Walls::Solid),
            "WRAP" => Some(Walls::Wrap),
            _ => None,
        }
    }
}

/// Obstacle layout.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Obstacles {
    Clear,
    Maze,
}

impl Obstacles {
    pub fn as_str(self) -> &'static str {
        match self {
            Obstacles::Clear => "CLEAR",
            Obstacles::Maze => "MAZE",
        }
    }
    pub fn parse(s: &str) -> Option<Obstacles> {
        match s {
            "CLEAR" => Some(Obstacles::Clear),
            "MAZE" => Some(Obstacles::Maze),
            _ => None,
        }
    }
}

/// How many apples are on the board at once.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum FoodMode {
    Single,
    Feast,
    Frenzy,
}

impl FoodMode {
    pub fn count(self) -> usize {
        match self {
            FoodMode::Single => 1,
            FoodMode::Feast => 6,
            FoodMode::Frenzy => 12,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            FoodMode::Single => "SINGLE",
            FoodMode::Feast => "FEAST",
            FoodMode::Frenzy => "FRENZY",
        }
    }
    pub fn parse(s: &str) -> Option<FoodMode> {
        match s {
            "SINGLE" => Some(FoodMode::Single),
            "FEAST" => Some(FoodMode::Feast),
            "FRENZY" => Some(FoodMode::Frenzy),
            _ => None,
        }
    }
}

// Cosmetic weather/mood overlay — particles, fog and sound modulation.
world_axis!(Atmosphere {
    Clear => "CLEAR",
    Rain => "RAIN",
    Storm => "STORM",
    Hurricane => "HURRICANE",
    Fog => "FOG",
    WetFog => "WETFOG",
    Eerie => "EERIE",
    Snow => "SNOW",
    Snowstorm => "SNOWSTORM",
    LavaRain => "LAVARAIN",
    Emberfall => "EMBERFALL",
    Petals => "PETALS",
    Fireflies => "FIREFLIES",
    Aurora => "AURORA",
    Meteors => "METEORS",
    Ashfall => "ASHFALL",
});

// Background scene dressing around the board.
world_axis!(Scene {
    Plaza => "PLAZA",
    City => "CITY",
    Canyon => "CANYON",
    Desert => "DESERT",
    Ocean => "OCEAN",
    Space => "SPACE",
    Forest => "FOREST",
    Mountain => "MOUNTAIN",
});

// Cloud genus in the sky (the ten WMO families + a clear-sky entry).
world_axis!(CloudKind {
    ClearSky => "NONE",
    Cirrus => "CIRRUS",
    Cirrocumulus => "CIRROCUMULUS",
    Cirrostratus => "CIRROSTRATUS",
    Altocumulus => "ALTOCUMULUS",
    Altostratus => "ALTOSTRATUS",
    Nimbostratus => "NIMBOSTRATUS",
    Cumulus => "CUMULUS",
    Stratus => "STRATUS",
    Stratocumulus => "STRATOCUMULUS",
    Cumulonimbus => "CUMULONIMBUS",
});

// Time of day: sky color, light rig, stars.
world_axis!(TimeOfDay {
    Dawn => "DAWN",
    Day => "DAY",
    Golden => "GOLDEN",
    Twilight => "TWILIGHT",
    Night => "NIGHT",
    Midnight => "MIDNIGHT",
    Blue => "BLUE",
});

/// The world attributes the director / world controls can change. The first
/// five are simulation axes; the rest are cosmetic catalog axes (see
/// `catalog.rs`) that never affect gameplay.
#[derive(Clone, Copy, Debug)]
pub struct Env {
    pub speed: Speed,
    pub theme: Theme,
    pub walls: Walls,
    pub obstacles: Obstacles,
    pub food: FoodMode,
    pub atmosphere: Atmosphere,
    pub scene: Scene,
    pub clouds: CloudKind,
    pub time: TimeOfDay,
}

impl Default for Env {
    fn default() -> Self {
        // Same starting world as the JS client (the boot prompt then restyles it).
        Env {
            speed: Speed::Turbo,
            theme: Theme::Cyber,
            walls: Walls::Wrap,
            obstacles: Obstacles::Clear,
            food: FoodMode::Feast,
            atmosphere: Atmosphere::Clear,
            scene: Scene::Plaza,
            clouds: CloudKind::Cumulus,
            time: TimeOfDay::Day,
        }
    }
}

/// One apple, with a per-apple pulse phase so they don't blink in sync.
#[derive(Clone, Copy)]
pub struct Food {
    pub pos: Pos,
    pub phase: f32,
}

/// A voxel-dust particle, simulated in board space (x/y in cells, z up).
#[derive(Clone, Copy)]
pub struct Particle {
    pub pos: [f32; 3],
    pub vel: [f32; 3],
    pub life: f32,
    pub color: [f32; 3],
    pub size: f32,
}

/// What a single tick did — the UI/audio layers react to these.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StepOutcome {
    /// Tick skipped (paused or game over).
    Idle,
    /// Worm moved without eating.
    Moved,
    /// Worm ate an apple at this cell.
    Ate { pos: Pos },
    /// Worm crashed. `respawned` is true in AI mode (auto-respawn keeps the
    /// page alive), false in manual mode (game-over overlay shows instead).
    Crashed { respawned: bool },
}

/// Small deterministic PRNG (splitmix64). The JS client used `Math.random`;
/// we roll our own 15-line generator instead of pulling in the `rand` crate,
/// which would cost hundreds of KB of the 2 MB wasm budget.
pub struct Rng(u64);

impl Rng {
    pub fn seeded(seed: u64) -> Self {
        Rng(seed | 1)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^ (z >> 31)
    }
    /// Uniform float in [0, 1).
    pub fn next_f32(&mut self) -> f32 {
        (self.next_u64() >> 40) as f32 / (1u32 << 24) as f32
    }
    /// Uniform float in [lo, hi).
    pub fn range_f32(&mut self, lo: f32, hi: f32) -> f32 {
        lo + self.next_f32() * (hi - lo)
    }
    /// Uniform integer in [lo, hi] inclusive.
    pub fn range_i32(&mut self, lo: i32, hi: i32) -> i32 {
        if hi <= lo {
            return lo;
        }
        lo + (self.next_u64() % (hi - lo + 1) as u64) as i32
    }
}

/// Pillar positions used by MAZE mode — the same symmetric layout as the JS
/// client, chosen so the center spawn is never trapped.
const MAZE_CANDIDATES: [Pos; 12] = [
    Pos { x: 5, y: 4 },
    Pos { x: 5, y: 5 },
    Pos { x: 5, y: 10 },
    Pos { x: 5, y: 11 },
    Pos { x: 16, y: 4 },
    Pos { x: 16, y: 5 },
    Pos { x: 16, y: 10 },
    Pos { x: 16, y: 11 },
    Pos { x: 10, y: 3 },
    Pos { x: 11, y: 3 },
    Pos { x: 10, y: 12 },
    Pos { x: 11, y: 12 },
];

/// Full game state. One `Game` per page; the render loop drives it.
pub struct Game {
    pub worm: Vec<Pos>,
    pub dir: usize,
    pub pending_dir: Option<usize>,
    pub foods: Vec<Food>,
    pub rocks: Vec<Pos>,
    pub particles: Vec<Particle>,
    pub score: u32,
    pub best: u32,
    pub ai_mode: bool,
    pub paused: bool,
    pub game_over: bool,
    pub env: Env,
    rng: Rng,
    /// Set when the worm crashed this tick; the app layer uses it to trigger
    /// screen shake / death burst. Cleared by the next successful tick.
    pub crashed_this_tick: bool,
}

impl Game {
    pub fn new(seed: u64) -> Self {
        let mut game = Game {
            worm: Vec::new(),
            dir: 0,
            pending_dir: None,
            foods: Vec::new(),
            rocks: Vec::new(),
            particles: Vec::new(),
            score: 0,
            best: 0,
            ai_mode: true,
            paused: false,
            game_over: false,
            env: Env::default(),
            rng: Rng::seeded(seed),
            crashed_this_tick: false,
        };
        game.reset();
        game
    }

    /// Reset the round (keeps `best` and the world settings), same as JS.
    pub fn reset(&mut self) {
        self.worm = vec![
            Pos { x: 10, y: 8 },
            Pos { x: 9, y: 8 },
            Pos { x: 8, y: 8 },
            Pos { x: 7, y: 8 },
        ];
        self.dir = 0;
        self.pending_dir = None;
        self.score = 0;
        self.game_over = false;
        self.particles.clear();
        self.crashed_this_tick = false;
        self.spawn_rocks();
        self.foods.clear();
        self.sync_food_count();
    }

    fn is_occupied(&self, x: i32, y: i32) -> bool {
        self.worm.iter().any(|s| s.x == x && s.y == y)
            || self.rocks.iter().any(|r| r.x == x && r.y == y)
            || self.foods.iter().any(|f| f.pos.x == x && f.pos.y == y)
    }

    /// Spawn (or clear) the MAZE rock pillars. Public because the app layer
    /// re-rolls the board live when the director flips obstacles CLEAR↔MAZE.
    pub fn spawn_rocks(&mut self) {
        self.rocks.clear();
        if self.env.obstacles != Obstacles::Maze {
            return;
        }
        for c in MAZE_CANDIDATES {
            if !self.worm.iter().any(|s| s.x == c.x && s.y == c.y) {
                self.rocks.push(c);
            }
        }
    }

    /// Keep the apple count matched to the food mode (spawn/despawn).
    pub fn sync_food_count(&mut self) {
        let target = self.env.food.count();
        while self.foods.len() > target {
            self.foods.pop();
        }
        let mut tries = 0;
        while self.foods.len() < target && tries < 200 {
            tries += 1;
            let x = self.rng.range_i32(0, COLS - 1);
            let y = self.rng.range_i32(0, ROWS - 1);
            if !self.is_occupied(x, y) {
                self.foods.push(Food {
                    pos: Pos { x, y },
                    phase: self.rng.range_f32(0.0, std::f32::consts::TAU),
                });
            }
        }
    }

    /// Next cell in direction `d`, wrapping when walls are portals.
    pub fn next_pos(&self, head: Pos, d: usize) -> Pos {
        let (dx, dy) = DIRS[d];
        let mut nx = head.x + dx;
        let mut ny = head.y + dy;
        if self.env.walls == Walls::Wrap {
            nx = nx.rem_euclid(COLS);
            ny = ny.rem_euclid(ROWS);
        }
        Pos { x: nx, y: ny }
    }

    /// Would moving to `pos` kill the worm? The tail tip is excluded because
    /// it moves away on the same tick (same rule as the JS client).
    pub fn is_danger(&self, pos: Pos) -> bool {
        if pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS {
            return true;
        }
        if self.rocks.iter().any(|r| r.x == pos.x && r.y == pos.y) {
            return true;
        }
        let n = self.worm.len();
        self.worm[..n.saturating_sub(1)]
            .iter()
            .any(|s| s.x == pos.x && s.y == pos.y)
    }

    /// The 8-dim sensor vector sent to the server-side autopilot brain:
    /// [danger ahead, danger left, danger right, food forward, food left,
    ///  food right, food behind, turbo].
    ///
    /// Identical math to the JS `computeSensors()` — the server MLP was
    /// trained against exactly this ordering.
    pub fn compute_sensors(&self) -> [f32; 8] {
        let head = self.worm[0];
        let d_s = self.dir;
        let d_l = (self.dir + 3) % 4;
        let d_r = (self.dir + 1) % 4;

        let danger_s = self.is_danger(self.next_pos(head, d_s)) as u8;
        let danger_l = self.is_danger(self.next_pos(head, d_l)) as u8;
        let danger_r = self.is_danger(self.next_pos(head, d_r)) as u8;

        // Nearest food by Manhattan distance (fallback: board center).
        let mut target = Pos { x: 10, y: 8 };
        let mut best_dist = i32::MAX;
        for f in &self.foods {
            let d = (f.pos.x - head.x).abs() + (f.pos.y - head.y).abs();
            if d < best_dist {
                best_dist = d;
                target = f.pos;
            }
        }
        let dx = target.x - head.x;
        let dy = target.y - head.y;
        // Project onto the local heading frame (forward dot, right dot).
        let (fx, fy) = DIRS[d_s];
        let (rx, ry) = DIRS[d_r];
        let fwd = dx * fx + dy * fy;
        let right = dx * rx + dy * ry;

        [
            danger_s as f32,
            danger_l as f32,
            danger_r as f32,
            if fwd > 0 { 1.0 } else { 0.0 },
            if right < 0 { 1.0 } else { 0.0 },
            if right > 0 { 1.0 } else { 0.0 },
            if fwd < 0 && right == 0 { 1.0 } else { 0.0 },
            if self.env.speed == Speed::Turbo {
                1.0
            } else {
                0.0
            },
        ]
    }

    /// Apply the brain's turn decision (AI mode) or a queued manual direction,
    /// then advance the worm one cell. Returns what happened so the app layer
    /// can play sounds, spawn dust and update the HUD.
    ///
    /// `action` is the server's `/api/step` answer: 0 = straight, 1 = left,
    /// 2 = right. In manual mode pass `None` and use `queue_dir` instead.
    pub fn step(&mut self, action: Option<usize>) -> StepOutcome {
        if self.paused || self.game_over {
            return StepOutcome::Idle;
        }
        self.crashed_this_tick = false;

        if self.ai_mode {
            match action {
                Some(1) => self.dir = (self.dir + 3) % 4, // LEFT
                Some(2) => self.dir = (self.dir + 1) % 4, // RIGHT
                _ => {}                                   // straight (or no answer yet)
            }
        } else if let Some(pending) = self.pending_dir.take() {
            // Prevent an instant 180-degree reversal.
            if (pending + 2) % 4 != self.dir {
                self.dir = pending;
            }
        }

        let next = self.next_pos(self.worm[0], self.dir);
        if self.is_danger(next) {
            if self.ai_mode {
                // Auto-respawn in AI mode so the page always stays alive.
                self.reset();
                self.crashed_this_tick = true;
                return StepOutcome::Crashed { respawned: true };
            }
            self.game_over = true;
            self.crashed_this_tick = true;
            return StepOutcome::Crashed { respawned: false };
        }

        self.worm.insert(0, next);
        if let Some(idx) = self
            .foods
            .iter()
            .position(|f| f.pos.x == next.x && f.pos.y == next.y)
        {
            self.foods.remove(idx);
            self.score += 10;
            if self.score > self.best {
                self.best = self.score;
            }
            self.sync_food_count();
            StepOutcome::Ate { pos: next }
        } else {
            self.worm.pop();
            StepOutcome::Moved
        }
    }

    /// Queue a manual direction (from keys / d-pad buttons).
    pub fn queue_dir(&mut self, dir: usize) {
        self.pending_dir = Some(dir);
    }

    /// Scatter 10 voxel-dust particles from a cell (eat burst / death burst).
    /// World space is board-centered: cell (x, y) → (x - COLS/2 + 0.5, z, y - ROWS/2 + 0.5).
    pub fn spawn_burst(&mut self, cell: Pos, z: f32, color: [f32; 3]) {
        for i in 0..10 {
            let ang = (std::f32::consts::TAU * i as f32) / 10.0 + self.rng.range_f32(0.0, 0.3);
            let sp = self.rng.range_f32(0.06, 0.16); // cells per frame
            self.particles.push(Particle {
                pos: [cell.x as f32 - COLS as f32 / 2.0 + 0.5, z, cell.y as f32 - ROWS as f32 / 2.0 + 0.5],
                vel: [ang.cos() * sp, self.rng.range_f32(0.04, 0.11), ang.sin() * sp],
                life: 1.0,
                color,
                size: self.rng.range_f32(0.08, 0.16),
            });
        }
    }

    /// Advance particle physics one render frame (frame-rate matched to the
    /// JS client's per-frame updates: life decays 0.06/frame).
    pub fn update_particles(&mut self) {
        let gravity = 0.006f32;
        let mut i = 0;
        while i < self.particles.len() {
            let p = &mut self.particles[i];
            p.pos[0] += p.vel[0];
            p.pos[1] += p.vel[1];
            p.pos[2] += p.vel[2];
            p.vel[1] -= gravity;
            if p.pos[1] < 0.02 {
                p.pos[1] = 0.02;
                p.vel[1] = -p.vel[1] * 0.4; // small bounce on the board
            }
            p.life -= 0.06;
            if p.life <= 0.0 {
                self.particles.swap_remove(i);
            } else {
                i += 1;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixed_game() -> Game {
        let mut g = Game::new(42);
        g.env.walls = Walls::Solid;
        g.env.obstacles = Obstacles::Clear;
        g.env.food = FoodMode::Single;
        g.sync_food_count();
        g
    }

    #[test]
    fn reset_spawns_worm_and_food() {
        let g = fixed_game();
        assert_eq!(g.worm.len(), 4);
        assert_eq!(g.worm[0], Pos { x: 10, y: 8 });
        assert_eq!(g.foods.len(), 1);
        assert_eq!(g.score, 0);
    }

    #[test]
    fn sensors_match_js_semantics() {
        let mut g = fixed_game();
        // Place food directly ahead of the head (facing RIGHT).
        g.foods.clear();
        g.foods.push(Food {
            pos: Pos { x: 13, y: 8 },
            phase: 0.0,
        });
        let s = g.compute_sensors();
        assert_eq!(s[3], 1.0, "food forward"); // fwd > 0
        assert_eq!(s[4], 0.0); // not to the left
        assert_eq!(s[5], 0.0); // not to the right
        assert_eq!(s[6], 0.0); // not behind
        // No danger in an open board.
        assert_eq!((s[0], s[1], s[2]), (0.0, 0.0, 0.0));
    }

    #[test]
    fn sensors_flag_danger_ahead_into_wall() {
        let mut g = fixed_game();
        // Head at (10,8) facing RIGHT; move it to the right edge.
        g.worm = vec![
            Pos { x: 21, y: 8 },
            Pos { x: 20, y: 8 },
            Pos { x: 19, y: 8 },
        ];
        let s = g.compute_sensors();
        assert_eq!(s[0], 1.0, "danger straight ahead at solid wall");
    }

    #[test]
    fn wrap_walls_never_report_oob_danger() {
        let mut g = Game::new(7);
        g.env.walls = Walls::Wrap;
        g.worm = vec![Pos { x: 21, y: 15 }, Pos { x: 20, y: 15 }, Pos { x: 19, y: 15 }];
        let next = g.next_pos(g.worm[0], 0); // RIGHT through the portal
        assert_eq!(next, Pos { x: 0, y: 15 });
        assert!(!g.is_danger(next));
    }

    #[test]
    fn eating_grows_and_scores() {
        let mut g = fixed_game();
        g.foods.clear();
        g.foods.push(Food {
            pos: Pos { x: 11, y: 8 },
            phase: 0.0,
        });
        let len_before = g.worm.len();
        let out = g.step(Some(0)); // straight into the apple
        assert_eq!(out, StepOutcome::Ate {
            pos: Pos { x: 11, y: 8 }
        });
        assert_eq!(g.worm.len(), len_before + 1);
        assert_eq!(g.score, 10);
        assert_eq!(g.best, 10);
    }

    #[test]
    fn crash_in_manual_mode_ends_game() {
        let mut g = fixed_game();
        g.ai_mode = false;
        g.worm = vec![Pos { x: 21, y: 8 }, Pos { x: 20, y: 8 }, Pos { x: 19, y: 8 }];
        let out = g.step(None);
        assert_eq!(out, StepOutcome::Crashed { respawned: false });
        assert!(g.game_over);
        // Further ticks are idle until respawn.
        assert_eq!(g.step(None), StepOutcome::Idle);
    }

    #[test]
    fn crash_in_ai_mode_auto_respawns() {
        let mut g = fixed_game();
        g.ai_mode = true;
        g.score = 30;
        g.worm = vec![Pos { x: 21, y: 8 }, Pos { x: 20, y: 8 }, Pos { x: 19, y: 8 }];
        let out = g.step(Some(0));
        assert_eq!(out, StepOutcome::Crashed { respawned: true });
        assert!(!g.game_over);
        assert_eq!(g.score, 0, "score resets on auto-respawn");
        assert_eq!(g.worm[0], Pos { x: 10, y: 8 });
    }

    #[test]
    fn manual_turn_rejects_180() {
        let mut g = fixed_game();
        g.ai_mode = false;
        g.dir = 0; // RIGHT
        g.queue_dir(2); // LEFT — instant reversal, must be ignored
        g.step(None);
        assert_eq!(g.dir, 0);
        g.queue_dir(1); // DOWN — legal
        g.step(None);
        assert_eq!(g.dir, 1);
    }

    #[test]
    fn maze_spawns_pillars_around_spawn() {
        let mut g = Game::new(3);
        g.env.obstacles = Obstacles::Maze;
        g.spawn_rocks();
        assert_eq!(g.rocks.len(), 12);
        // The center spawn column must stay clear.
        assert!(!g.rocks.iter().any(|r| r.x >= 7 && r.x <= 14 && r.y >= 6 && r.y <= 10));
    }

    #[test]
    fn particles_decay_and_are_removed() {
        let mut g = fixed_game();
        g.spawn_burst(Pos { x: 5, y: 5 }, 0.5, [1.0, 0.0, 0.0]);
        assert_eq!(g.particles.len(), 10);
        for _ in 0..20 {
            g.update_particles();
        }
        assert!(g.particles.is_empty(), "dust fully decays after ~17 frames");
    }
}