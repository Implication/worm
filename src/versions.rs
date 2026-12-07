//! Brain version registry and traffic-split resolution for the A/B canary.
//!
//! Two autopilot versions ship in the component: `champion` (the original
//! seed-7 trained weights) and `challenger` (retrained via
//! `scripts/train_challenger.py`). Traffic splitting is a single knob —
//! `challenger_share` (percent of un-hinted traffic that goes to the
//! challenger) — configurable at runtime via `POST /api/config`, with a
//! shipped default from the Spin manifest variables and a code fallback.
//! Promotion ("challenger becomes the primary brain") is `challenger_share`
//! -> 100; rollback is -> 0. See README "Promotion & rollback runbook".

use std::sync::Mutex;

pub const CHAMPION: &str = "champion";
pub const CHALLENGER: &str = "challenger";

/// All shipped brain versions, in metrics/registry order (index == version id).
pub const NAMES: [&str; 2] = [CHAMPION, CHALLENGER];

/// One-line model-card description per version (surfaced by /api/meta).
pub const DESCRIPTIONS: [&str; 2] = [
    "original seed-7 trained autopilot (src/weights.rs)",
    "retrained challenger (scripts/train_challenger.py -> src/weights_challenger.rs)",
];

/// Shipped default split (percent to the challenger): 90/10 champion/challenger.
/// Mirrors `worm_challenger_share` in spin.toml; used when the manifest
/// variable is unavailable and no runtime override is set.
pub const DEFAULT_CHALLENGER_SHARE: u8 = 10;

/// Map a version name to its registry index, or None when unknown.
pub fn version_id(name: &str) -> Option<usize> {
    NAMES.iter().position(|n| *n == name)
}

/// True when `name` is a shipped brain version.
pub fn is_known(name: &str) -> bool {
    version_id(name).is_some()
}

/// Resolve the brain version for one un-hinted request/game from a monotonic
/// sequence number and the configured challenger share (percent).
///
/// Error-diffusion (Bresenham) split: the challenger's `share` slots are
/// spread evenly across every 100 consecutive sequence numbers, so traffic
/// interleaves instead of arriving in bursts, and any aligned window of 100
/// contains exactly `share` challenger requests. share=0 -> champion only,
/// share=100 -> challenger only. Deterministic: same seq -> same version.
pub fn split_version(seq: u64, challenger_share: u8) -> &'static str {
    let share = u128::from(challenger_share);
    let below = (seq as u128) * share / 100;
    let upto = ((seq as u128) + 1) * share / 100;
    if upto > below {
        CHALLENGER
    } else {
        CHAMPION
    }
}

/// Validate a requested challenger share (percent). Rejects > 100.
pub fn valid_share(share: u64) -> bool {
    share <= 100
}

// ---------------------------------------------------------------------------
// Runtime configuration
// ---------------------------------------------------------------------------
//
// Precedence: runtime override (POST /api/config, in-component memory, reset
// on pod restart) > Spin manifest variables (`[component.*.variables]` in
// spin.toml, read once and cached) > DEFAULT_CHALLENGER_SHARE.
//
// The override is deliberately volatile: a canary split is an experiment
// state, and a pod restart returning to the shipped default is the safe
// direction (champion keeps serving). The runbook documents re-asserting
// after restarts.

/// Runtime override set via POST /api/config. None = no override.
static SHARE_OVERRIDE: Mutex<Option<u8>> = Mutex::new(None);

/// Cache of the manifest-variable read: outer None = not read yet,
/// inner None = variables unavailable/invalid (fall back to the code default).
static VARS_CACHE: Mutex<Option<Option<u8>>> = Mutex::new(None);

/// Where the effective configuration came from (for /api/config + /api/meta).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ShareSource {
    Override,
    ManifestVariables,
    CodeDefault,
}

/// Set (or clear, with None) the runtime challenger-share override.
pub fn set_share_override(share: Option<u8>) {
    let mut guard = SHARE_OVERRIDE.lock().unwrap();
    *guard = share;
}

/// Current runtime override, if any.
pub fn share_override() -> Option<u8> {
    *SHARE_OVERRIDE.lock().unwrap()
}

/// Read `worm_challenger_share` from the Spin manifest variables (cached).
async fn read_manifest_share() -> Option<u8> {
    let raw = spin_sdk::variables::get("worm_challenger_share")
        .await
        .ok()?;
    raw.trim()
        .parse::<u64>()
        .ok()
        .and_then(|v| if valid_share(v) { Some(v as u8) } else { None })
}

/// The effective challenger share plus its source, applying the precedence
/// order documented above. The manifest read happens at most once per pod.
pub async fn effective_share() -> (u8, ShareSource) {
    if let Some(s) = share_override() {
        return (s, ShareSource::Override);
    }
    {
        let mut cache = VARS_CACHE.lock().unwrap();
        if cache.is_none() {
            *cache = Some(read_manifest_share().await);
        }
        if let Some(Some(s)) = *cache {
            return (s, ShareSource::ManifestVariables);
        }
    }
    (DEFAULT_CHALLENGER_SHARE, ShareSource::CodeDefault)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_is_stable() {
        assert_eq!(NAMES, [CHAMPION, CHALLENGER]);
        assert_eq!(version_id("champion"), Some(0));
        assert_eq!(version_id("challenger"), Some(1));
        assert_eq!(version_id("Champion"), None);
        assert_eq!(version_id(""), None);
        assert!(is_known(CHAMPION) && is_known(CHALLENGER));
        assert!(!is_known("v3"));
    }

    #[test]
    fn split_is_exact_and_interpretable() {
        // share=0: champion forever. share=100: challenger forever.
        for seq in 0..250 {
            assert_eq!(split_version(seq, 0), CHAMPION);
            assert_eq!(split_version(seq, 100), CHALLENGER);
        }
        // Exactly `share` challenger slots per aligned 100-window, for every
        // share value (telescoping sum of the error-diffusion increments).
        for share in [0u8, 1, 7, 10, 25, 33, 50, 90, 100] {
            let count = (0..100u64)
                .filter(|s| split_version(*s, share) == CHALLENGER)
                .count();
            assert_eq!(count as u64, u64::from(share), "share={share}");
        }
        // Interleaving: at share=50 any 20 consecutive seq numbers are exactly
        // half challenger (the old seq%100 window clustered them in bursts).
        let half = (0..20u64)
            .filter(|s| split_version(*s, 50) == CHALLENGER)
            .count();
        assert_eq!(half, 10);
        // At share=10 challengers never cluster: gaps between them are 10.
        let mut last = None;
        for s in 0..100u64 {
            if split_version(s, 10) == CHALLENGER {
                if let Some(prev) = last {
                    assert_eq!(s - prev, 10);
                }
                last = Some(s);
            }
        }
        // The split is deterministic: same seq -> same version.
        assert_eq!(split_version(42, 25), split_version(42, 25));
    }

    #[test]
    fn share_validation() {
        assert!(valid_share(0) && valid_share(10) && valid_share(100));
        assert!(!valid_share(101));
        assert!(!valid_share(u64::MAX));
    }

    #[test]
    fn override_takes_precedence_and_clears() {
        // Synchronous part of the precedence chain (no async host calls here).
        assert_eq!(share_override(), None);
        set_share_override(Some(50));
        assert_eq!(share_override(), Some(50));
        set_share_override(None);
        assert_eq!(share_override(), None);
    }
}
