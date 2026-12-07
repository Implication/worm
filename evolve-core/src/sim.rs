//! Deterministic server-side port of the browser arena (the game engine in
//! `ui/index.html`): same grid, same 8-dim sensor vector, same turn/eat/collide
//! rules — but seeded, so evolution runs are reproducible.
//!
//! The canonical evolution arena is WRAP walls + CLEAR obstacles + FEAST food
//! (6 apples) + turbo sensor on, matching the UI's boot environment. Food
//! layout is fixed for a whole evolution run (seed derived once), so fitness is
//! comparable generation-over-generation and elitism makes best-so-far monotone.

use crate::rng::Rng;

pub const COLS: usize = 22;
pub const ROWS: usize = 16;
/// Episode cap in ticks — bounds the cost of one generation.
pub const MAX_TICKS: u32 = 300;
/// Fitness weighting: one apple is worth APPLE_VALUE survival ticks.
///
/// Fitness formula (documented in README + /api/evolve/status):
/// `fitness = APPLE_VALUE * apples_eaten + survival_ticks`.
/// Without the weight, raw survival time dominates (300 ticks vs ~10 apples)
/// and selection would favor passive brains that dodge food instead of eating.
pub const APPLE_VALUE: f32 = 25.0;

/// Direction order mirrors the UI's DIRS: 0=RIGHT 1=DOWN 2=LEFT 3=UP.
pub const DIRS: [(i32, i32); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];

#[derive(Clone, Copy, Debug)]
pub struct Outcome {
    pub apples: u32,
    pub ticks: u32,
    pub fitness: f32,
}

pub struct Sim {
    worm: Vec<(u8, u8)>, // head first
    dir: usize,
    foods: Vec<(u8, u8)>,
    rng: Rng,
    turbo: bool,
    ticks: u32,
    apples: u32,
    alive: bool,
    path: Vec<(u8, u8)>, // head position per successful tick (ghost replay data)
}

impl Sim {
    /// WRAP walls, no rocks, `food_count` apples, turbo sensor = `turbo`.
    /// `seed` fixes the food-spawn sequence (and thus the whole episode shape).
    pub fn new(seed: u64, food_count: usize, turbo: bool) -> Self {
        let mut sim = Self {
            // Spawn state mirrors the UI's resetGame(): 4 segments at (10..7, 8), facing RIGHT.
            worm: vec![(10, 8), (9, 8), (8, 8), (7, 8)],
            dir: 0,
            foods: Vec::new(),
            rng: Rng::new(seed),
            turbo,
            ticks: 0,
            apples: 0,
            alive: true,
            path: Vec::new(),
        };
        for _ in 0..food_count {
            sim.spawn_food();
        }
        sim
    }

    fn occupied(&self, x: u8, y: u8) -> bool {
        self.worm.iter().any(|&s| s == (x, y)) || self.foods.iter().any(|&f| f == (x, y))
    }

    /// Mirrors the UI's syncFoodCount(): random free cell, up to 200 tries.
    fn spawn_food(&mut self) {
        for _ in 0..200 {
            let x = (self.rng.next_u64() % COLS as u64) as u8;
            let y = (self.rng.next_u64() % ROWS as u64) as u8;
            if !self.occupied(x, y) {
                self.foods.push((x, y));
                return;
            }
        }
    }

    fn next_pos(&self, head: (u8, u8), d: usize) -> (u8, u8) {
        let (dx, dy) = DIRS[d];
        // WRAP walls: toroidal wrap (the canonical arena never leaves bounds).
        let nx = (head.0 as i32 + dx).rem_euclid(COLS as i32) as u8;
        let ny = (head.1 as i32 + dy).rem_euclid(ROWS as i32) as u8;
        (nx, ny)
    }

    /// Mirrors the UI's isDanger(): body cells except the tail tip (the tip
    /// moves away this tick). No rocks in the canonical arena; WRAP makes
    /// out-of-bounds unreachable, but the guard stays for safety.
    fn is_danger(&self, pos: (u8, u8)) -> bool {
        if pos.0 >= COLS as u8 || pos.1 >= ROWS as u8 {
            return true;
        }
        self.worm
            .iter()
            .take(self.worm.len().saturating_sub(1))
            .any(|&s| s == pos)
    }

    /// 8-dim sensor vector — exact mirror of the UI's computeSensors():
    /// [dangerS, dangerL, dangerR, fwd>0, right<0, right>0, behind, turbo].
    pub fn sensors(&self) -> [f32; 8] {
        let head = self.worm[0];
        let d_s = self.dir;
        let d_l = (self.dir + 3) % 4;
        let d_r = (self.dir + 1) % 4;

        let danger_s = if self.is_danger(self.next_pos(head, d_s)) { 1.0 } else { 0.0 };
        let danger_l = if self.is_danger(self.next_pos(head, d_l)) { 1.0 } else { 0.0 };
        let danger_r = if self.is_danger(self.next_pos(head, d_r)) { 1.0 } else { 0.0 };

        // Nearest food by Manhattan distance; first wins ties (same as the UI).
        let mut target = self.foods.first().copied().unwrap_or((10, 8));
        let mut best_dist = i32::MAX;
        for &f in &self.foods {
            let d = (f.0 as i32 - head.0 as i32).abs() + (f.1 as i32 - head.1 as i32).abs();
            if d < best_dist {
                best_dist = d;
                target = f;
            }
        }
        let dx = target.0 as i32 - head.0 as i32;
        let dy = target.1 as i32 - head.1 as i32;
        // Project onto the local heading frame (forward dot, right dot).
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
            if self.turbo { 1.0 } else { 0.0 },
        ]
    }

    /// Advance one tick. Action mapping matches the UI: 0=straight,
    /// 1=turn left, 2=turn right. Death ends the episode (the UI auto-respawns;
    /// the sim scores what survived).
    pub fn tick(&mut self, action: usize) {
        if !self.alive || self.ticks >= MAX_TICKS {
            return;
        }
        match action {
            1 => self.dir = (self.dir + 3) % 4,
            2 => self.dir = (self.dir + 1) % 4,
            _ => {}
        }
        let next = self.next_pos(self.worm[0], self.dir);
        if self.is_danger(next) {
            self.alive = false;
            return;
        }
        self.worm.insert(0, next);
        if let Some(idx) = self.foods.iter().position(|&f| f == next) {
            self.foods.remove(idx);
            self.apples += 1;
            self.spawn_food(); // keep the board stocked (UI syncFoodCount)
        } else {
            self.worm.pop(); // no food: tail follows (length constant)
        }
        self.ticks += 1;
        self.path.push(next);
    }

    /// `fitness = APPLE_VALUE * apples + survival_ticks` (see APPLE_VALUE docs).
    pub fn outcome(&self) -> Outcome {
        Outcome {
            apples: self.apples,
            ticks: self.ticks,
            fitness: self.apples as f32 * APPLE_VALUE + self.ticks as f32,
        }
    }

    /// Head positions visited, one per successful tick — ghost replay overlay.
    pub fn path(&self) -> &[(u8, u8)] {
        &self.path
    }

    pub fn apples(&self) -> u32 {
        self.apples
    }
    pub fn ticks(&self) -> u32 {
        self.ticks
    }
    pub fn alive(&self) -> bool {
        self.alive
    }
    pub fn worm_len(&self) -> usize {
        self.worm.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Hand-computed sensor check: head (10,8) facing RIGHT, apple at (14,8)
    /// straight ahead -> [0,0,0, fwd=1,0,0,0, turbo=1].
    #[test]
    fn sensors_food_ahead() {
        let mut sim = Sim::new(1, 1, true);
        sim.foods = vec![(14, 8)];
        assert_eq!(sim.sensors(), [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]);
    }

    /// Apple below (10,12) while facing RIGHT: right dot > 0 -> sensor[5]=1.
    #[test]
    fn sensors_food_right() {
        let mut sim = Sim::new(1, 1, true);
        sim.foods = vec![(10, 12)];
        assert_eq!(sim.sensors(), [0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0]);
    }

    /// Apple behind (6,8) while facing RIGHT: fwd<0, right==0 -> sensor[6]=1.
    #[test]
    fn sensors_food_behind() {
        let mut sim = Sim::new(1, 1, true);
        sim.foods = vec![(6, 8)];
        assert_eq!(sim.sensors(), [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0]);
    }

    /// Non-turbo arena zeroes sensor[7].
    #[test]
    fn sensors_turbo_flag() {
        let mut sim = Sim::new(1, 1, false);
        sim.foods = vec![(14, 8)];
        assert_eq!(sim.sensors()[7], 0.0);
    }

    /// Eating: apple directly ahead grows the worm, bumps apples, restocks food.
    #[test]
    fn eat_grows_and_restocks() {
        let mut sim = Sim::new(3, 1, true);
        sim.foods = vec![(11, 8)];
        let len0 = sim.worm_len();
        sim.tick(0); // straight into (11,8)
        assert_eq!(sim.apples(), 1);
        assert_eq!(sim.worm_len(), len0 + 1);
        assert_eq!(sim.foods.len(), 1, "food restocked after eating");
        assert_eq!(sim.path(), &[(11, 8)]);
        let o = sim.outcome();
        assert_eq!((o.apples, o.ticks), (1, 1));
        assert!((o.fitness - (25.0 + 1.0)).abs() < 1e-6);
    }

    /// WRAP: moving right off col 21 lands on col 0, no death.
    #[test]
    fn wraps_at_edges() {
        let mut sim = Sim::new(5, 0, true);
        sim.worm = vec![(21, 5), (20, 5), (19, 5)];
        sim.foods = vec![(0, 0)]; // far away, irrelevant
        sim.tick(0);
        assert!(sim.alive());
        assert_eq!(sim.worm[0], (0, 5));
    }

    /// Self-collision ends the episode: a grown worm turning into its own body.
    #[test]
    fn self_collision_kills() {
        let mut sim = Sim::new(5, 0, true);
        // Grown worm with its own body directly ahead: moving forward is fatal.
        sim.worm = vec![(5, 5), (5, 6), (5, 7), (5, 8)];
        sim.dir = 1; // DOWN: straight ahead is (5,6) = own body
        sim.foods = vec![(0, 0)];
        sim.tick(0);
        assert!(!sim.alive());
        assert_eq!(sim.ticks(), 0);
    }

    /// Determinism: same seed + same action script -> identical outcome and path.
    #[test]
    fn deterministic_episode() {
        let script = |seed: u64| {
            let mut sim = Sim::new(seed, 6, true);
            let mut rng = crate::rng::Rng::new(seed ^ 0xABCD);
            for _ in 0..MAX_TICKS {
                let action = rng.next_usize(3);
                sim.tick(action);
                if !sim.alive() {
                    break;
                }
            }
            (sim.outcome(), sim.path().to_vec())
        };
        let a = script(11);
        let b = script(11);
        assert_eq!(a.0.fitness, b.0.fitness);
        assert_eq!(a.0.apples, b.0.apples);
        assert_eq!(a.1, b.1);
    }

    /// Episode stops at MAX_TICKS.
    #[test]
    fn episode_capped() {
        let mut sim = Sim::new(13, 0, true);
        for _ in 0..(MAX_TICKS + 50) {
            sim.tick(0); // straight forever on an empty board: wraps, never dies
        }
        assert_eq!(sim.ticks(), MAX_TICKS);
        assert!(sim.alive());
    }
}