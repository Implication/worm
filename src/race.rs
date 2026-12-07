//! Headless race engine (worm#8): every personality preset runs the same
//! seeded board in lockstep until it crashes or the tick budget ends.
//!
//! The rules mirror `ui/index.html` exactly — 22x16 grid, the same 8-dim
//! sensor vector, danger = wall/rock/self (tail tip excluded), food respawn —
//! but with a deterministic splitmix64 RNG so races are reproducible,
//! unit-testable, and identical for every preset (same seed => same initial
//! board; trajectories diverge only because the brains differ).
use serde::Serialize;

use crate::presets::Preset;
use crate::warp::{self, Warp};

pub const COLS: usize = 22;
pub const ROWS: usize = 16;

/// Heading order matches the UI: RIGHT, DOWN, LEFT, UP.
const DIRS: [(i32, i32); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];

/// Rock pillars from the UI's MAZE layout (`spawnRocks` candidates).
const ROCKS: [(usize, usize); 12] = [
    (5, 4), (5, 5), (5, 10), (5, 11), (16, 4), (16, 5), (16, 10), (16, 11), (10, 3), (11, 3),
    (10, 12), (11, 12),
];

/// Starting worm, head first — same as `resetGame()` in the UI.
const START: [(usize, usize); 4] = [(10, 8), (9, 8), (8, 8), (7, 8)];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Walls {
    Solid,
    Wrap,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Obstacles {
    Clear,
    Maze,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Food {
    Single,
    Feast,
    Frenzy,
}

impl Food {
    pub fn count(self) -> usize {
        match self {
            Food::Single => 1,
            Food::Feast => 6,
            Food::Frenzy => 12,
        }
    }
}

/// The shared board every preset races on. `turbo` only feeds sensor dim 7
/// (the headless tick rate is fixed, so speed has no other effect).
#[derive(Clone, Copy, Debug)]
pub struct Board {
    pub walls: Walls,
    pub obstacles: Obstacles,
    pub food: Food,
    pub turbo: bool,
}

/// One preset's run outcome, serialized straight into the race response.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RaceOutcome {
    pub preset: String,
    pub label: String,
    pub color: String,
    /// Score at run end (+10 per apple eaten).
    pub score: u32,
    /// Successful moves before the fatal one (== tick budget if it survived).
    pub steps_survived: u32,
    pub crashed: bool,
    /// What killed it: "wall", "rock" or "self".
    pub cause: Option<String>,
}

/// splitmix64 — tiny, deterministic, dependency-free.
struct Rng(u64);

impl Rng {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }
}

struct Sim {
    worm: Vec<(usize, usize)>,
    dir: usize,
    foods: Vec<(usize, usize)>,
    rocks: Vec<(usize, usize)>,
    rng: Rng,
    board: Board,
    score: u32,
    steps: u32,
}

impl Sim {
    fn new(board: Board, seed: u64) -> Self {
        let rocks = if board.obstacles == Obstacles::Maze { ROCKS.to_vec() } else { Vec::new() };
        let mut sim = Sim {
            worm: START.to_vec(),
            dir: 0,
            foods: Vec::new(),
            rocks,
            rng: Rng(seed),
            board,
            score: 0,
            steps: 0,
        };
        sim.fill_food();
        sim
    }

    fn occupied(&self, x: usize, y: usize) -> bool {
        self.worm.iter().any(|&s| s == (x, y))
            || self.rocks.iter().any(|&r| r == (x, y))
            || self.foods.iter().any(|&f| f == (x, y))
    }

    /// Mirror of the UI's `syncFoodCount`: top up to the mode's count with
    /// random free cells (max 200 tries, same as the browser engine).
    fn fill_food(&mut self) {
        let target = self.board.food.count();
        let mut tries = 0;
        while self.foods.len() < target && tries < 200 {
            tries += 1;
            let x = self.rng.below(COLS);
            let y = self.rng.below(ROWS);
            if !self.occupied(x, y) {
                self.foods.push((x, y));
            }
        }
    }

    fn next(&self, head: &(usize, usize), dir: usize) -> (i32, i32) {
        let (dx, dy) = DIRS[dir];
        let mut nx = head.0 as i32 + dx;
        let mut ny = head.1 as i32 + dy;
        if self.board.walls == Walls::Wrap {
            nx = nx.rem_euclid(COLS as i32);
            ny = ny.rem_euclid(ROWS as i32);
        }
        (nx, ny)
    }

    /// `None` = safe; otherwise what killed the worm (UI `isDanger` parity).
    fn danger(&self, p: (i32, i32)) -> Option<String> {
        if p.0 < 0 || p.0 >= COLS as i32 || p.1 < 0 || p.1 >= ROWS as i32 {
            return Some("wall".into());
        }
        let (x, y) = (p.0 as usize, p.1 as usize);
        if self.rocks.iter().any(|&r| r == (x, y)) {
            return Some("rock".into());
        }
        // Tail tip moves away unless growing (UI parity).
        for i in 0..self.worm.len().saturating_sub(1) {
            if self.worm[i] == (x, y) {
                return Some("self".into());
            }
        }
        None
    }

    /// Mirror of the UI's `computeSensors`.
    fn sensors(&self) -> [f32; 8] {
        let head = self.worm[0];
        let d_s = self.dir;
        let d_l = (self.dir + 3) % 4;
        let d_r = (self.dir + 1) % 4;

        let danger_at = |dir: usize| self.danger(self.next(&head, dir)).is_some();

        // Nearest food by Manhattan distance; default target = spawn head cell.
        let mut target = START[0];
        let mut best = i32::MAX;
        for f in &self.foods {
            let d = (f.0 as i32 - head.0 as i32).abs() + (f.1 as i32 - head.1 as i32).abs();
            if d < best {
                best = d;
                target = *f;
            }
        }
        let dx = target.0 as i32 - head.0 as i32;
        let dy = target.1 as i32 - head.1 as i32;
        let fwd = dx * DIRS[d_s].0 + dy * DIRS[d_s].1;
        let right = dx * DIRS[d_r].0 + dy * DIRS[d_r].1;

        [
            danger_at(d_s) as u8 as f32,
            danger_at(d_l) as u8 as f32,
            danger_at(d_r) as u8 as f32,
            if fwd > 0 { 1.0 } else { 0.0 },
            if right < 0 { 1.0 } else { 0.0 },
            if right > 0 { 1.0 } else { 0.0 },
            if fwd < 0 && right == 0 { 1.0 } else { 0.0 },
            if self.board.turbo { 1.0 } else { 0.0 },
        ]
    }

    /// One tick; `Some(cause)` means the worm crashed on this tick.
    fn tick(&mut self, w: &Warp) -> Option<String> {
        let decision = warp::decide(&self.sensors(), w);
        if decision.action == 1 {
            self.dir = (self.dir + 3) % 4; // LEFT
        } else if decision.action == 2 {
            self.dir = (self.dir + 1) % 4; // RIGHT
        }

        let p = self.next(&self.worm[0], self.dir);
        if let Some(cause) = self.danger(p) {
            return Some(cause);
        }

        let cell = (p.0 as usize, p.1 as usize);
        self.worm.insert(0, cell);
        if let Some(idx) = self.foods.iter().position(|f| *f == cell) {
            self.foods.remove(idx);
            self.score += 10;
            self.fill_food();
        } else {
            self.worm.pop();
        }
        self.steps += 1;
        None
    }
}

/// Race the given presets on one shared board. First crash ends a preset's
/// run; survivors keep going until the tick budget is spent.
pub fn race(presets: &[Preset], board: Board, ticks: u32, seed: u64) -> Vec<RaceOutcome> {
    presets
        .iter()
        .map(|p| {
            let mut sim = Sim::new(board, seed);
            let mut cause = None;
            for _ in 0..ticks {
                if let Some(c) = sim.tick(&p.warp) {
                    cause = Some(c);
                    break;
                }
            }
            RaceOutcome {
                preset: p.name.clone(),
                label: p.label.clone(),
                color: p.color.clone(),
                score: sim.score,
                steps_survived: sim.steps,
                crashed: cause.is_some(),
                cause,
            }
        })
        .collect()
}

/// Ranking for the survival comparison panel: most steps survived first,
/// then score, then name for a stable tiebreak.
pub fn rank(results: &[RaceOutcome]) -> Vec<String> {
    let mut order: Vec<&RaceOutcome> = results.iter().collect();
    order.sort_by(|a, b| {
        b.steps_survived
            .cmp(&a.steps_survived)
            .then(b.score.cmp(&a.score))
            .then(a.preset.cmp(&b.preset))
    });
    order.into_iter().map(|r| r.preset.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::presets;

    fn board(walls: Walls, obstacles: Obstacles, food: Food) -> Board {
        Board { walls, obstacles, food, turbo: false }
    }

    fn shipped() -> Vec<Preset> {
        presets::load().unwrap().presets
    }

    #[test]
    fn same_seed_same_initial_board() {
        let b = board(Walls::Solid, Obstacles::Maze, Food::Feast);
        let a = Sim::new(b, 42);
        let c = Sim::new(b, 42);
        assert_eq!(a.rocks, c.rocks);
        assert_eq!(a.foods, c.foods);
        assert_eq!(a.worm, c.worm);
        // A different seed reshuffles the board.
        let d = Sim::new(b, 43);
        assert_ne!(a.foods, d.foods);
    }

    #[test]
    fn race_is_deterministic() {
        let ps = shipped();
        let b = board(Walls::Solid, Obstacles::Maze, Food::Feast);
        let first = race(&ps, b, 1500, 2026);
        let second = race(&ps, b, 1500, 2026);
        assert_eq!(first, second);
    }

    #[test]
    fn open_wrap_board_has_no_wall_or_rock_crashes() {
        // Wrap walls and Clear obstacles mean the ONLY legitimate death is a
        // self-collision once the worm outgrows its loop — the trained pilot
        // does exactly that (the live UI auto-respawns AI mode for the same
        // reason). Walls and rocks must never kill here.
        let ps = shipped();
        let b = board(Walls::Wrap, Obstacles::Clear, Food::Single);
        let results = race(&ps, b, 400, 7);
        for r in &results {
            assert!(
                r.cause.as_deref().map_or(true, |c| c == "self"),
                "{} died on an open wrap board from {:?}: walls must wrap, CLEAR has no rocks",
                r.preset,
                r.cause
            );
        }
        // Navigation sanity: with slow growth (Single food) at least one
        // personality threads the open board for 100+ ticks.
        assert!(
            results.iter().any(|r| r.steps_survived >= 100),
            "nobody navigated an open board: {:?}",
            results
        );
    }

    #[test]
    fn someone_eats_on_a_food_rich_board() {
        let ps = shipped();
        let b = board(Walls::Wrap, Obstacles::Clear, Food::Frenzy);
        let results = race(&ps, b, 1200, 11);
        assert!(results.iter().any(|r| r.score > 0), "nobody ate: {:?}", results);
    }

    #[test]
    fn maze_separates_the_personalities() {
        // The issue's headline claim: the greedy worm charges into traps,
        // the cautious one survives. Assert it across seeds, not just one.
        let ps = shipped();
        let b = board(Walls::Solid, Obstacles::Maze, Food::Feast);
        let mut greedy_wins = 0;
        for seed in [1u64, 7, 42, 123, 2026] {
            let results = race(&ps, b, 4000, seed);
            let get = |name: &str| results.iter().find(|r| r.preset == name).unwrap();
            let greedy = get("greedy");
            let cautious = get("cautious");
            assert!(
                cautious.steps_survived > greedy.steps_survived,
                "seed {seed}: cautious survived {} steps, greedy {} — personalities not diverging",
                cautious.steps_survived,
                greedy.steps_survived
            );
            if greedy.crashed {
                greedy_wins += 1;
            }
        }
        // Greedy must actually meet its traps, not just wander slowly.
        assert!(greedy_wins >= 3, "greedy only crashed in {greedy_wins}/5 maze seeds");
    }
}