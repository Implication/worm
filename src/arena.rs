//! Deterministic snake arena: a faithful server-side port of the browser
//! game engine (`ui/index.html`) so brain versions can be compared on
//! apples / deaths / ticks without a browser in the loop.
//!
//! The port mirrors the shipped UI defaults exactly: 22x16 grid, WRAP walls,
//! CLEAR obstacles, FEAST food (6 on the board), TURBO speed, snake starting
//! at (10,8) heading RIGHT, same 8-dim sensor vector, same action mapping
//! (0 straight / 1 left / 2 right, no 180s), score +10 per apple.
//!
//! Randomness is splitmix64 seeded per game, identical in
//! `scripts/train_challenger.py`, so a game is reproducible from its seed and
//! trainer-evaluated weights transfer to the live arena.

use crate::brains;
use crate::versions::{self, CHALLENGER, CHAMPION};

pub const COLS: usize = 22;
pub const ROWS: usize = 16;
/// FEAST food target (UI `FOOD_COUNT.FEAST`).
pub const FOOD_TARGET: usize = 6;
/// A game that never dies ends here (safety cap; ~1000 ticks of wandering).
pub const MAX_TICKS: u32 = 1000;

/// Directions, UI order: RIGHT, DOWN, LEFT, UP.
const DIRS: [(isize, isize); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];

/// splitmix64 — the same PRNG the trainer uses, so seeds mean the same thing
/// in both languages.
#[derive(Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(seed)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform-ish value in `0..n` (modulo bias is irrelevant for a lab PRNG).
    pub fn below(&mut self, n: u64) -> u64 {
        self.next_u64() % n
    }
}

/// Outcome of one simulated game.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GameResult {
    pub brain_version: &'static str,
    pub seed: u64,
    /// Ticks the snake survived (moves made before death/timeout).
    pub ticks: u32,
    pub apples: u32,
    /// UI scoring: +10 per apple.
    pub score: u32,
    pub died: bool,
    /// Hit MAX_TICKS without dying.
    pub timed_out: bool,
}

/// Per-version aggregates over a batch (or since boot, for /api/arena GET).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct VersionStats {
    pub games: u64,
    pub ticks: u64,
    pub apples: u64,
    pub deaths: u64,
    pub score: u64,
}

impl VersionStats {
    pub fn record(&mut self, g: &GameResult) {
        self.games += 1;
        self.ticks += u64::from(g.ticks);
        self.apples += u64::from(g.apples);
        self.score += u64::from(g.score);
        if g.died {
            self.deaths += 1;
        }
    }
    pub fn avg_survival_ticks(&self) -> f64 {
        if self.games == 0 {
            0.0
        } else {
            self.ticks as f64 / self.games as f64
        }
    }
    pub fn avg_score(&self) -> f64 {
        if self.games == 0 {
            0.0
        } else {
            self.score as f64 / self.games as f64
        }
    }
    pub fn apples_per_game(&self) -> f64 {
        if self.games == 0 {
            0.0
        } else {
            self.apples as f64 / self.games as f64
        }
    }
}

/// One arena batch: per-version stats + the individual game results.
#[derive(Clone, Debug, Default)]
pub struct BatchReport {
    pub challenger_share: u8,
    pub base_seed: u64,
    pub games_requested: u32,
    pub stats: [VersionStats; 2],
    pub results: Vec<GameResult>,
}

impl BatchReport {
    pub fn for_version(&self, name: &str) -> &VersionStats {
        let id = versions::version_id(name).unwrap_or(0);
        &self.stats[id]
    }
}

/// Run `games` simulated games. Each game draws its version assignment and
/// seed from the batch RNG (deterministic in `base_seed`): with the default
/// share the assignment is unbiased over time; share=0/100 are exact.
pub fn run_batch(games: u32, challenger_share: u8, base_seed: u64) -> BatchReport {
    let mut rng = Rng::new(base_seed ^ 0xA5A5_5A5A_5A5A_5A5A);
    let mut report = BatchReport {
        challenger_share,
        base_seed,
        games_requested: games,
        ..Default::default()
    };
    for _ in 0..games {
        // Version assignment drawn before the game seed so the two streams
        // stay independent of how long the game itself runs.
        let share_draw = (rng.next_u64() % 100) as u8;
        let name = if share_draw < challenger_share {
            CHALLENGER
        } else {
            CHAMPION
        };
        let seed = rng.next_u64();
        let result = run_game(name, seed);
        let id = versions::version_id(result.brain_version).unwrap_or(0);
        report.stats[id].record(&result);
        report.results.push(result);
    }
    report
}

/// Simulate one game with the named brain version from a fixed seed.
pub fn run_game(brain_version: &str, seed: u64) -> GameResult {
    let mut rng = Rng::new(seed);
    // Snake: head first, heading RIGHT (UI resetGame).
    let mut snake: Vec<(isize, isize)> = vec![(10, 8), (9, 8), (8, 8), (7, 8)];
    let mut dir = 0usize;
    let mut foods: Vec<(isize, isize)> = Vec::new();
    sync_food(&mut foods, &snake, &mut rng);

    let mut ticks = 0u32;
    let mut apples = 0u32;
    let mut died = false;
    let mut timed_out = false;

    while ticks < MAX_TICKS {
        let sensors = compute_sensors(&snake, dir, &foods);
        let (action, _) = brains::step_version(brain_version, &sensors);
        dir = match action {
            1 => (dir + 3) % 4, // LEFT
            2 => (dir + 1) % 4, // RIGHT
            _ => dir,           // STRAIGHT
        };
        let next = next_pos(snake[0], dir);
        if is_danger(next, &snake) {
            died = true;
            break;
        }
        snake.insert(0, next);
        match foods.iter().position(|f| *f == next) {
            Some(idx) => {
                foods.remove(idx);
                apples += 1;
                sync_food(&mut foods, &snake, &mut rng);
            }
            None => {
                snake.pop();
            }
        }
        ticks += 1;
    }
    if !died && ticks >= MAX_TICKS {
        timed_out = true;
    }

    GameResult {
        brain_version: if brain_version == CHALLENGER {
            CHALLENGER
        } else {
            CHAMPION
        },
        seed,
        ticks,
        apples,
        score: apples * 10,
        died,
        timed_out,
    }
}

/// WRAP-wall next position (UI nextPos with walls === "WRAP").
fn next_pos(head: (isize, isize), dir: usize) -> (isize, isize) {
    let (dx, dy) = DIRS[dir];
    (
        (head.0 + dx).rem_euclid(COLS as isize),
        (head.1 + dy).rem_euclid(ROWS as isize),
    )
}

/// UI isDanger: out of bounds, rock, or body segment (tail tip excluded —
/// it moves away unless the snake grows). CLEAR arena => no rocks.
fn is_danger(pos: (isize, isize), snake: &[(isize, isize)]) -> bool {
    if pos.0 < 0 || pos.0 >= COLS as isize || pos.1 < 0 || pos.1 >= ROWS as isize {
        return true;
    }
    snake
        .iter()
        .take(snake.len().saturating_sub(1))
        .any(|s| *s == pos)
}

fn occupied(x: isize, y: isize, snake: &[(isize, isize)], foods: &[(isize, isize)]) -> bool {
    snake.iter().any(|s| s.0 == x && s.1 == y) || foods.iter().any(|f| f.0 == x && f.1 == y)
}

/// UI syncFoodCount: top the board up to FOOD_TARGET on free cells.
fn sync_food(foods: &mut Vec<(isize, isize)>, snake: &[(isize, isize)], rng: &mut Rng) {
    let mut tries = 0;
    while foods.len() < FOOD_TARGET && tries < 200 {
        tries += 1;
        let x = rng.below(COLS as u64) as isize;
        let y = rng.below(ROWS as u64) as isize;
        if !occupied(x, y, snake, foods) {
            foods.push((x, y));
        }
    }
}

/// UI computeSensors, ported exactly: danger straight/left/right in the local
/// heading frame, nearest-food projections, TURBO constant.
pub fn compute_sensors(snake: &[(isize, isize)], dir: usize, foods: &[(isize, isize)]) -> [f32; 8] {
    let head = snake[0];
    let d_s = dir;
    let d_l = (dir + 3) % 4;
    let d_r = (dir + 1) % 4;

    let danger_s = is_danger(next_pos(head, d_s), snake) as u8;
    let danger_l = is_danger(next_pos(head, d_l), snake) as u8;
    let danger_r = is_danger(next_pos(head, d_r), snake) as u8;

    // Nearest food by Manhattan distance; first minimum wins (UI loop order).
    let mut target = (10isize, 8isize);
    let mut best_dist = i64::MAX;
    for f in foods {
        let d = (f.0 - head.0).abs() + (f.1 - head.1).abs();
        if (d as i64) < best_dist {
            best_dist = d as i64;
            target = *f;
        }
    }
    let dx = target.0 - head.0;
    let dy = target.1 - head.1;
    let (sdx, sdy) = DIRS[d_s];
    let (rdx, rdy) = DIRS[d_r];
    let fwd = dx * sdx + dy * sdy;
    let right = dx * rdx + dy * rdy;

    [
        danger_s as f32,
        danger_l as f32,
        danger_r as f32,
        (fwd > 0) as u8 as f32,
        (right < 0) as u8 as f32,
        (right > 0) as u8 as f32,
        ((fwd < 0) && (right == 0)) as u8 as f32,
        1.0, // TURBO
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rng_is_deterministic() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..100 {
            assert_eq!(a.next_u64(), b.next_u64());
        }
        let mut c = Rng::new(43);
        assert_ne!(Rng::new(42).next_u64(), c.next_u64());
    }

    #[test]
    fn game_is_reproducible_from_seed() {
        let g1 = run_game(CHAMPION, 1234);
        let g2 = run_game(CHAMPION, 1234);
        assert_eq!(g1, g2);
        // Different seeds diverge (not a hard invariant, but sanity).
        let g3 = run_game(CHAMPION, 5678);
        assert!(g1.ticks != g3.ticks || g1.apples != g3.apples);
    }

    #[test]
    fn game_invariants_hold() {
        for seed in 0..25 {
            for name in [CHAMPION, CHALLENGER] {
                let g = run_game(name, seed);
                assert!(g.ticks <= MAX_TICKS);
                assert_eq!(g.score, g.apples * 10);
                assert!(g.died != g.timed_out || (!g.died && !g.timed_out));
                assert!(g.died || g.timed_out, "every game ends dead or timed out");
            }
        }
    }

    #[test]
    fn wrap_walls_keep_the_snake_in_bounds() {
        // The arena is WRAP: a game can only end by body collision, never OOB.
        // run_game never exposes positions, so verify the ported primitives:
        for dir in 0..4 {
            let (x, y) = next_pos((COLS as isize - 1, ROWS as isize - 1), dir);
            assert!((0..COLS as isize).contains(&x));
            assert!((0..ROWS as isize).contains(&y));
            let (x, y) = next_pos((0, 0), (dir + 2) % 4);
            assert!((0..COLS as isize).contains(&x));
            assert!((0..ROWS as isize).contains(&y));
        }
    }

    #[test]
    fn sensors_match_ui_shape() {
        // Snake heading RIGHT at (10,8) with one food straight ahead:
        // fwd>0 set, no danger, TURBO on.
        let snake = vec![(10, 8), (9, 8), (8, 8), (7, 8)];
        let foods = vec![(14, 8)];
        let s = compute_sensors(&snake, 0, &foods);
        assert_eq!(s, [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]);
        // Food behind: fwd<0 && right==0 -> sensor 7 set.
        let foods = vec![(6, 8)];
        let s = compute_sensors(&snake, 0, &foods);
        assert_eq!(s[3], 0.0);
        assert_eq!(s[6], 1.0);
        // Food to the right of a RIGHT-heading snake (down = +y in UI frame):
        // right dot > 0 -> sensor 5.
        let foods = vec![(10, 12)];
        let s = compute_sensors(&snake, 0, &foods);
        assert_eq!(s[4], 0.0);
        assert_eq!(s[5], 1.0);
    }

    #[test]
    fn batch_split_accounts_for_extremes() {
        let all_champ = run_batch(20, 0, 7);
        assert_eq!(all_champ.for_version(CHALLENGER).games, 0);
        assert_eq!(all_champ.for_version(CHAMPION).games, 20);

        let all_chall = run_batch(20, 100, 7);
        assert_eq!(all_chall.for_version(CHAMPION).games, 0);
        assert_eq!(all_chall.for_version(CHALLENGER).games, 20);

        // share=50 over a decent sample: balanced within noise (400 games,
        // sd ~10; allow +-3 sigma).
        let half = run_batch(400, 50, 99);
        let c = half.for_version(CHALLENGER).games;
        let h = half.for_version(CHAMPION).games;
        assert_eq!(c + h, 400);
        assert!((170..=230).contains(&c), "share=50 produced {c}/{h}");
    }

    #[test]
    fn batch_is_deterministic_in_base_seed() {
        let a = run_batch(12, 25, 2024);
        let b = run_batch(12, 25, 2024);
        assert_eq!(a.stats, b.stats);
        assert_eq!(a.results, b.results);
        let c = run_batch(12, 25, 2025);
        assert_ne!(a.results, c.results);
    }

    #[test]
    fn batch_totals_equal_sum_of_games() {
        let rep = run_batch(30, 30, 555);
        for name in [CHAMPION, CHALLENGER] {
            let st = rep.for_version(name);
            let sum_games: u32 = rep
                .results
                .iter()
                .filter(|g| g.brain_version == name)
                .map(|g| g.ticks)
                .sum();
            assert_eq!(st.ticks, u64::from(sum_games));
        }
    }

    /// Regeneration tool for scripts/train_challenger.py's PARITY_VECTORS:
    /// run with `cargo test --quiet -- --nocapture print_parity_vectors`
    /// after any arena change, then update the vectors on both sides.
    #[test]
    fn print_parity_vectors() {
        for seed in 1..=10u64 {
            let g = run_game(CHAMPION, seed);
            println!("PARITY {},{},{},{}", seed, g.ticks, g.apples, g.died as u8);
        }
    }

    /// The parity bridge to scripts/train_challenger.py: the Python arena
    /// port asserts these same champion results on every training run, so
    /// weights trained in Python are only emitted when the two engines agree
    /// bit-for-bit. If the arena changes, regenerate both sides.
    #[test]
    fn parity_vectors_with_trainer() {
        let expected: [(u64, u32, u32, bool); 10] = [
            (1, 99, 20, true),
            (2, 113, 17, true),
            (3, 297, 46, true),
            (4, 167, 29, true),
            (5, 136, 21, true),
            (6, 205, 30, true),
            (7, 104, 21, true),
            (8, 305, 51, true),
            (9, 216, 33, true),
            (10, 129, 21, true),
        ];
        for (seed, ticks, apples, died) in expected {
            let g = run_game(CHAMPION, seed);
            assert_eq!(
                (g.ticks, g.apples, g.died),
                (ticks, apples, died),
                "parity vector drifted for seed {seed}"
            );
        }
    }

    /// Promotion-runbook evaluation harness: prints per-version arena stats
    /// over the same fixed seed range the trainer evaluates on (900_000+).
    /// Run: `cargo test --quiet -- --nocapture arena_evaluation`.
    #[test]
    fn arena_evaluation() {
        const SEED_BASE: u64 = 900_000;
        const N: u64 = 200;
        for name in [CHAMPION, CHALLENGER] {
            let mut apples = 0u64;
            let mut ticks = 0u64;
            let mut deaths = 0u64;
            for i in 0..N {
                let g = run_game(name, SEED_BASE + i);
                apples += u64::from(g.apples);
                ticks += u64::from(g.ticks);
                if g.died {
                    deaths += 1;
                }
            }
            println!(
                "ARENA_EVAL {name} apples/game={:.2} ticks/game={:.1} deaths/game={:.2}",
                apples as f64 / N as f64,
                ticks as f64 / N as f64,
                deaths as f64 / N as f64
            );
            // Sanity floor: a shipped brain must actually eat.
            assert!(apples > 0, "{name} scored zero apples over {N} games");
        }
    }
}
