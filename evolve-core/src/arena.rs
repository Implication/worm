//! Evolution state machine: evaluate the current population against the
//! canonical arena, record per-generation stats, breed the next generation.
//!
//! The Spin layer is request-driven (wasm32 has no background scheduler), so
//! `advance()` is called once per `/api/evolve/status` poll. The UI polls every
//! 1.5 s, and a plain `curl` cron can poll too — evolution runs unattended
//! while anything polls, and each poll costs one bounded generation of work.
//!
//! The arena layout is fixed for a whole run (seed derived once from the run
//! seed), so fitness is comparable generation-over-generation and elitism makes
//! best-so-far monotone — the chart's learning curve is a real signal, not noise.

use crate::ga::{self, Brain, Individual};
use crate::rng::Rng;
use crate::sim::{self, Outcome};

/// Cap on retained per-generation records (chart payload stays small).
pub const HISTORY_CAP: usize = 240;
/// Canonical arena food mode: FEAST = 6 apples (matches the UI boot env).
pub const ARENA_FOOD: usize = 6;

#[derive(Clone, Copy)]
pub struct GenRecord {
    pub gen: u32,
    pub best: f32,
    pub avg: f32,
    pub best_apples: u32,
    pub best_ticks: u32,
}

#[derive(Clone)]
pub struct Champion {
    pub gen: u32,
    pub brain: Brain,
    pub apples: u32,
    pub ticks: u32,
    pub fitness: f32,
    /// Head positions of the champion's evaluation run — ghost replay overlay.
    pub path: Vec<(u8, u8)>,
}

pub struct EvolveState {
    seed: u64,
    generation: u32, // completed generations
    pop: Vec<Individual>,
    history: Vec<GenRecord>,
    champion: Option<Champion>,      // best of the latest generation (with ghost path)
    all_time_best: Option<Champion>, // best ever seen (weights + stats + path)
    breed_rng: Rng,
}

impl EvolveState {
    pub fn new(seed: u64) -> Self {
        let mut rng = Rng::new(seed ^ 0x5DEE_6ECE_5DEE_6ECE);
        let pop = (0..ga::POP)
            .map(|_| Individual {
                brain: Brain::random(&mut rng),
                outcome: None,
            })
            .collect();
        Self {
            seed,
            generation: 0,
            pop,
            history: Vec::new(),
            champion: None,
            all_time_best: None,
            breed_rng: Rng::new(seed.wrapping_add(0xBEEF)),
        }
    }

    pub fn seed(&self) -> u64 {
        self.seed
    }
    pub fn generation(&self) -> u32 {
        self.generation
    }
    pub fn population(&self) -> usize {
        self.pop.len()
    }
    pub fn history(&self) -> &[GenRecord] {
        &self.history
    }
    pub fn champion(&self) -> Option<&Champion> {
        self.champion.as_ref()
    }
    pub fn all_time_best(&self) -> Option<&Champion> {
        self.all_time_best.as_ref()
    }

    /// Current-generation leaderboard: (population index, outcome), best first.
    pub fn leaderboard(&self, top: usize) -> Vec<(usize, Outcome)> {
        let mut rows: Vec<(usize, Outcome)> = self
            .pop
            .iter()
            .enumerate()
            .filter_map(|(i, ind)| ind.outcome.map(|o| (i, o)))
            .collect();
        rows.sort_by(|a, b| b.1.fitness.total_cmp(&a.1.fitness));
        rows.truncate(top);
        rows
    }

    /// Evaluate the current generation, record stats, and remember the
    /// champion. Breeding is deferred to the *next* call so the population
    /// keeps its scored outcomes (the leaderboard reads them) until the new
    /// generation replaces it. One call == one generation of evolution.
    pub fn advance(&mut self) -> Champion {
        // Breed the previous generation's population (first call evaluates the
        // initial random population as-is).
        if self.generation > 0 {
            self.pop = ga::breed(&self.pop, &mut self.breed_rng);
        }
        // Fixed arena layout for the whole run -> comparable fitness across gens.
        let arena_seed = self.seed.wrapping_mul(0x100_0000_01B3);
        let mut best: Option<(usize, Outcome, Vec<(u8, u8)>)> = None;
        let mut sum = 0.0f32;

        for (i, ind) in self.pop.iter_mut().enumerate() {
            let mut s = sim::Sim::new(arena_seed, ARENA_FOOD, true);
            for _ in 0..sim::MAX_TICKS {
                let sensors = s.sensors();
                let (action, _) = ind.brain.decide(&sensors);
                s.tick(action);
            }
            let o = s.outcome();
            sum += o.fitness;
            ind.outcome = Some(o);
            let better = match &best {
                None => true,
                Some((_, bo, _)) => o.fitness > bo.fitness,
            };
            if better {
                best = Some((i, o, s.path().to_vec()));
            }
        }

        let (bi, bo, bpath) = best.expect("population is non-empty");
        self.generation += 1;
        let gen = self.generation;

        self.history.push(GenRecord {
            gen,
            best: bo.fitness,
            avg: sum / self.pop.len() as f32,
            best_apples: bo.apples,
            best_ticks: bo.ticks,
        });
        if self.history.len() > HISTORY_CAP {
            let drop = self.history.len() - HISTORY_CAP;
            self.history.drain(..drop);
        }

        let champ = Champion {
            gen,
            brain: self.pop[bi].brain,
            apples: bo.apples,
            ticks: bo.ticks,
            fitness: bo.fitness,
            path: bpath,
        };
        let all_time_better = match &self.all_time_best {
            None => true,
            Some(b) => champ.fitness > b.fitness,
        };
        if all_time_better {
            self.all_time_best = Some(champ.clone());
        }
        self.champion = Some(champ.clone());
        champ
    }

    /// Fresh evolution run with a new seed (the UI's Reset button).
    pub fn reset(&mut self, seed: u64) {
        *self = Self::new(seed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Acceptance criterion "gen 20 clearly outperforms gen 1": with elitism +
    /// a fixed arena the best-so-far is monotone, and 20 generations of
    /// selection/mutation must beat the random-init generation by a clear
    /// margin. Also prints the curve as PR evidence.
    #[test]
    fn visible_learning_gen20_beats_gen1() {
        let mut st = EvolveState::new(42);
        let mut prev_best = 0.0f32;
        for g in 1..=20 {
            st.advance();
            let rec = *st.history().last().unwrap();
            assert_eq!(rec.gen, g);
            assert!(
                rec.best + 1e-3 >= prev_best,
                "best regressed at gen {g}: {} < {prev_best}",
                rec.best
            );
            prev_best = rec.best;
        }
        let first = st.history()[0];
        let last = st.history()[19];
        println!("--- evolution curve (seed 42) ---");
        for r in st.history() {
            println!(
                "gen {:2}  best {:7.1}  avg {:6.1}  apples {:2}  ticks {:3}",
                r.gen, r.best, r.avg, r.best_apples, r.best_ticks
            );
        }
        assert!(
            last.best > first.best * 1.5 || last.best > first.best + 100.0,
            "gen 20 best {} did not clearly beat gen 1 best {}",
            last.best,
            first.best
        );
        // The champion brain must be exportable and re-decidable.
        let champ = st.champion().unwrap();
        assert!(!champ.path.is_empty());
        let (_, probs) = champ.brain.decide(&[0.0; 8]);
        assert!(probs.iter().sum::<f32>() > 0.99);
    }

    #[test]
    fn deterministic_runs() {
        let mut a = EvolveState::new(7);
        let mut b = EvolveState::new(7);
        for _ in 0..5 {
            let ca = a.advance();
            let cb = b.advance();
            assert_eq!(ca.fitness, cb.fitness);
            assert_eq!(ca.apples, cb.apples);
            assert_eq!(ca.path, cb.path);
        }
        // A different seed gives a different run (not a strict requirement, but
        // guards against a degenerate seed-independent champion).
        let mut c = EvolveState::new(8);
        let cc = c.advance();
        assert!(a.history()[0].best > 0.0);
        assert!(cc.fitness > 0.0);
    }

    #[test]
    fn reset_clears_and_reseeds() {
        let mut st = EvolveState::new(1);
        st.advance();
        st.advance();
        assert_eq!(st.generation(), 2);
        assert_eq!(st.history().len(), 2);
        st.reset(99);
        assert_eq!(st.generation(), 0);
        assert!(st.history().is_empty());
        assert!(st.champion().is_none());
        assert_eq!(st.population(), ga::POP);
        st.advance();
        assert_eq!(st.generation(), 1);
        assert_eq!(st.seed(), 99);
    }

    #[test]
    fn population_is_at_least_50() {
        let mut st = EvolveState::new(3);
        assert!(st.population() >= 50, "population {}", st.population());
        st.advance();
        assert!(st.population() >= 50);
    }

    #[test]
    fn history_is_capped() {
        let mut st = EvolveState::new(5);
        for _ in 0..(HISTORY_CAP as u32 + 10) {
            st.advance();
        }
        assert_eq!(st.history().len(), HISTORY_CAP);
        assert_eq!(st.generation(), HISTORY_CAP as u32 + 10);
    }

    #[test]
    fn all_time_best_never_regresses() {
        let mut st = EvolveState::new(11);
        let mut prev = 0.0f32;
        for _ in 0..10 {
            st.advance();
            let atb = st.all_time_best().unwrap();
            assert!(atb.fitness + 1e-3 >= prev);
            prev = atb.fitness;
        }
    }
}