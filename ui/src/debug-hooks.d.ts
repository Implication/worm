// Window debug hooks installed by eventbus.js / reactive.js / main.js
// (declared here because types/globals.d.ts is owned by the app shell).
interface Window {
  __fireEvent?: (evt: Record<string, any>) => any;
  __eventLog?: () => any[];
  __reactiveToggle?: (on: boolean) => any;
  __reactiveClear?: () => any;
  __reactiveState?: () => any;
  __llmToggle?: () => any;
  __llmEngine?: (id: string) => any;
  __llmState?: () => any;
  __clusterSnapshot?: (snapshot: Record<string, any>) => void;
  __clusterState?: () => any;
  __wormHead?: () => { x: number, y: number };
  __duskBackdropDebug?: () => any;
  __duskRigDebug?: () => any;
  __stepWorm?: (n?: number) => void;
  __stepWeather?: (n?: number, dt?: number) => void;
  __sandboxToggle?: (on?: boolean) => any;
  __sandboxState?: () => any;
  // Per-world architecture (worm#83): spec-override hook for A/B proofs.
  // patch: null (theme default) | spec-id string | partial spec object.
  __sandboxArch?: (patch?: any) => any;
  __stepSandbox?: (n?: number) => any;
  __sfxCue?: (name: string) => any;
  // Per-source volume mixer (audio trims + persistence probe).
  __audioMix?: () => any;
  __setAudioMix?: (m: Record<string, any>) => any;
  // Read-only ambient bed probe (theme/weather/gain/cutoff/noise state).
  __audioAmbient?: () => any;
  __sandboxDebug?: () => any;
  __sandboxDriveThroughSolid?: (maxSteps?: number) => any;
  __stuckState?: () => any;
  __arcticAnchorsDebug?: () => any;
  __stuckCorpus?: () => string;
  __stuckCorpusClear?: () => void;
  // World Scribe (worm#66): chronicle observability + deterministic world probes.
  __chronicle?: () => any;
  __chronicleClear?: () => number;
  __chronicleAdd?: (kind: string, x: number, y: number, data?: Record<string, any>) => any;
  __chronicleWorld?: (x: number, y: number) => any;
  // World Mutation Ledger (worm#106): slot-based world evolution hooks —
  // stats + recent mutations, full clear, typed-mutation injection.
  __ledger?: () => any;
  __ledgerClear?: () => number;
  __ledgerAdd?: (kind: string, sx: number, sy: number, data?: Record<string, any>) => any;
  // Decoupled species/brain, dreams, and sandbox NPC ecosystem hooks.
  __ecosystem?: () => any;
  __dreamState?: () => any;
  __dreamForce?: (id?: string) => any;
  __dreamClear?: () => any;
  __dreamsToggle?: (on: boolean) => any;
  __dreamsReset?: () => any;
  // World Director (worm#108): autonomous evolution clock — schedule state +
  // district report, forced proposal lane, session toggle, speed multiplier,
  // fresh-clock reset.
  __director?: () => any;
  __directorForce?: (lane?: string) => any;
  __directorToggle?: (on?: boolean) => any;
  __directorSpeed?: (mult: number) => any;
  __directorReset?: () => any;
  // Worm contact lane (worm#204): read-only scrape-lane snapshot — lane tick,
  // cumulative chips, tracked cooldown slots, tuning bounds.
  __wormScrapes?: () => any;
  __phaseThroughToggle?: (on?: boolean) => any;
  __weatherState?: () => {
    weather: string;
    theme: string;
    activeFront: { weather: string; baseline: string; startsAt: number; endsAt: number } | null;
    pill: string | null;
    menuSelection: string | null;
  };
  // Theme-native meteor palette readback (worm#220): which style the live
  // theme resolves to, with the key colors as hex strings. Read-only.
  __meteorStyle?: () => {
    theme: string;
    id: string;
    flash: string;
    sparkA: string;
    sparkB: string;
    sheet: string;
    rock: string;
    holoA: string;
    holoB: string;
    trailCore: string;
    trailA: string;
    trailB: string;
    loomL: string;
    loomR: string;
  };
  __speciesSet?: (id: string | null) => any;
  __speciesCycle?: (dir?: number) => any;
  __speciesState?: () => any;
  __ecoToggle?: (on: boolean) => any;
  __ecoReset?: () => any;
  __ecoState?: () => any;
  // Named NPC Residents (worm#110): cast snapshot probe.
  __residents?: () => any;
  // Named NPC Residents toggle (worm#198): persisted cast lane toggle,
  // default off — independent of __ecoToggle.
  __residentsToggle?: (on: boolean) => any;
  // Event-motivated camera follow (worm#125, A6): inject a live story event
  // through the renderer's push seam, read the bounded queue + episode state,
  // clear on demand (world switch / replay seek).
  __storyOffer?: (evt: Record<string, any>) => any;
  __storyDebug?: () => any;
  __storyClear?: (reason?: string) => any;
  // Server World bridge (worm#111): Living World sync state probe + forced
  // sync (returns the sync promise).
  __serverWorld?: () => any;
  __serverWorldSync?: () => any;
  // worm#274 force seam: debug hooks that trigger a server-owned world action
  // (a weather front, or the landmark's next visible change) via
  // POST /api/world/:theme/force, then re-poll. Resolve with the forced
  // summary + the new landmark state, or an error envelope; fail-open when
  // the server is unreachable. The server owns durable facts — these never
  // fabricate progress client-side.
  __forceWorldFront?: (weather: string) => Promise<{ ok: boolean, forced?: string | null, landmark?: any, reason?: string, status?: number, error?: string }>;
  __forceLandmarkEvent?: () => Promise<{ ok: boolean, forced?: string | null, landmark?: any, reason?: string, status?: number, error?: string }>;
  // worm#68: Timeline Scrubber + spectator free-roam. These are objects with
  // methods (seek/enter/exit/replay; hop/toggle/state) for the headless e2e.
  __scrubber?: any;
  __spectator?: any;
  // Ambient HUD (worm#123): Observe-only idle chrome hide + touch wake —
  // snapshot probe (state/idleMs/timerArmed/chromeHidden/counters); patch
  // { idleMs } reconfigures the window (headless e2e harness).
  __ambientHud?: (patch?: { idleMs?: number }) => any;
  // worm#156 (A7 soak): exposes the worm#64 benchmark seam — install/remove a
  // full-replacement pilot policy (sensors/act). Null default; product
  // behavior unchanged when unused. Returns true when the override is null.
  __pilotOverride?: (policy?: { sensors: () => number[], act: (s: number[]) => { action: number, probs: number[] } } | null) => boolean;
  // worm#264 (P1 massing study) headless-evidence seams. Null-by-default test
  // surface; product behavior unchanged when unused.
  /** Staged landmark pose ("early" | "active" | "near-complete"); the renderer
   *  falls back to near-complete for anything else. Presentation choice,
   *  never state. */
  __arcologyStage?: string | null;
  /** Writes the free-look camera pose (az/el/dist, clamped like user input);
   *  returns the applied pose. Deterministic framing for the stills. */
  __setCamPose?: (pose: { az?: number, el?: number, dist?: number }) => { az: number, el: number, dist: number } | null;
  /** Teleports the worm head to a cell (body snapped to a straight trail) so a
   *  driver can frame a far landmark; the landmark never moves. Returns the
   *  new head cell + body length, or null when unavailable. */
  __setWormCell?: (x: number, y: number) => { x: number, y: number, len: number } | null;
  // worm#149 (share): scene-link + postcard seams for the headless e2e.
  /** Builds the current scene link (whitelisted seed/theme/weather/pose). */
  __shareSceneLink?: () => string;
  /** Applies a scene link (full URL, ?search or bare payload) mid-session;
   *  returns the apply result + parsed scene, or a stable error envelope. */
  __shareApplySceneLink?: (ref: string) => any;
  /** Captures the rendered canvas (no HUD) without downloading; opts.ts pins
   *  the render clock for deterministic headless frames. */
  __postcardCapture?: (opts?: { ts?: number, dt?: number }) => any;
}