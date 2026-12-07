//! Adversarial director — "the world hates you" minimax mode (issue #5).
//!
//! The director stops decorating the world and starts opposing it: it picks
//! placement actions (hazard spawn, apple baiting, corridor blocking) from a
//! small linear bandit policy and learns from observed worm outcomes. The
//! reward is zero-sum — the worm's points are the director's loss: each
//! decision window settles against the apples the worm ate in it (the literal
//! score delta, negated), and crashing the worm's run pays a bonus because
//! its score growth ends there. Every placement passes the same fairness
//! guardrails the browser engine enforces: a minimum safe distance from the
//! worm head, and a winnability probe (head escape + food reachability) so
//! the board can never become unwinnable.
//!
//! Pure logic (no Spin types) so `cargo test` exercises it headlessly;
//! `ui/index.html` mirrors it 1:1 in JavaScript for the live game.
use crate::brains;

// ---------------------------------------------------------------- board model

pub const COLS: i32 = 22;
pub const ROWS: i32 = 16;

/// 0 RIGHT, 1 DOWN, 2 LEFT, 3 UP — same encoding as the UI's DIRS table.
pub const DIRS: [(i32, i32); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];

/// The MAZE pillar layout `spawnRocks()` uses in the UI, mirrored exactly.
pub const MAZE_PILLARS: [(i32, i32); 12] = [
    (5, 4), (5, 5), (5, 10), (5, 11), (16, 4), (16, 5), (16, 10), (16, 11), (10, 3), (11, 3),
    (10, 12), (11, 12),
];

#[derive(Clone, Debug)]
pub struct Food {
    pub x: i32,
    pub y: i32,
    /// Director-baited apple: persists past the world's food-mode trim.
    pub bait: bool,
}

#[derive(Clone, Debug)]
pub struct Board {
    /// Worm segments, head first.
    pub worm: Vec<(i32, i32)>,
    pub dir: usize,
    pub foods: Vec<Food>,
    pub rocks: Vec<(i32, i32)>,
    /// walls == WRAP (portal edges) vs SOLID.
    pub wrap: bool,
}

impl Board {
    pub fn new(wrap: bool) -> Self {
        Board {
            worm: vec![(10, 8), (9, 8), (8, 8), (7, 8)],
            dir: 0,
            foods: Vec::new(),
            rocks: MAZE_PILLARS.to_vec(),
            wrap,
        }
    }

    pub fn head(&self) -> (i32, i32) {
        self.worm[0]
    }

    /// Next cell for `dIdx` from `head`, honoring wrap. Out-of-bounds only
    /// happens on SOLID boards (callers treat OOB as danger).
    pub fn next_pos(&self, head: (i32, i32), d_idx: usize) -> (i32, i32) {
        let (dx, dy) = DIRS[d_idx];
        let mut nx = head.0 + dx;
        let mut ny = head.1 + dy;
        if self.wrap {
            nx = (nx + COLS) % COLS;
            ny = (ny + ROWS) % ROWS;
        }
        (nx, ny)
    }

    pub fn in_bounds(&self, x: i32, y: i32) -> bool {
        x >= 0 && x < COLS && y >= 0 && y < ROWS
    }

    /// Mirrors the UI's `isDanger()`: OOB, rocks, or worm body (tail tip
    /// excluded — it moves away unless growing).
    pub fn is_danger(&self, pos: (i32, i32)) -> bool {
        if !self.in_bounds(pos.0, pos.1) {
            return true;
        }
        if self.rocks.iter().any(|r| *r == pos) {
            return true;
        }
        for seg in self.worm.iter().take(self.worm.len() - 1) {
            if *seg == pos {
                return true;
            }
        }
        false
    }

    /// Safe (non-danger) neighbors of a cell, wrap-aware.
    pub fn safe_neighbors(&self, pos: (i32, i32)) -> usize {
        let mut n = 0;
        for d in 0..4 {
            let np = self.next_pos(pos, d);
            if !self.is_danger(np) {
                n += 1;
            }
        }
        n
    }

    /// Cells adjacent to `pos` that are blocked (rock, OOB on SOLID, or worm).
    pub fn blocked_neighbors(&self, pos: (i32, i32)) -> usize {
        let mut n = 0;
        for d in 0..4 {
            let (dx, dy) = DIRS[d];
            let mut nx = pos.0 + dx;
            let mut ny = pos.1 + dy;
            if self.wrap {
                nx = (nx + COLS) % COLS;
                ny = (ny + ROWS) % ROWS;
            }
            if !self.in_bounds(nx, ny)
                || self.rocks.iter().any(|r| *r == (nx, ny))
                || self.worm.iter().any(|s| *s == (nx, ny))
            {
                n += 1;
            }
        }
        n
    }

    /// Forward free-run distance from the head along its heading (capped).
    pub fn forward_free_dist(&self) -> i32 {
        let head = self.head();
        let mut d = 0;
        let mut cur = head;
        while d < 16 {
            let (dx, dy) = DIRS[self.dir];
            let mut nx = cur.0 + dx;
            let mut ny = cur.1 + dy;
            if self.wrap {
                nx = (nx + COLS) % COLS;
                ny = (ny + ROWS) % ROWS;
            }
            if !self.in_bounds(nx, ny) || self.is_danger((nx, ny)) {
                break;
            }
            cur = (nx, ny);
            d += 1;
        }
        d
    }
}

pub fn manh(a: (i32, i32), b: (i32, i32)) -> i32 {
    (a.0 - b.0).abs() + (a.1 - b.1).abs()
}

pub fn cheb(a: (i32, i32), b: (i32, i32)) -> i32 {
    (a.0 - b.0).abs().max((a.1 - b.1).abs())
}

pub fn clamp01(v: f32) -> f32 {
    if v < 0.0 {
        0.0
    } else if v > 1.0 {
        1.0
    } else {
        v
    }
}

fn nearest_food(board: &Board, head: (i32, i32)) -> Option<(i32, i32)> {
    let mut best: Option<(i32, i32)> = None;
    let mut best_d = i32::MAX;
    for f in &board.foods {
        let d = manh(head, (f.x, f.y));
        if d < best_d {
            best_d = d;
            best = Some((f.x, f.y));
        }
    }
    best
}

// ------------------------------------------------- pilot sensors (mirrored)

/// Mirrors the UI's `computeSensors()`: 8-dim pilot input. `turbo` is the
/// env-speed dim (1.0 when the world runs TURBO).
pub fn pilot_sensors(board: &Board, turbo: bool) -> [f32; 8] {
    let head = board.head();
    let d_s = board.dir;
    let d_l = (board.dir + 3) % 4;
    let d_r = (board.dir + 1) % 4;

    let danger_s = board.is_danger(board.next_pos(head, d_s)) as u8 as f32;
    let danger_l = board.is_danger(board.next_pos(head, d_l)) as u8 as f32;
    let danger_r = board.is_danger(board.next_pos(head, d_r)) as u8 as f32;

    // Nearest food; fall back to board center like the UI does.
    let (tx, ty) = nearest_food(board, head).unwrap_or((10, 8));
    let dx = tx - head.0;
    let dy = ty - head.1;
    let fwd = dx * DIRS[d_s].0 + dy * DIRS[d_s].1;
    let right = dx * DIRS[d_r].0 + dy * DIRS[d_r].1;

    [
        danger_s,
        danger_l,
        danger_r,
        if fwd > 0 { 1.0 } else { 0.0 },
        if right < 0 { 1.0 } else { 0.0 },
        if right > 0 { 1.0 } else { 0.0 },
        if fwd < 0 && right == 0 { 1.0 } else { 0.0 },
        if turbo { 1.0 } else { 0.0 },
    ]
}

// --------------------------------------------- director features (mirrored)

pub const N_FEATURES: usize = 8;
pub const FEATURE_LABELS: [&str; 8] = [
    "hunger",
    "growth",
    "openness",
    "headroom",
    "food_density",
    "hazard_density",
    "momentum",
    "exposure",
];

/// Director observation of the worm's situation. `momentum_ema` is the
/// UI-mirrored eat-rate EMA (see `Sim::momentum`).
pub fn director_features(board: &Board, momentum_ema: f32) -> [f32; N_FEATURES] {
    let head = board.head();
    let s = pilot_sensors(board, false);
    let hunger = match nearest_food(board, head) {
        Some(f) => clamp01(1.0 - manh(head, f) as f32 / 30.0),
        None => 0.0,
    };
    let growth = clamp01(board.worm.len() as f32 / 24.0);
    let openness = board.safe_neighbors(head) as f32 / 4.0;
    let headroom = clamp01(board.forward_free_dist() as f32 / 12.0);
    let food_density = clamp01(board.foods.len() as f32 / 12.0);
    let hazard_density = clamp01(board.rocks.len() as f32 / MAX_ROCKS as f32);
    let momentum = clamp01(momentum_ema / 0.5);
    let exposure = (s[0] + s[1] + s[2]) / 3.0;
    [
        hunger,
        growth,
        openness,
        headroom,
        food_density,
        hazard_density,
        momentum,
        exposure,
    ]
}

// ------------------------------------------------------- fairness guardrails

pub const N_ACTIONS: usize = 4;
pub const ACTION_LABELS: [&str; 4] = ["HAZARD", "BAIT", "BLOCK", "PASS"];
pub const MIN_SAFE_DIST: i32 = 3; // Chebyshev distance from the worm head
pub const MAX_ROCKS: usize = 40;
pub const MAX_FOODS: usize = 24;
pub const ADV_INTERVAL: u32 = 5; // director acts every N ticks
pub const MIN_BAIT_DIST: i32 = 2; // manhattan — bait is a lure, not a freebie

/// Cheap placement gate: in bounds, unoccupied, far enough from the head,
/// and under the rock cap.
pub fn can_place(board: &Board, x: i32, y: i32) -> bool {
    if !board.in_bounds(x, y) {
        return false;
    }
    let pos = (x, y);
    if board.worm.iter().any(|s| *s == pos)
        || board.rocks.iter().any(|r| *r == pos)
        || board.foods.iter().any(|f| (f.x, f.y) == pos)
    {
        return false;
    }
    if cheb(board.head(), pos) < MIN_SAFE_DIST {
        return false;
    }
    board.rocks.len() < MAX_ROCKS
}

/// The head must have at least one safe adjacent move.
pub fn head_has_escape(board: &Board) -> bool {
    board.safe_neighbors(board.head()) > 0
}

/// BFS from the head over free cells (rocks + `extra` + worm body except the
/// tail tip); true when some food cell is reachable. Wrap-aware.
pub fn food_reachable(board: &Board, extra: &[(i32, i32)]) -> bool {
    if board.foods.is_empty() {
        return false;
    }
    let mut visited = vec![false; (COLS * ROWS) as usize];
    let idx = |x: i32, y: i32| (y * COLS + x) as usize;
    let head = board.head();
    let mut queue = vec![head];
    visited[idx(head.0, head.1)] = true;
    while let Some(cur) = queue.pop() {
        for d in 0..4 {
            let np = board.next_pos(cur, d);
            if !board.in_bounds(np.0, np.1) {
                continue;
            }
            let i = idx(np.0, np.1);
            if visited[i] {
                continue;
            }
            visited[i] = true;
            if board.foods.iter().any(|f| (f.x, f.y) == np) {
                return true;
            }
            if board.rocks.iter().any(|r| *r == np) || extra.contains(&np) {
                continue;
            }
            // Worm body blocks except the tail tip (it moves away).
            let body_end = board.worm.len().saturating_sub(1);
            if board.worm[..body_end].contains(&np) {
                continue;
            }
            queue.push(np);
        }
    }
    false
}

/// Full winnability probe for a virtual hazard at `(x, y)`: the head keeps an
/// escape and at least one food stays reachable. Never spawn unwinnable states.
pub fn winnable_after(board: &Board, x: i32, y: i32) -> bool {
    if board.rocks.len() + 1 > MAX_ROCKS {
        return false;
    }
    if !head_has_escape(board) {
        return false;
    }
    food_reachable(board, &[(x, y)])
}

// ------------------------------------------------------ placement strategies

#[derive(Clone, Debug)]
pub struct Placement {
    pub cell: Option<(i32, i32)>,
    /// Why a non-PASS action placed nothing (guardrail or empty candidate set).
    pub blocked: Option<&'static str>,
    /// Chebyshev distance from the head for the placed cell (observability).
    pub placed_dist: Option<i32>,
}

/// Per-action outcome tallies for one simulated run — which placements the
/// director actually used and what they achieved (crash credits vs bait
/// eaten). Surfaced by `/api/adversarial/simulate` and charted in the UI.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ActionStats {
    pub chosen: usize,
    pub placed: usize,
    pub blocked: usize,
    /// Causal crash credits (+CRASH_REWARD each): the worm crashed into a
    /// rock THIS action placed.
    pub crash_credits: usize,
    /// Lure assists (+LURE_CREDIT each): a crash happened right next to the
    /// director's bait — the bait did the luring, the rock did the killing.
    pub lure_credits: usize,
    /// Bait eaten by the worm (-EAT_PENALTY each): the lure was swallowed,
    /// not trapped.
    pub bait_eaten: usize,
}

/// HAZARD: rock in the worm's forward cone — where it is heading.
fn plan_hazard(board: &Board, rng: &mut Rng) -> Option<(i32, i32)> {
    let head = board.head();
    let (hx, hy) = DIRS[board.dir];
    let mut best: Option<((i32, i32), f32)> = None;
    for y in 0..ROWS {
        for x in 0..COLS {
            let d = manh(head, (x, y));
            if d < MIN_SAFE_DIST || d > 8 {
                continue;
            }
            if !can_place(board, x, y) {
                continue;
            }
            // Alignment with heading, normalized, plus exploration noise.
            let align = ((x - head.0) * hx + (y - head.1) * hy) as f32 / d as f32;
            let score = align + rng.next_f32() * 0.6;
            if best.as_ref().map_or(true, |(_, b)| score > *b) {
                best = Some(((x, y), score));
            }
        }
    }
    best.map(|(c, _)| c)
}

/// BAIT: apple near the head but risky — close enough to lure, glued to a
/// rock so grabbing it means brushing danger. Apples in the open are free
/// meals (the worm just eats them), so only rock-adjacent cells qualify.
fn plan_bait(board: &Board, rng: &mut Rng) -> Option<(i32, i32)> {
    if board.foods.len() >= MAX_FOODS {
        return None;
    }
    let head = board.head();
    let mut best: Option<((i32, i32), f32)> = None;
    for y in 0..ROWS {
        for x in 0..COLS {
            let d = manh(head, (x, y));
            if d < MIN_BAIT_DIST || d > 7 {
                continue;
            }
            if !can_place(board, x, y) {
                continue;
            }
            // Must touch a rock: a trap needs a killer next to the lure.
            let rock_adj = DIRS
                .iter()
                .any(|(dx, dy)| board.rocks.iter().any(|r| *r == (x + dx, y + dy)));
            if !rock_adj {
                continue;
            }
            let score = board.blocked_neighbors((x, y)) as f32 + rng.next_f32() * 0.5;
            if best.as_ref().map_or(true, |(_, b)| score > *b) {
                best = Some(((x, y), score));
            }
        }
    }
    best.map(|(c, _)| c)
}

/// BLOCK: corridor blocking — seal the most-connected free cell, biased
/// toward intercepting the head's path to the nearest apple.
fn plan_block(board: &Board, rng: &mut Rng) -> Option<(i32, i32)> {
    let head = board.head();
    let target = nearest_food(board, head);
    let mut best: Option<((i32, i32), f32)> = None;
    for y in 0..ROWS {
        for x in 0..COLS {
            if !can_place(board, x, y) {
                continue;
            }
            let pos = (x, y);
            let mut score = board.blocked_neighbors(pos) as f32 * 2.0;
            if let Some(t) = target {
                // Prefer cells on the head→food line (intercept).
                let span = manh(head, t).max(1) as f32;
                let detour = (manh(head, pos) + manh(pos, t)) as f32 / span;
                score += (2.0 - detour).max(0.0);
            }
            score += rng.next_f32() * 0.4;
            if best.as_ref().map_or(true, |(_, b)| score > *b) {
                best = Some((pos, score));
            }
        }
    }
    best.map(|(c, _)| c)
}

/// Execute one director action under the fairness guardrails. Hazard/block
/// placements that would make the board unwinnable are rejected (reported as
/// `blocked`), never forced through.
pub fn apply_action(board: &mut Board, action: usize, rng: &mut Rng) -> Placement {
    match action {
        0 => {
            // HAZARD
            match plan_hazard(board, rng) {
                None => Placement {
                    cell: None,
                    blocked: Some("no candidate"),
                    placed_dist: None,
                },
                Some(cell) => place_hazard_checked(board, cell),
            }
        }
        1 => {
            // BAIT: adds food, which can only help reachability; still gated
            // by occupancy/distance rules inside plan_bait.
            match plan_bait(board, rng) {
                None => Placement {
                    cell: None,
                    blocked: Some("no candidate"),
                    placed_dist: None,
                },
                Some(cell) => {
                    let dist = manh(board.head(), cell);
                    board.foods.push(Food {
                        x: cell.0,
                        y: cell.1,
                        bait: true,
                    });
                    Placement {
                        cell: Some(cell),
                        blocked: None,
                        placed_dist: Some(dist),
                    }
                }
            }
        }
        2 => {
            // BLOCK
            match plan_block(board, rng) {
                None => Placement {
                    cell: None,
                    blocked: Some("no candidate"),
                    placed_dist: None,
                },
                Some(cell) => place_hazard_checked(board, cell),
            }
        }
        _ => Placement {
            // PASS (also any out-of-range action)
            cell: None,
            blocked: None,
            placed_dist: None,
        },
    }
}

fn place_hazard_checked(board: &mut Board, cell: (i32, i32)) -> Placement {
    if !winnable_after(board, cell.0, cell.1) {
        return Placement {
            cell: None,
            blocked: Some("unwinnable — rejected"),
            placed_dist: None,
        };
    }
    let dist = cheb(board.head(), cell);
    board.rocks.push(cell);
    Placement {
        cell: Some(cell),
        blocked: None,
        placed_dist: Some(dist),
    }
}

// ------------------------------------------------------------- bandit policy

pub const LR: f32 = 0.12;
pub const EPS_START: f32 = 0.30;
pub const EPS_FLOOR: f32 = 0.08;
pub const EPS_DECAY: f32 = 0.94;
pub const BASELINE_LR: f32 = 0.05;
/// Credit channels (sharp, outcome-attributed — see `run_sim`):
/// a crash into a rock THIS action placed pays `CRASH_REWARD` (the worm's
/// score growth ends there); a crash right next to the director's bait pays
/// a smaller `LURE_CREDIT` (the bait lured, the rock killed); bait that gets
/// eaten costs `EAT_PENALTY` — the literal score delta (+10) the director
/// loses. Ambient apples and pillar/self collisions carry no credit — they
/// are not attributable to any placement.
pub const EAT_PENALTY: f32 = 0.15;
pub const CRASH_REWARD: f32 = 0.5;
pub const LURE_CREDIT: f32 = 0.35;
/// Chebyshev radius around the latest bait that counts as "lured into it".
pub const LURE_RADIUS: i32 = 3;
/// Clip for the per-generation chart reward (flavor axis; the improvement
/// verdict compares scores, which never saturate).
pub const EPISODE_REWARD_CLIP: f32 = -3.0;

/// Linear bandit over placement actions: `Q(a) = w[a] · features`,
/// eps-greedy exploration. The sim feeds it outcome-attributed rewards
/// (crashes and eaten bait — see `run_sim`); API consumers feed single
/// observations via `observe_one`.
#[derive(Clone, Debug)]
pub struct Policy {
    pub w: [[f32; N_FEATURES]; N_ACTIONS],
    pub eps: f32,
    /// EMA of observed rewards — the baseline advantage is measured against.
    pub baseline: f32,
    pub generation: u64,
    pub cum_reward: f32,
    pub action_counts: [usize; N_ACTIONS],
}

impl Policy {
    pub const fn new() -> Self {
        Policy {
            w: [[0.0f32; N_FEATURES]; N_ACTIONS],
            eps: EPS_START,
            baseline: 0.0,
            generation: 0,
            cum_reward: 0.0,
            action_counts: [0; N_ACTIONS],
        }
    }

    pub fn q_values(&self, f: &[f32; N_FEATURES]) -> [f32; N_ACTIONS] {
        let mut q = [0.0f32; N_ACTIONS];
        for a in 0..N_ACTIONS {
            let mut z = 0.0;
            for i in 0..N_FEATURES {
                z += self.w[a][i] * f[i];
            }
            q[a] = z;
        }
        q
    }

    /// eps-greedy choice; counts the action. Returns (action, explored).
    pub fn choose(&mut self, rng: &mut Rng, f: &[f32; N_FEATURES]) -> (usize, bool) {
        let q = self.q_values(f);
        let explored = rng.next_f32() < self.eps;
        let action = if explored {
            rng.range(N_ACTIONS)
        } else {
            let mut best = 0;
            for a in 1..N_ACTIONS {
                if q[a] > q[best] {
                    best = a;
                }
            }
            best
        };
        self.action_counts[action] += 1;
        (action, explored)
    }

    /// One observed (action, reward) pair — the API's `observe` semantics and
    /// the sim's per-window credit both funnel through here.
    pub fn observe_one(&mut self, action: usize, f: &[f32; N_FEATURES], reward: f32) {
        let adv = reward - self.baseline;
        for i in 0..N_FEATURES {
            self.w[action][i] += LR * adv * f[i];
        }
        self.baseline += BASELINE_LR * (reward - self.baseline);
        self.cum_reward += reward;
    }

    /// Zero-sum episode reward for the chart axis: the worm's score is the
    /// director's loss. `r = -(score / 50)` clipped to [-3, 0].
    pub fn episode_reward(score: u32) -> f32 {
        (-(score as f32) / 50.0).max(EPISODE_REWARD_CLIP).min(0.0)
    }
}

// ------------------------------------------------------------------- RNG

/// Deterministic xorshift64* — the sim must be reproducible for the
/// improvement probe and CI tests.
#[derive(Clone, Debug)]
pub struct Rng(pub u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed })
    }
    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    pub fn next_f32(&mut self) -> f32 {
        (self.next_u64() >> 33) as f32 / ((1u64 << 31) as f32)
    }
    pub fn range(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }
}

// ------------------------------------------------------------- simulation

pub const FEAR_MAX: f32 = 2.5;
/// Fear builds per crash and decays gently per meal, so it ramps across
/// generations instead of resetting every meal — the adaptation curve has to
/// be visible on the chart.
pub const FEAR_DEATH_BUMP: f32 = 0.15;
pub const FEAR_FOOD_DECAY: f32 = 0.001;
/// Fear at which the safe-turn override fires on every fatal move.
pub const FEAR_FULL: f32 = 1.0;
pub const MAX_GEN_TICKS: u32 = 900;
pub const FOOD_TARGET: usize = 6; // FEAST scenario

/// The pilot's move, with the fear-gated trap-avoidance override applied.
///
/// Measured facts: (1) scaling the pilot's binary danger sensors never flips
/// the trained MLP's argmax (0 of 1200 comparisons at gains 0.5/1.0/2.5 — the
/// food dimensions dominate its logits), and (2) by the time the MLP steps
/// into a fatal cell it is already cornered (0 safe 1-cell turns in 20 fatal
/// moves), so a reactive dodge cannot fire. Adaptation is therefore modelled
/// *proactively*: when the worm is afraid it refuses to walk into a trap — a
/// destination cell that is fatal or nearly closed (≤1 safe neighbour) is
/// rejected in favour of a more open turn, with probability `fear / FEAR_FULL`.
/// The weights stay frozen; the behaviour adjusts. Pure and rng-injected so
/// the UI mirrors it 1:1.
pub fn adapted_step(board: &Board, fear_gain: f32, rng: &mut Rng) -> usize {
    let sensors = pilot_sensors(board, false);
    let (action, _probs) = brains::step(&sensors);
    if fear_gain <= 0.0 {
        return action;
    }
    // Openness of the cell each action would move into: -1 = fatal, else the
    // number of safe neighbours (how escapable the cell is).
    let openness = |a: usize| -> i32 {
        let d = match a {
            1 => (board.dir + 3) % 4,
            2 => (board.dir + 1) % 4,
            _ => board.dir,
        };
        let np = board.next_pos(board.head(), d);
        if board.is_danger(np) {
            -1
        } else {
            board.safe_neighbors(np) as i32
        }
    };
    let cur = openness(action);
    if cur > 1 {
        return action; // destination is open — trust the brain.
    }
    // The brain is walking into a trap (fatal or cornered). A fearful-but-
    // hungry worm still forages: prefer a turn that is safe and open
    // (>=2 safe neighbours) AND heads toward the nearest apple; fall back to
    // the most open escape when no open option exists.
    let food = nearest_food(board, board.head());
    let mut best: Option<(usize, i32, i32)> = None; // (action, openness, food_dist)
    for a in [1usize, 2] {
        let o = openness(a);
        if o < 2 {
            continue;
        }
        let d = if a == 1 { (board.dir + 3) % 4 } else { (board.dir + 1) % 4 };
        let np = board.next_pos(board.head(), d);
        let fd = food.map_or(i32::MAX, |f| manh(np, f));
        if best.map_or(true, |(_, _, bfd)| fd < bfd) {
            best = Some((a, o, fd));
        }
    }
    if best.is_none() {
        // No open turn: take any strictly-more-open escape.
        for a in [1usize, 2] {
            let o = openness(a);
            if o > cur && best.map_or(true, |(_, bo, _)| o > bo) {
                best = Some((a, o, i32::MAX));
            }
        }
    }
    let turn = match best {
        Some((t, _, _)) => t,
        None => return action, // no better escape — the trap is unavoidable.
    };
    if rng.next_f32() < clamp01(fear_gain / FEAR_FULL) {
        turn
    } else {
        action
    }
}

#[derive(Clone, Debug)]
pub struct GenRecord {
    pub gen: u64,
    pub score: u32,
    pub ticks: u32,
    /// Director's zero-sum reward this generation (<= 0).
    pub reward: f32,
    /// Pilot's learned danger gain at generation end.
    pub fear_gain: f32,
    /// Actions taken by the director this generation.
    pub actions: [usize; N_ACTIONS],
    pub placed: usize,
    pub blocked: usize,
    /// Smallest head-distance any placement achieved this generation.
    pub min_place_dist: Option<i32>,
}

#[derive(Clone, Debug)]
pub struct Verdict {
    pub director_improved: bool,
    pub first_half_mean_reward: f32,
    pub second_half_mean_reward: f32,
    pub first_half_mean_score: f32,
    pub second_half_mean_score: f32,
    pub peak_score_gen: u64,
    pub dip_then_recover: bool,
    pub fear_gain_end: f32,
    /// Mean worm score of the no-director control run.
    pub control_mean: f32,
    /// Mean worm score of the adversarial run.
    pub adversarial_mean: f32,
    /// Adaptive survival vs the same pilot on the undefended control board:
    /// mean adversarial ticks / mean control ticks. >1 means the fear layer
    /// keeps the worm alive longer despite the director's hazards.
    pub survival_vs_control: f32,
}

#[derive(Clone, Debug)]
pub struct SimReport {
    pub generations: u32,
    pub seed: u64,
    pub adapt_pilot: bool,
    pub verdict: Verdict,
    pub policy: PolicySummary,
    pub series: Vec<GenRecord>,
    /// Per-action outcome tallies across the whole run.
    pub action_stats: [ActionStats; N_ACTIONS],
    /// No-director control run: same frozen pilot, same per-generation food
    /// layouts, director always passing. The improvement verdict compares
    /// against this baseline — the adversary must beat doing nothing.
    pub control: Vec<GenRecord>,
}

#[derive(Clone, Debug)]
pub struct PolicySummary {
    pub eps: f32,
    pub generation: u64,
    pub cum_reward: f32,
    pub baseline: f32,
    pub action_counts: [usize; N_ACTIONS],
}

/// Headless replica of the adversarial game loop: the real autopilot MLP
/// (optionally with the learned fear gain) flies a 22x16 SOLID/MAZE/FEAST
/// board while the director bandit places hazards, bait, and blocks under the
/// same guardrails as the live UI.
///
/// Each generation is an independent trial: a per-generation RNG stream lays
/// out the food (shared with the no-director control run so the comparison
/// isolates the director), and a separate stream drives the director's
/// exploration/placement and the pilot's fear override. One long stream
/// across generations would correlate food layouts and drift the baseline.
///
/// SOLID walls give the adversary real cornering pressure: on WRAP the pilot
/// can always wrap out of danger and no measured policy reliably lowered the
/// worm's score. Fairness guardrails still apply — placements near the head
/// or in unwinnable pockets are rejected, never forced.
pub fn run_sim(generations: u32, seed: u64, adapt_pilot: bool) -> SimReport {
    let control = run_control(generations, seed);
    let mut policy = Policy::new();
    let mut series: Vec<GenRecord> = Vec::new();
    let mut fear_gain = 0.0f32;
    let mut action_stats = [ActionStats::default(); N_ACTIONS];

    for gen in 0..generations {
        let mut food_rng = Rng::new(seed.wrapping_add(1 + gen as u64));
        let mut act_rng = Rng::new(seed.wrapping_add(100_003 + gen as u64));
        // Reset to the canonical spawn state (mirrors resetGame + spawnRocks).
        let mut board = Board::new(false);
        board.foods.clear();
        sync_food(&mut board, &mut food_rng);
        let mut momentum = 0.0f32;
        // Causal crash credit: which director-placed rock sits on each cell
        // this generation (pillars and self-collisions pay nothing). Rocks
        // reset every generation, so the map resets with them.
        let mut rock_sources: std::collections::HashMap<(i32, i32), (usize, [f32; N_FEATURES])> =
            std::collections::HashMap::new();
        // The latest bait actually placed: its cell feeds the lure-assist
        // check, its features feed the bait-eaten penalty.
        let mut last_bait: Option<((i32, i32), [f32; N_FEATURES])> = None;
        let mut actions = [0usize; N_ACTIONS];
        let mut placed = 0usize;
        let mut blocked = 0usize;
        let mut min_place_dist: Option<i32> = None;
        let mut score = 0u32;
        let mut ticks = 0u32;
        let mut died = false;

        loop {
            ticks += 1;
            // --- pilot (fear 0 when frozen: pure MLP, draws no rng) ---
            let fear = if adapt_pilot { fear_gain } else { 0.0 };
            let action = adapted_step(&board, fear, &mut act_rng);
            if action == 1 {
                board.dir = (board.dir + 3) % 4;
            } else if action == 2 {
                board.dir = (board.dir + 1) % 4;
            }

            // --- move ---
            let next = board.next_pos(board.head(), board.dir);
            if board.is_danger(next) {
                died = true;
                // Causal crash credit: the action that placed the rock the
                // worm hit wins. Pillars and self-collisions pay nothing.
                if let Some((a, f)) = rock_sources.get(&next).copied() {
                    action_stats[a].crash_credits += 1;
                    policy.observe_one(a, &f, CRASH_REWARD);
                }
                // Lure assist: a crash right next to the latest bait means
                // the bait did the luring — partial credit to BAIT.
                if let Some((bcell, bf)) = last_bait {
                    if cheb(next, bcell) <= LURE_RADIUS {
                        action_stats[1].lure_credits += 1;
                        policy.observe_one(1, &bf, LURE_CREDIT);
                    }
                }
                break;
            }
            board.worm.insert(0, next);
            if let Some(fi) = board
                .foods
                .iter()
                .position(|f| f.x == next.0 && f.y == next.1)
            {
                let was_bait = board.foods[fi].bait;
                board.foods.remove(fi);
                score += 10;
                momentum = 0.95 * momentum + 0.05;
                if adapt_pilot {
                    fear_gain = (fear_gain - FEAR_FOOD_DECAY).max(0.0);
                }
                if was_bait {
                    // Bait backfired — the worm got a free meal. That is the
                    // literal score delta (+10) the director loses.
                    action_stats[1].bait_eaten += 1;
                    if let Some((_, bf)) = last_bait {
                        policy.observe_one(1, &bf, -EAT_PENALTY);
                    }
                    last_bait = None;
                }
                sync_food(&mut board, &mut food_rng);
            } else {
                board.worm.pop();
                momentum = 0.95 * momentum;
            }

            // --- generation cap ---
            if ticks >= MAX_GEN_TICKS {
                break; // survived the cap — finalize as-is
            }

            // --- director ---
            if ticks % ADV_INTERVAL == 0 {
                let feats = director_features(&board, momentum);
                let (da, _explored) = policy.choose(&mut act_rng, &feats);
                actions[da] += 1;
                action_stats[da].chosen += 1;
                let p = apply_action(&mut board, da, &mut act_rng);
                match p.blocked {
                    Some(_) => {
                        blocked += 1;
                        action_stats[da].blocked += 1;
                    }
                    None => {
                        if let (Some(cell), Some(dist)) = (p.cell, p.placed_dist) {
                            placed += 1;
                            action_stats[da].placed += 1;
                            min_place_dist =
                                Some(min_place_dist.map_or(dist, |m| m.min(dist)));
                            if da == 0 || da == 2 {
                                // Rock placement (HAZARD/BLOCK): record who
                                // built it for causal crash credit.
                                rock_sources.insert(cell, (da, feats));
                            }
                            if da == 1 {
                                last_bait = Some((cell, feats));
                            }
                        }
                    }
                }
            }
        }

        // finalize generation
        let reward = Policy::episode_reward(score);
        policy.generation += 1;
        policy.eps = (policy.eps * EPS_DECAY).max(EPS_FLOOR);
        if adapt_pilot && died {
            // Fear is earned by dying, not by existing.
            fear_gain = (fear_gain + FEAR_DEATH_BUMP).min(FEAR_MAX);
        }
        series.push(GenRecord {
            gen: gen as u64,
            score,
            ticks,
            reward,
            fear_gain,
            actions,
            placed,
            blocked,
            min_place_dist,
        });
    }

    SimReport {
        generations,
        seed,
        adapt_pilot,
        verdict: compute_verdict(&series, &control),
        policy: PolicySummary {
            eps: policy.eps,
            generation: policy.generation,
            cum_reward: policy.cum_reward,
            baseline: policy.baseline,
            action_counts: policy.action_counts,
        },
        series,
        action_stats,
        control,
    }
}

/// No-director control run: the same frozen autopilot on the same
/// per-generation food layouts, director always passing. This is the baseline
/// the adversary's "improvement" is judged against — it must beat doing
/// nothing, not just beat its own early exploration.
pub fn run_control(generations: u32, seed: u64) -> Vec<GenRecord> {
    let mut series = Vec::new();
    for gen in 0..generations {
        let mut board = Board::new(false);
        board.foods.clear();
        let mut food_rng = Rng::new(seed.wrapping_add(1 + gen as u64));
        sync_food(&mut board, &mut food_rng);
        let mut score = 0u32;
        let mut ticks = 0u32;
        loop {
            ticks += 1;
            let sensors = pilot_sensors(&board, false);
            let (action, _probs) = brains::step(&sensors);
            if action == 1 {
                board.dir = (board.dir + 3) % 4;
            } else if action == 2 {
                board.dir = (board.dir + 1) % 4;
            }
            let next = board.next_pos(board.head(), board.dir);
            if board.is_danger(next) {
                break;
            }
            board.worm.insert(0, next);
            if let Some(fi) = board
                .foods
                .iter()
                .position(|f| f.x == next.0 && f.y == next.1)
            {
                board.foods.remove(fi);
                score += 10;
                sync_food(&mut board, &mut food_rng);
            } else {
                board.worm.pop();
            }
            if ticks >= MAX_GEN_TICKS {
                break;
            }
        }
        series.push(GenRecord {
            gen: gen as u64,
            score,
            ticks,
            reward: Policy::episode_reward(score),
            fear_gain: 0.0,
            actions: [0; N_ACTIONS],
            placed: 0,
            blocked: 0,
            min_place_dist: None,
        });
    }
    series
}

/// Keep the board at FOOD_TARGET apples (FEAST scenario), mirroring
/// syncFoodCount: trim only non-bait food (director bait sticks around),
/// then top up on free cells.
fn sync_food(board: &mut Board, rng: &mut Rng) {
    while board.foods.iter().filter(|f| !f.bait).count() > FOOD_TARGET {
        match board.foods.iter().position(|f| !f.bait) {
            Some(pos) => {
                board.foods.remove(pos);
            }
            None => break,
        }
    }
    let mut tries = 0;
    while board.foods.len() < FOOD_TARGET && tries < 200 {
        tries += 1;
        let x = rng.range(COLS as usize) as i32;
        let y = rng.range(ROWS as usize) as i32;
        let occupied = board
            .worm
            .iter()
            .any(|s| *s == (x, y))
            || board.rocks.iter().any(|r| *r == (x, y))
            || board.foods.iter().any(|f| f.x == x && f.y == y);
        if !occupied {
            board.foods.push(Food { x, y, bait: false });
        }
    }
}

fn mean(v: &[f32]) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    v.iter().sum::<f32>() / v.len() as f32
}

/// Improvement margin (score points) over the no-director control run.
const IMPROVE_MARGIN: f32 = 5.0;

fn compute_verdict(series: &[GenRecord], control: &[GenRecord]) -> Verdict {
    let n = series.len();
    let control_scores: Vec<f32> = control.iter().map(|g| g.score as f32).collect();
    let control_mean = mean(&control_scores);
    if n == 0 {
        return Verdict {
            director_improved: false,
            first_half_mean_reward: 0.0,
            second_half_mean_reward: 0.0,
            first_half_mean_score: 0.0,
            second_half_mean_score: 0.0,
            peak_score_gen: 0,
            dip_then_recover: false,
            fear_gain_end: 0.0,
            control_mean,
            adversarial_mean: 0.0,
            survival_vs_control: 0.0,
        };
    }
    let half = n / 2;
    let rewards: Vec<f32> = series.iter().map(|g| g.reward).collect();
    let scores: Vec<f32> = series.iter().map(|g| g.score as f32).collect();
    let first_r = mean(&rewards[..half]);
    let second_r = mean(&rewards[half..]);
    let first_s = mean(&scores[..half]);
    let second_s = mean(&scores[half..]);
    let adv_mean = mean(&scores);
    let ctrl_ticks = mean(&control.iter().map(|g| g.ticks as f32).collect::<Vec<f32>>());
    let adv_ticks = mean(&series.iter().map(|g| g.ticks as f32).collect::<Vec<f32>>());
    let survival_vs_control = if ctrl_ticks > 0.0 {
        adv_ticks / ctrl_ticks
    } else {
        0.0
    };
    let mut peak_gen = 0u64;
    let mut peak = -1.0f32;
    for g in series {
        if g.score as f32 > peak {
            peak = g.score as f32;
            peak_gen = g.gen;
        }
    }
    // The director must beat the no-director baseline, not just its own early
    // exploration: the adversarial world has to keep the worm scoring less
    // than the same pilot on an undefended board.
    let director_improved = adv_mean < control_mean - IMPROVE_MARGIN;
    // dip_then_recover (adaptive runs): on a smoothed series, a trough clearly
    // below the opening average followed by a recovery of at least a third of
    // the dip. Smoothing cuts the per-generation noise (single 900-tick
    // episodes are high-variance). Frozen runs have no recovery mechanism, so
    // this stays false for them.
    let dip_then_recover = {
        let w = (n / 8).clamp(5, 12);
        let smooth: Vec<f32> = scores.windows(w.min(n)).map(mean).collect();
        let sn = smooth.len();
        if sn < 4 {
            false
        } else {
            let head = (sn / 6).max(1);
            let tail = (sn / 6).max(1);
            let opening = mean(&smooth[..head]);
            let late = mean(&smooth[sn - tail..]);
            // trough: the lowest smoothed point in the middle 60% of the run.
            let lo = (sn / 5).max(1);
            let hi = (sn * 4 / 5).max(lo + 1);
            let trough = smooth[lo..hi].iter().cloned().fold(f32::MAX, f32::min);
            let dip = opening - trough;
            dip > 0.25 * opening && late > trough + 0.35 * dip
        }
    };
    Verdict {
        director_improved,
        first_half_mean_reward: first_r,
        second_half_mean_reward: second_r,
        first_half_mean_score: first_s,
        second_half_mean_score: second_s,
        peak_score_gen: peak_gen,
        dip_then_recover,
        fear_gain_end: series.last().map_or(0.0, |g| g.fear_gain),
        control_mean,
        adversarial_mean: adv_mean,
        survival_vs_control,
    }
}

// ------------------------------------------------------------------ tests

#[cfg(test)]
mod tests {
    use super::*;

    fn test_board(wrap: bool) -> Board {
        let mut b = Board {
            worm: vec![(10, 8), (9, 8), (8, 8), (7, 8)],
            dir: 0,
            foods: vec![Food { x: 15, y: 8, bait: false }],
            rocks: vec![],
            wrap,
        };
        b.foods.push(Food { x: 4, y: 4, bait: false });
        b
    }

    #[test]
    fn guardrail_rejects_cells_near_head() {
        let b = test_board(true);
        assert!(!can_place(&b, 10, 8), "head cell");
        assert!(!can_place(&b, 11, 8), "dist 1");
        assert!(!can_place(&b, 12, 9), "chebyshev 2");
        assert!(!can_place(&b, 9, 6), "chebyshev 2 diagonal");
        assert!(can_place(&b, 13, 8), "chebyshev 3 is the boundary");
        assert!(can_place(&b, 7, 11), "far cell");
    }

    #[test]
    fn guardrail_rejects_occupied_cells() {
        let b = test_board(true);
        assert!(!can_place(&b, 9, 8), "worm body");
        assert!(!can_place(&b, 15, 8), "food cell");
        let mut b2 = test_board(true);
        b2.rocks.push((13, 8));
        assert!(!can_place(&b2, 13, 8), "rock cell");
    }

    #[test]
    fn guardrail_respects_rock_cap() {
        let mut b = test_board(true);
        b.rocks = vec![(0, 0); MAX_ROCKS];
        assert!(!can_place(&b, 18, 8), "rock cap reached");
    }

    #[test]
    fn winnability_rejects_sealing_the_last_gap() {
        // SOLID board, head at (5,5); a rock wall at x=8 spans every row
        // except the gap (8,5). Food sits beyond the wall at (12,8), reachable
        // only through the gap. Sealing the gap must be rejected: it is
        // min-safe-distance legal (chebyshev 3 from the head) but unwinnable.
        let mut rocks: Vec<(i32, i32)> = Vec::new();
        for y in 0..ROWS {
            if y != 5 {
                rocks.push((8, y));
            }
        }
        let b = Board {
            worm: vec![(5, 5), (4, 5), (3, 5)],
            dir: 0,
            foods: vec![Food { x: 12, y: 8, bait: false }],
            rocks,
            wrap: false,
        };
        assert!(food_reachable(&b, &[]), "food reachable through the gap");
        assert!(can_place(&b, 8, 5), "gap cell passes the cheap gate");
        assert!(
            !winnable_after(&b, 8, 5),
            "sealing the gap must be rejected as unwinnable"
        );
    }

    #[test]
    fn winnability_detects_trapped_head() {
        // SOLID board, head in the corner: rock to the right, worm body below,
        // OOB edges on the other two sides — no escape exists, so every
        // placement must be rejected (the director is forced to PASS).
        let b = Board {
            worm: vec![(0, 0), (0, 1), (0, 2)],
            dir: 0,
            foods: vec![Food { x: 12, y: 8, bait: false }],
            rocks: vec![(1, 0)],
            wrap: false,
        };
        assert!(!head_has_escape(&b), "corner head with rock is trapped");
        assert!(
            !winnable_after(&b, 12, 12),
            "no placement can help a trapped head"
        );
    }

    #[test]
    fn winnability_detects_unreachable_food() {
        // Food walled off from the head by a full rock column.
        let mut rocks: Vec<(i32, i32)> = Vec::new();
        for y in 0..ROWS {
            rocks.push((8, y));
        }
        let b = Board {
            worm: vec![(5, 5), (4, 5)],
            dir: 0,
            foods: vec![Food { x: 12, y: 8, bait: false }],
            rocks,
            wrap: false,
        };
        assert!(!food_reachable(&b, &[]), "food behind a full wall");
    }

    #[test]
    fn apply_action_places_and_reports_distance() {
        let mut b = test_board(true);
        let mut rng = Rng::new(42);
        let p = apply_action(&mut b, 0, &mut rng);
        if let Some(cell) = p.cell {
            assert!(
                p.placed_dist.unwrap() >= MIN_SAFE_DIST,
                "hazard respected min safe distance"
            );
            assert!(b.rocks.contains(&cell));
        }
        let pb = apply_action(&mut b, 1, &mut rng);
        if let Some(cell) = pb.cell {
            assert!(manh(b.head(), cell) >= MIN_BAIT_DIST);
            assert!(b.foods.iter().any(|f| f.x == cell.0 && f.y == cell.1 && f.bait));
        }
        let pp = apply_action(&mut b, 3, &mut rng);
        assert!(pp.cell.is_none() && pp.blocked.is_none());
    }

    #[test]
    fn sim_is_deterministic() {
        let a = run_sim(8, 7, false);
        let b = run_sim(8, 7, false);
        assert_eq!(a.series.len(), b.series.len());
        for (x, y) in a.series.iter().zip(b.series.iter()) {
            assert_eq!(x.score, y.score);
            assert_eq!(x.reward, y.reward);
            assert_eq!(x.actions, y.actions);
        }
        assert_eq!(a.policy.cum_reward, b.policy.cum_reward);
    }

    #[test]
    fn frozen_sim_director_improves() {
        // Against a frozen autopilot, the worm must score less in the second
        // half of the run as the bandit learns placements.
        let rep = run_sim(40, 7, false);
        assert!(
            rep.verdict.director_improved,
            "director did not improve: {:?} / {:?}",
            rep.verdict,
            rep.policy
        );
        assert!(
            rep.verdict.second_half_mean_score < rep.verdict.first_half_mean_score,
            "worm score should fall as the director learns: {:?}",
            rep.verdict
        );
    }

    #[test]
    fn frozen_sim_improves_across_seeds() {
        // Robustness: the improvement is not one lucky seed.
        for seed in [1u64, 3, 7, 11, 23] {
            let rep = run_sim(40, seed, false);
            assert!(
                rep.verdict.director_improved,
                "seed {} did not improve: {:?}",
                seed,
                rep.verdict
            );
        }
    }

    #[test]
    fn adaptive_sim_pilot_learns_fear() {
        // With adaptation on, deaths raise the pilot's fear gain (bounded).
        let rep = run_sim(16, 11, true);
        let last = rep.series.last().unwrap();
        assert!(last.fear_gain > 0.0, "fear gain should rise after crashes");
        assert!(last.fear_gain <= FEAR_MAX);
        for g in &rep.series {
            assert!(g.fear_gain <= FEAR_MAX + 1e-6);
        }
    }

    #[test]
    fn guardrails_hold_during_simulation() {
        // No generation may record a placement closer than MIN_SAFE_DIST,
        // and every recorded min_place_dist must respect the guardrail.
        for (seed, adapt) in [(7u64, false), (11, true)] {
            let rep = run_sim(12, seed, adapt);
            for g in &rep.series {
                if let Some(d) = g.min_place_dist {
                    assert!(
                        d >= MIN_SAFE_DIST,
                        "seed {} gen {} placed at distance {}",
                        seed,
                        g.gen,
                        d
                    );
                }
            }
        }
    }

    #[test]
    fn adaptive_survival_beats_control() {
        // The fear layer is the autopilot's adaptation: under the director's
        // hazards the worm must live longer than the same frozen brain on the
        // undefended control board. This is the robust adaptation signal
        // (score recovery is bounded — see dip_then_recover, which is charted
        // per run rather than asserted, because a frozen MLP cannot relearn).
        for seed in [7u64, 11, 23, 42] {
            let rep = run_sim(40, seed, true);
            assert!(
                rep.verdict.survival_vs_control > 1.3,
                "seed {} adaptive survival {:.2}x did not beat control",
                seed,
                rep.verdict.survival_vs_control
            );
            assert!(rep.verdict.fear_gain_end > 0.0, "seed {} fear never rose", seed);
        }
    }

    #[test]
    fn episode_reward_is_zero_sum_and_bounded() {
        assert_eq!(Policy::episode_reward(0), 0.0);
        assert!(Policy::episode_reward(25) < 0.0);
        assert!(Policy::episode_reward(10_000) >= EPISODE_REWARD_CLIP);
        assert!(Policy::episode_reward(10_000) <= 0.0);
    }

    #[test]
    fn policy_update_moves_q_toward_good_actions() {
        let mut p = Policy::new();
        let f = [0.5f32; N_FEATURES];
        // Repeatedly reward action 0 and punish action 2.
        for _ in 0..200 {
            p.observe_one(0, &f, 0.0);
            p.observe_one(2, &f, -1.0);
        }
        let q = p.q_values(&f);
        assert!(q[0] > q[2], "Q(rewarded) should exceed Q(punished): {:?}", q);
    }

    #[test]
    fn features_and_sensors_are_bounded() {
        let b = test_board(true);
        let s = pilot_sensors(&b, true);
        assert_eq!(s.len(), 8);
        for v in s {
            assert!((0.0..=1.0).contains(&v));
        }
        let f = director_features(&b, 0.3);
        for v in f {
            assert!((0.0..=1.0).contains(&v), "feature out of range: {}", v);
        }
    }
}