// Live dev tuner (worm#60): lil-gui gated behind ?tune=1 or Shift+G.
// worm#148: camera bookmarks + anchor inspection live here too — same panel,
// same lazy load, no second settings surface and no network writes.
import { showToast } from './toast.js';
import {
  createBookmarkStore, parseBookmark, serializeBookmark, subjectPresent,
} from './tuner-bookmarks.js';

const GUI_SOURCES = [
  "https://cdn.jsdelivr.net/npm/lil-gui@0.20.0/dist/lil-gui.esm.js",
  "https://unpkg.com/lil-gui@0.20.0/dist/lil-gui.esm.js",
];

async function loadLilGui() {
  let lastErr = null;
  for (const src of GUI_SOURCES) {
    try {
      return await import(src);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("lil-gui unavailable");
}

/**
 * Pure preset builder: the tuner snapshot → the JSON shape "Copy Preset
 * JSON" emits (and node tests validate). Structured for feeding back into
 * data.js (THEME_ATMOSPHERE / WEATHER_REGISTRY) and postfx.js profiles.
 */
export function buildPreset(t) {
  const fx = (t && t.fx) || {};
  return JSON.stringify({
    _comment: "worm tuner preset — feed values back into data.js (THEME_ATMOSPHERE / WEATHER_REGISTRY) and postfx.js (POSTFX_PROFILES)",
    fog: { color: t.fogColor, density: t.fogDensity, decorFog: t.decorFog },
    lights: {
      ambient: { color: t.ambColor, intensity: t.ambI },
      sun: { color: t.sunColor, intensity: t.sunI },
      fill: { color: t.fillColor, intensity: t.fillI },
    },
    bloom: { strength: fx.bloomStrength, threshold: fx.bloomThreshold, radius: fx.bloomRadius },
    grade: { brightness: fx.brightness, contrast: fx.contrast, saturation: fx.saturation, tint: fx.tint },
    horrorFX: { grain: fx.grain, scanline: fx.scanline, vignette: fx.vignette, chromaticAberration: fx.chromaticAberration },
    particles: { countMultiplier: t.particleMul, windSpeed: t.windSpeed, snowCover: t.snowCover },
    context: { weather: t.weather, theme: t.theme },
  }, null, 2);
}

/**
 * initTuner(getVoxel3D, opts)
 * getVoxel3D: () => voxel3D | null (live module binding; null before ready).
 * opts: { search } — query override for tests; { showToast } — toast hook.
 * Wires ?tune=1 auto-open + Shift+G toggle + window probes, and returns
 * { toggle, copyPreset, isOpen }. Fire-and-forget safe: a CDN failure only
 * warns (never breaks boot).
 */
export function initTuner(getVoxel3D, opts) {
  const o = opts || {};
  const toast = o.showToast !== false ? showToast : null;
  const search = o.search !== undefined ? o.search : (typeof location !== "undefined" ? location.search : "");
  const autoOpen = new URLSearchParams(search).get("tune") === "1";

  let gui = null;
  let open = false;

  // Local bookmark store (worm#148): localStorage when usable, an in-memory
  // list otherwise. Session-local by design — no network, no server writes.
  const store = createBookmarkStore(typeof localStorage !== "undefined" ? localStorage : null);
  // Set by ensureGui once the folders exist; capture paths refresh through it.
  /** @type {(() => void) | null} */
  let refreshBookmarkFolders = null;

  function toastMsg(msg) { if (toast) toast(msg); }

  /**
   * Resolve a bookmark reference: a stored name/id, raw envelope JSON, or a
   * bookmark object. Everything rides the SAME strict parser the import
   * contract uses — no reference path bypasses range/version checks.
   * @param {string | object} ref
   * @returns {{ok: true, bookmark: import('./tuner-bookmarks.js').TunerBookmark} | {ok: false, error: {code: string, message: string}}}
   */
  function resolveBookmark(ref) {
    if (typeof ref === "string") {
      const trimmed = ref.trim();
      if (trimmed.startsWith("{")) return parseBookmark(trimmed);
      const found = store.list().find((b) => b.name === trimmed || b.id === trimmed);
      return found
        ? parseBookmark(JSON.stringify(found))
        : { ok: false, error: { code: "not-found", message: `no bookmark "${trimmed}"` } };
    }
    if (ref && typeof ref === "object") return parseBookmark(JSON.stringify(ref));
    return { ok: false, error: { code: "bad-ref", message: "bookmark reference must be a name, JSON string or object" } };
  }

  /**
   * Freeze the camera (Observe suspended, world untouched) and apply one
   * validated bookmark: world context → presentation → look → pose, in that
   * order so a theme hop can never clobber the frozen composition.
   * @param {string | object} ref
   * @returns {{ok: true, bookmark: import('./tuner-bookmarks.js').TunerBookmark, applied: any, missingSubject: boolean, sandboxMismatch: boolean, notes: string[]} | {ok: false, error: {code: string, message: string}}}
   */
  function applyBookmark(ref) {
    const v = getVoxel3D();
    if (!v || !v.bookmarkFreeze) return { ok: false, error: { code: "renderer-unready", message: "renderer not ready" } };
    const resolved = resolveBookmark(ref);
    if (resolved.ok === false) return resolved; // rejected imports never touch the camera
    const bm = resolved.bookmark;
    /** @type {string[]} */
    const notes = [];
    v.bookmarkFreeze();
    // World context through the existing applyWorld seam — quiet: a bookmark
    // hop must not fire world-change toasts over the editor.
    const now = v.getTune ? v.getTune() : null;
    const patch = {};
    if (now) {
      if (bm.theme && bm.theme !== now.theme) patch.theme = bm.theme;
      if (bm.weather && bm.weather !== now.weather) patch.weather = bm.weather;
    }
    if (Object.keys(patch).length > 0 && o.applyWorld) {
      o.applyWorld(patch, false);
      notes.push(`world → ${patch.theme || (now && now.theme)}/${patch.weather || (now && now.weather)}`);
    }
    // Presentation flags (null at capture = leave untouched).
    const pres = bm.presentation || /** @type {{clouds: boolean|null, cutaway: boolean|null}} */ ({});
    if (typeof pres.clouds === "boolean" && v.setClouds && v.cloudsOn !== pres.clouds) {
      v.setClouds(pres.clouds);
      notes.push(`clouds ${pres.clouds ? "on" : "off"}`);
    }
    if (typeof pres.cutaway === "boolean" && v.setCutawayEnabled && v.cutawayEnabled !== pres.cutaway) {
      v.setCutawayEnabled(pres.cutaway);
      notes.push(`cutaway ${pres.cutaway ? "on" : "off"}`);
    }
    // Look overrides (range-validated at parse; applyTune is the single seam).
    if (bm.tune && v.applyTune) {
      v.applyTune(bm.tune);
      notes.push("look overrides");
    }
    // Pose last: the composition itself (renderer clamps to live limits).
    const applied = v.bookmarkApplyPose(bm.pose);
    // Subject report against the LIVE anchor pool — never fatal (a missing
    // subject is a handoff warning, not an apply failure).
    const missingSubject = !!bm.subject && !subjectPresent(bm.subject, v.anchors ? v.anchors() : []);
    const sd = v.sandboxDebug ? v.sandboxDebug() : null;
    const sandboxMismatch = typeof bm.sandbox === "boolean" && sd && typeof sd.on === "boolean" && bm.sandbox !== sd.on;
    return { ok: true, bookmark: bm, applied, missingSubject, sandboxMismatch, notes };
  }

  /**
   * Capture the live view under `name`, persist it and hand back the copy.
   * @param {string} name
   * @param {{kind: string, id: string, x: number, y: number, z: number} | null} [subject]
   * @returns {{ok: true, bookmark: import('./tuner-bookmarks.js').TunerBookmark, persisted: boolean} | {ok: false, error: {code: string, message: string}}}
   */
  function captureBookmarkNamed(name, subject) {
    const v = getVoxel3D();
    if (!v || !v.bookmarkCapture) return { ok: false, error: { code: "renderer-unready", message: "renderer not ready" } };
    const bm = v.bookmarkCapture(name, subject || null);
    const saved = store.save(bm);
    if (saved.ok === false) return saved;
    if (refreshBookmarkFolders) refreshBookmarkFolders();
    return { ok: true, bookmark: saved.bookmark, persisted: store.available };
  }

  /**
   * Cancel editing: restore the pre-freeze pose + owner (Observe included).
   * @returns {{ok: boolean, restored: boolean, session?: {wasObserve: boolean, prevFree: boolean, worldPaused: boolean} | null}}
   */
  function cancelBookmarkEdit() {
    const v = getVoxel3D();
    if (!v || !v.bookmarkThaw) return { ok: false, restored: false };
    const ended = v.bookmarkThaw(true);
    return {
      ok: true,
      restored: !!ended,
      session: ended ? { wasObserve: ended.wasObserve, prevFree: ended.prevFree, worldPaused: ended.worldPaused } : null,
    };
  }

  /** Copy one bookmark's versioned JSON to the clipboard (+ console). */
  function copyBookmarkJson(b) {
    const json = serializeBookmark(b);
    console.log("[worm tuner] bookmark JSON:\n" + json);
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(json).then(
        () => { toastMsg("Bookmark JSON copied + logged"); },
        () => { toastMsg("Bookmark JSON logged to console"); },
      );
    } else {
      toastMsg("Bookmark JSON logged to console");
    }
    return json;
  }

  function copyPreset() {
    const v = getVoxel3D();
    if (!v || !v.getTune) return "";
    const json = buildPreset(v.getTune());
    console.log("[worm tuner] preset JSON:\n" + json);
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(json).then(
        () => { if (toast) toast("Preset JSON copied + logged"); },
        () => { if (toast) toast("Preset JSON logged to console"); },
      );
    } else if (toast) {
      toast("Preset JSON logged to console");
    }
    return json;
  }

  // Audio-mix counterpart to copyPreset: emits the live per-source + master
  function copyAudioMix() {
    const audio = o.audio;
    if (!audio || !audio.getSourceVolumes) return "";
    const json = JSON.stringify(audio.getSourceVolumes(), null, 2);
    console.log("[worm tuner] audio mix:\n" + json);
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(json).then(
        () => { if (toast) toast("Audio mix copied + logged"); },
        () => { if (toast) toast("Audio mix logged to console"); },
      );
    } else if (toast) {
      toast("Audio mix logged to console");
    }
    return json;
  }

  async function ensureGui() {
    if (gui) return gui;
    const v = getVoxel3D();
    if (!v || !v.getTune || !v.applyTune) throw new Error("tuner: renderer not ready");
    const mod = await loadLilGui();
    const GUI = mod.GUI || mod.default;
    const t = v.getTune();
    // Controller state mirrors the live snapshot; every write goes through
    // applyTune so the renderer stays the single source of truth.
    const s = {
      fogColor: t.fogColor, fogDensity: t.fogDensity, decorFog: t.decorFog,
      ambColor: t.ambColor, ambI: t.ambI,
      sunColor: t.sunColor, sunI: t.sunI,
      fillColor: t.fillColor, fillI: t.fillI,
      particleMul: t.particleMul, windSpeed: t.windSpeed, snowCover: t.snowCover,
      trailGain: t.trailGain, resGain: t.resGain, moodFloor: t.moodFloor, cues: t.cues,
      bloomStrength: t.fx.bloomStrength, bloomThreshold: t.fx.bloomThreshold, bloomRadius: t.fx.bloomRadius,
      brightness: t.fx.brightness, contrast: t.fx.contrast, saturation: t.fx.saturation, tint: t.fx.tint,
      grain: t.fx.grain, scanline: t.fx.scanline, vignette: t.fx.vignette, chromaticAberration: t.fx.chromaticAberration,
    };
    const g = new GUI({ title: "Worm Tuner — Shift+G" });
    g.domElement.style.zIndex = "55";   // above the sticky header, below toasts
    // Offset from the viewport corner + scroll cap: the folders can outgrow a
    // short viewport, and the title bar must stay reachable.
    g.domElement.style.top = "8px";
    g.domElement.style.right = "8px";
    g.domElement.style.maxHeight = "calc(100vh - 16px)";
    g.domElement.style.overflowY = "auto";

    const fFog = g.addFolder("Fog");
    fFog.addColor(s, "fogColor").name("fogColor").onChange((x) => v.applyTune({ fogColor: x }));
    fFog.add(s, "fogDensity", 0, 0.06, 0.0005).name("fogDensity").onChange((x) => v.applyTune({ fogDensity: x }));
    fFog.add(s, "decorFog").name("decorFog").onChange((x) => v.applyTune({ decorFog: x }));

    const fLights = g.addFolder("Lights");
    fLights.addColor(s, "ambColor").name("ambient").onChange((x) => v.applyTune({ ambColor: x }));
    fLights.add(s, "ambI", 0, 3, 0.01).name("ambIntensity").onChange((x) => v.applyTune({ ambI: x }));
    fLights.addColor(s, "sunColor").name("sun").onChange((x) => v.applyTune({ sunColor: x }));
    fLights.add(s, "sunI", 0, 4, 0.01).name("sunIntensity").onChange((x) => v.applyTune({ sunI: x }));
    fLights.addColor(s, "fillColor").name("fill").onChange((x) => v.applyTune({ fillColor: x }));
    fLights.add(s, "fillI", 0, 3, 0.01).name("fillIntensity").onChange((x) => v.applyTune({ fillI: x }));

    const fBloom = g.addFolder("Bloom");
    fBloom.add(s, "bloomStrength", 0, 2.5, 0.01).onChange((x) => v.applyTune({ fx: { bloomStrength: x } }));
    fBloom.add(s, "bloomThreshold", 0, 1.5, 0.01).onChange((x) => v.applyTune({ fx: { bloomThreshold: x } }));
    fBloom.add(s, "bloomRadius", 0, 1, 0.01).onChange((x) => v.applyTune({ fx: { bloomRadius: x } }));

    const fGrade = g.addFolder("Grade");
    fGrade.add(s, "brightness", -0.2, 0.2, 0.005).onChange((x) => v.applyTune({ fx: { brightness: x } }));
    fGrade.add(s, "contrast", 0.5, 1.5, 0.01).onChange((x) => v.applyTune({ fx: { contrast: x } }));
    fGrade.add(s, "saturation", 0, 2, 0.01).onChange((x) => v.applyTune({ fx: { saturation: x } }));
    fGrade.addColor(s, "tint").onChange((x) => v.applyTune({ fx: { tint: x } }));

    const fHorror = g.addFolder("Horror FX");
    fHorror.add(s, "grain", 0, 0.2, 0.002).onChange((x) => v.applyTune({ fx: { grain: x } }));
    fHorror.add(s, "scanline", 0, 0.15, 0.002).onChange((x) => v.applyTune({ fx: { scanline: x } }));
    fHorror.add(s, "vignette", 0, 0.6, 0.01).onChange((x) => v.applyTune({ fx: { vignette: x } }));
    fHorror.add(s, "chromaticAberration", 0, 0.008, 0.0002).onChange((x) => v.applyTune({ fx: { chromaticAberration: x } }));
    fHorror.add({ jolt: () => v.fxJolt(0.9) }, "jolt").name("Glitch Jolt");
    fHorror.add({ reset: () => v.applyTune({ fxReset: true }) }, "reset").name("Reset FX to profile");

    const fPart = g.addFolder("Particles");
    fPart.add(s, "particleMul", 0, 3, 0.05).name("particleCount").onChange((x) => v.applyTune({ particleMul: x }));
    fPart.add(s, "windSpeed", 0, 6, 0.1).onChange((x) => v.applyTune({ windSpeed: x }));
    fPart.add(s, "snowCover", 0, 1, 0.01).onChange((x) => v.applyTune({ snowCover: x }));

    // Reactive sandbox floor (issue #62): trail/residue tint strength, mood
    // wash on the streamed ground, and the ambient-cue master toggle.
    const fFloor = g.addFolder("Reactive Floor");
    fFloor.add(s, "trailGain", 0, 1, 0.01).name("trailTint").onChange((x) => v.applyTune({ trailGain: x }));
    fFloor.add(s, "resGain", 0, 2, 0.05).name("residueTint").onChange((x) => v.applyTune({ resGain: x }));
    fFloor.add(s, "moodFloor", 0, 1, 0.01).name("moodWash").onChange((x) => v.applyTune({ moodFloor: x }));
    fFloor.add(s, "cues").name("ambientCues").onChange((x) => v.applyTune({ cues: x }));

    // ---- Bookmarks + anchor inspector (worm#148) ----
    // Same panel, same lazy lil-gui load — no second settings surface.
    const bmState = { name: "shot-1" };
    const fBookmarks = g.addFolder("Bookmarks");
    const fAnchors = g.addFolder("Anchors");

    function captureFromGui() {
      const res = captureBookmarkNamed(bmState.name || "shot", null);
      toastMsg(res.ok === true ? `Captured "${res.bookmark.name}"` : "Capture failed");
    }
    function applyFromGui(ref) {
      const res = applyBookmark(ref);
      if (res.ok === false) {
        toastMsg(`Rejected: ${res.error.code} — ${res.error.message}`);
        return;
      }
      toastMsg(res.missingSubject
        ? `Applied "${res.bookmark.name}" — subject missing in this world`
        : `Applied "${res.bookmark.name}"`);
    }
    async function importFromClipboard() {
      try {
        const text = typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.readText
          ? await navigator.clipboard.readText()
          : null;
        if (!text) {
          toastMsg("Clipboard empty — copy a bookmark JSON first");
          return;
        }
        const parsed = parseBookmark(text);
        if (parsed.ok === false) {
          toastMsg(`Bookmark rejected: ${parsed.error.code} — ${parsed.error.message}`);
          return;
        }
        store.save(parsed.bookmark);
        renderBookmarks();
        toastMsg(`Imported "${parsed.bookmark.name}"`);
      } catch (e) {
        toastMsg("Import failed (clipboard blocked?)");
      }
    }
    /** Aim the frozen camera at an inspected anchor (orbit frame + target). */
    function aimAtAnchor(a) {
      const v = getVoxel3D();
      if (!v || !v.bookmarkApplyPose) return;
      v.bookmarkFreeze();
      v.bookmarkApplyPose({
        az: a.frame.az, el: a.frame.el, dist: a.frame.dist,
        target: { x: a.x, y: a.y, z: a.z },
      });
      toastMsg(`Aimed at ${a.id}`);
    }
    /** Capture the composition around an anchor, tagged with its subject. */
    function captureAroundAnchor(a) {
      const v = getVoxel3D();
      if (!v || !v.bookmarkCapture) return;
      v.bookmarkFreeze();
      v.bookmarkApplyPose({
        az: a.frame.az, el: a.frame.el, dist: a.frame.dist,
        target: { x: a.x, y: a.y, z: a.z },
      });
      const res = captureBookmarkNamed(`around ${a.id}`, { kind: "signature", id: a.id, x: a.x, y: a.y, z: a.z });
      toastMsg(res.ok === true ? `Captured "${res.bookmark.name}"` : "Capture failed");
    }

    // Dynamic rows are destroyed + rebuilt on every list change (lil-gui has
    // no list binding; the folders themselves stay put).
    /** @type {Array<Array<{destroy: () => void}>>} */
    let bmRows = [];
    /** @type {Array<Array<{destroy: () => void}>>} */
    let anchorRows = [];
    /** @type {{destroy: () => void} | null} */
    let anchorRefresh = null;
    function renderBookmarks() {
      for (const row of bmRows) for (const c of row) c.destroy();
      bmRows = [];
      for (const b of store.list()) {
        const label = { label: `${b.theme} ${b.weather}` };
        const cLabel = fBookmarks.add(label, "label").name(b.name).disable();
        const cApply = fBookmarks.add({ apply: () => applyFromGui(b.name) }, "apply").name("Apply");
        const cCopy = fBookmarks.add({ copy: () => copyBookmarkJson(b) }, "copy").name("JSON");
        const cDel = fBookmarks.add({ del: () => { store.remove(b.id); renderBookmarks(); } }, "del").name("Del");
        bmRows.push([cLabel, cApply, cCopy, cDel]);
      }
    }
    function renderAnchors() {
      for (const row of anchorRows) for (const c of row) c.destroy();
      anchorRows = [];
      if (anchorRefresh) anchorRefresh.destroy(); // no accumulation across re-renders
      const v = getVoxel3D();
      const list = v && v.anchors ? v.anchors() : [];
      anchorRefresh = fAnchors.add({ refresh: renderAnchors }, "refresh").name(list.length ? "(refresh)" : "(refresh — rescan)");
      if (list.length === 0) {
        // Honest empty state: this world has no signature anchors yet.
        const none = { label: "no anchors in this world" };
        anchorRows.push([fAnchors.add(none, "label").disable()]);
        return;
      }
      for (const a of list) {
        const label = { label: a.theme };
        const cLabel = fAnchors.add(label, "label").name(`${a.kind}: ${a.id}`).disable();
        const cAim = fAnchors.add({ aim: () => aimAtAnchor(a) }, "aim").name("aim");
        const cShot = fAnchors.add({ shot: () => captureAroundAnchor(a) }, "shot").name("shot");
        anchorRows.push([cLabel, cAim, cShot]);
      }
    }

    fBookmarks.add(bmState, "name").name("new name");
    fBookmarks.add({ go: captureFromGui }, "go").name("Capture view");
    fBookmarks.add({ import: importFromClipboard }, "import").name("Import JSON");
    fBookmarks.add({
      cancel: () => {
        const r = cancelBookmarkEdit();
        toastMsg(r.restored ? "Edit cancelled — view restored" : "No frozen edit to cancel");
      },
    }, "cancel").name("Cancel edit");
    fBookmarks.add({
      keep: () => {
        const v = getVoxel3D();
        const ended = v && v.bookmarkThaw ? v.bookmarkThaw(false) : null;
        toastMsg(ended ? "Frozen — camera kept, Free Cam stays on" : "No frozen edit");
      },
    }, "keep").name("Keep frozen");
    renderBookmarks();
    renderAnchors();
    refreshBookmarkFolders = () => { renderBookmarks(); renderAnchors(); };

    // Audio mixer (accessibility + dev tuning): master + per-source trims.
    const audio = o.audio;
    if (audio && audio.getSourceVolumes && audio.setSourceVolume) {
      const mix = audio.getSourceVolumes();
      const a = { master: mix.master };
      const fAudio = g.addFolder("Audio");
      fAudio.add(a, "master", 0, 1, 0.01).name("master").onChange((x) => audio.setMasterVolume(x));
      for (const k of ["eat", "death", "theme", "weather", "district", "reset", "ui"]) {
        if (typeof mix[k] !== "number") continue;
        a[k] = mix[k];
        fAudio.add(a, k, 0, 1, 0.01).onChange((x) => audio.setSourceVolume(k, x));
      }
      fAudio.add({ copy: copyAudioMix }, "copy").name("Copy Audio Mix JSON");
    }

    g.add({ copy: copyPreset }, "copy").name("Copy Preset JSON");

    gui = g;
    return g;
  }

  async function toggle() {
    if (open) {
      if (gui) gui.show(false);
      open = false;
      return open;
    }
    try {
      await ensureGui();
      gui.show(true);
      open = true;
    } catch (err) {
      console.warn("[worm tuner] lil-gui unavailable:", err);
      if (toast) toast("Tuner unavailable (lil-gui CDN)");
      open = false;
    }
    return open;
  }

  // Shift+G toggle (ignored while typing in a field).
  function onKey(e) {
    if ((e.key === "g" || e.key === "G") && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const el = typeof document !== "undefined" ? document.activeElement : null;
      const tag = el ? el.tagName : "";
      const editable = el instanceof HTMLElement && el.isContentEditable;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || editable) return;
      e.preventDefault();
      toggle();
    }
  }
  if (typeof document !== "undefined") document.addEventListener("keydown", onKey);

  // Headless/verification probes (same pattern as __voxelDebug).
  if (typeof window !== "undefined") {
    window.__tunerState = () => {
      const v = getVoxel3D();
      return v && v.getTune ? v.getTune() : null;
    };
    window.__tunerToggle = () => toggle();
    window.__tunerPreset = () => copyPreset();
    // worm#148 bookmark probes: the headless evidence lane drives the same
    // seams the GUI does (capture/apply/cancel/export + anchor inspector).
    window.__tunerBookmarks = () => {
      const v = getVoxel3D();
      return {
        available: store.available,
        session: v && v.bookmarkSession ? v.bookmarkSession : null,
        bookmarks: store.list(),
        anchors: v && v.anchors ? v.anchors() : [],
      };
    };
    window.__tunerBookmarkCapture = (name, subject) => captureBookmarkNamed(name, subject);
    window.__tunerBookmarkApply = (ref) => applyBookmark(ref);
    window.__tunerBookmarkCancel = () => cancelBookmarkEdit();
    window.__tunerBookmarkExport = (ref) => {
      const resolved = resolveBookmark(ref);
      return resolved.ok === true ? serializeBookmark(resolved.bookmark) : null;
    };
    window.__tunerAnchors = () => {
      const v = getVoxel3D();
      return v && v.anchors ? v.anchors() : [];
    };
  }

  // ?tune=1 → open as soon as the module loads (fire-and-forget; a CDN
  // failure only warns — boot is never blocked).
  if (autoOpen) toggle().catch(() => { /* warned inside toggle */ });

  return { toggle, copyPreset, isOpen: () => open };
}