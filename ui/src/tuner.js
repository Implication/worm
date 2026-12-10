// Live dev tuner (worm#60): lil-gui gated behind ?tune=1 or Shift+G.
// Dev-only surface — zero production footprint unless the flag/keypress
// pulls the CDN module. lil-gui is loaded exactly like three.js (pinned
// CDN with a jsdelivr→unpkg fallback chain; no npm dependency, no import
// map). Visual sliders write through the renderer's applyTune/getTune
// surface (src/renderer.js), which layers the override on top of the
// registry/theme baseline — so tuning survives weather/theme/mood changes
// and "Copy Preset JSON" emits the live values for feeding back into
// data.js / postfx.js profiles. The Audio folder is the exception: it drives
// the sfx per-source volume mixer (passed in as opts.audio) instead.
import { showToast } from './toast.js';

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
  // trims so dialed-in numbers can be handed back verbatim. The mixer lives on
  // sfx (passed in as opts.audio) — deliberately NOT imported here, so this
  // module stays free of the audio/game import graph for the node tests.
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

    // Audio mixer (accessibility + dev tuning): master + per-source trims.
    // These write straight to the sfx mixer (opts.audio), NOT the renderer's
    // applyTune — sound level is independent of the visual tune surface. The
    // folder is skipped when no mixer was passed in (e.g. bare initTuner).
    const audio = o.audio;
    if (audio && audio.getSourceVolumes && audio.setSourceVolume) {
      const mix = audio.getSourceVolumes();
      const a = { master: mix.master };
      const fAudio = g.addFolder("Audio");
      fAudio.add(a, "master", 0, 1, 0.01).name("master").onChange((x) => audio.setMasterVolume(x));
      for (const k of ["eat", "death", "theme", "weather", "phase", "transit", "district", "reset", "ui"]) {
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
  }

  // ?tune=1 → open as soon as the module loads (fire-and-forget; a CDN
  // failure only warns — boot is never blocked).
  if (autoOpen) toggle().catch(() => { /* warned inside toggle */ });

  return { toggle, copyPreset, isOpen: () => open };
}