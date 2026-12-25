// Postcard capture (worm#149): on-demand export of the rendered frame as a
// local PNG — download and explicit clipboard copy only, no uploads.
//
// No preserveDrawingBuffer and no simulation change: the 3D path renders ONE
// frame in the SAME task as toDataURL (a WebGL drawing buffer is only valid
// until the next composite), and the 2D fallback keeps its backing store
// between frames. The HUD is DOM chrome, so a canvas capture never contains
// it. Tainted canvases and unavailable clipboards are reported, never silent.

/** Stable capture/copy error codes (headless assertions key off these). @type {Record<string, string>} */
export const POSTCARD_ERRORS = Object.freeze({
  NO_CANVAS: "no-canvas",
  TAINTED: "tainted",
  UNAVAILABLE: "unavailable",
  CLIPBOARD: "clipboard-unavailable",
});

const PNG_PREFIX = "data:image/png;base64,";

/**
 * @param {HTMLElement} el
 * @returns {boolean}
 */
function isShown(el) {
  const style = /** @type {{display?: string}} */ (el && el.style) || {};
  return style.display !== "none";
}

/**
 * Pick the canvas a postcard should capture: the 3D scene canvas when it is
 * the visible one, else the 2D fallback canvas. NEVER the first <canvas> in
 * the DOM — the hidden #game-canvas would silently capture a blank frame.
 * @param {Document | null} [doc]
 * @returns {HTMLElement | null}
 */
export function pickCaptureCanvas(doc) {
  const d = doc || (typeof document !== "undefined" ? document : null);
  if (!d || typeof d.getElementById !== "function") return null;
  const voxel = d.getElementById("voxel-canvas");
  if (voxel && isShown(voxel)) return voxel;
  const game = d.getElementById("game-canvas");
  if (game && isShown(game)) return game;
  return voxel || game || null; // neither visible: prefer whichever exists
}

/**
 * Capture the rendered canvas as a PNG data URL. `onRender` (if given) runs
 * synchronously right before the read — the 3D path must advance the frame
 * in the same task. Approximate byte size is derived from the base64 payload
 * (good enough for non-blank thresholds; exact sizes live in the PNG itself).
 * @param {{canvas?: HTMLElement | null, doc?: Document | null, onRender?: () => void}} [opts]
 * @returns {{ok: true, dataUrl: string, width: number, height: number, bytes: number, canvasId: string} | {ok: false, error: string, message?: string}}
 */
export function capturePostcardPng(opts = {}) {
  const canvas = opts.canvas || pickCaptureCanvas(opts.doc);
  if (!canvas) {
    return { ok: false, error: POSTCARD_ERRORS.NO_CANVAS, message: "no visible renderer canvas" };
  }
  const c = /** @type {HTMLCanvasElement} */ (canvas);
  if (typeof c.toDataURL !== "function") {
    return { ok: false, error: POSTCARD_ERRORS.NO_CANVAS, message: "canvas cannot encode" };
  }
  const width = c.width | 0;
  const height = c.height | 0;
  if (width <= 0 || height <= 0) {
    return { ok: false, error: POSTCARD_ERRORS.UNAVAILABLE, message: "canvas has no backing store yet" };
  }
  try {
    if (typeof opts.onRender === "function") opts.onRender();
    const dataUrl = c.toDataURL("image/png");
    if (typeof dataUrl !== "string" || dataUrl.indexOf(PNG_PREFIX) !== 0) {
      return { ok: false, error: POSTCARD_ERRORS.UNAVAILABLE, message: "canvas did not encode a PNG" };
    }
    const b64 = dataUrl.slice(PNG_PREFIX.length);
    const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    return {
      ok: true,
      dataUrl,
      width,
      height,
      bytes: Math.max(0, Math.floor(b64.length * 3 / 4) - pad),
      canvasId: typeof c.id === "string" ? c.id : "",
    };
  } catch (err) {
    // SecurityError = tainted canvas (cross-origin content) — visible, never silent.
    const message = err && typeof err.message === "string" ? err.message : "canvas read blocked";
    return { ok: false, error: POSTCARD_ERRORS.TAINTED, message };
  }
}

/**
 * Local download: an anchor click with the `download` attribute. No network,
 * no storage — the file lands in the browser's normal download flow.
 * @param {string} dataUrl
 * @param {string} filename
 * @param {{doc?: Document | null}} [opts]
 * @returns {{ok: true, filename: string} | {ok: false, error: string, message?: string}}
 */
export function downloadDataUrl(dataUrl, filename, opts = {}) {
  const doc = opts.doc || (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.createElement !== "function") {
    return { ok: false, error: POSTCARD_ERRORS.UNAVAILABLE, message: "no document to host the download" };
  }
  try {
    const a = /** @type {HTMLAnchorElement} */ (doc.createElement("a"));
    a.href = dataUrl;
    a.download = filename || "worm-postcard.png";
    a.style.display = "none";
    const host = doc.body || doc.documentElement;
    host.appendChild(a);
    a.click();
    if (typeof a.remove === "function") a.remove();
    else host.removeChild(a);
    return { ok: true, filename: a.download };
  } catch (err) {
    const message = err && typeof err.message === "string" ? err.message : "download blocked";
    return { ok: false, error: POSTCARD_ERRORS.UNAVAILABLE, message };
  }
}

/**
 * Explicit text copy (the scene link). Unavailable clipboards resolve with
 * the CLIPBOARD code so the caller can show a visible failure — no silent
 * fallback, no deprecated execCommand path.
 * @param {string} text
 * @param {{navigator?: {clipboard?: {writeText?: (t: string) => Promise<void>}}}} [opts]
 * @returns {Promise<{ok: true} | {ok: false, error: string, message?: string}>}
 */
export function copyTextToClipboard(text, opts = {}) {
  const nav = opts.navigator || (typeof navigator !== "undefined" ? navigator : null);
  const write = nav && nav.clipboard && typeof nav.clipboard.writeText === "function"
    ? nav.clipboard.writeText.bind(nav.clipboard) : null;
  if (!write) {
    return Promise.resolve({
      ok: false,
      error: POSTCARD_ERRORS.CLIPBOARD,
      message: "clipboard unavailable in this context",
    });
  }
  return write(String(text)).then(
    () => ({ ok: true }),
    (err) => ({
      ok: false,
      error: POSTCARD_ERRORS.CLIPBOARD,
      message: err && typeof err.message === "string" ? err.message : "clipboard write rejected",
    }),
  );
}

/**
 * Explicit image copy (the postcard). Needs both navigator.clipboard.write
 * and ClipboardItem; anything missing resolves with the CLIPBOARD code.
 * @param {string} dataUrl
 * @param {{navigator?: {clipboard?: {write?: (items: unknown[]) => Promise<void>}}, ClipboardItem?: unknown, fetch?: typeof fetch}} [opts]
 * @returns {Promise<{ok: true} | {ok: false, error: string, message?: string}>}
 */
export function copyImageToClipboard(dataUrl, opts = {}) {
  const nav = opts.navigator || (typeof navigator !== "undefined" ? navigator : null);
  const ItemCtor = opts.ClipboardItem
    || (typeof ClipboardItem !== "undefined" ? ClipboardItem : null);
  const write = nav && nav.clipboard && typeof nav.clipboard.write === "function"
    ? nav.clipboard.write.bind(nav.clipboard) : null;
  if (!write || !ItemCtor) {
    return Promise.resolve({
      ok: false,
      error: POSTCARD_ERRORS.CLIPBOARD,
      message: "image clipboard unavailable in this context",
    });
  }
  const doFetch = opts.fetch || (typeof fetch === "function" ? fetch : null);
  if (!doFetch) {
    return Promise.resolve({
      ok: false, error: POSTCARD_ERRORS.CLIPBOARD, message: "fetch unavailable for image copy",
    });
  }
  const Item = /** @type {any} */ (ItemCtor);
  return doFetch(dataUrl)
    .then((resp) => resp.blob())
    .then((blob) => write([new Item({ "image/png": blob })]))
    .then(
      () => ({ ok: true }),
      (err) => ({
        ok: false,
        error: POSTCARD_ERRORS.CLIPBOARD,
        message: err && typeof err.message === "string" ? err.message : "image clipboard write rejected",
      }),
    );
}

/**
 * Deterministic postcard filename: seed + theme identify the composition.
 * @param {{seed?: unknown, theme?: unknown}} state
 * @returns {string}
 */
export function postcardFilename(state) {
  const s = state || {};
  const seed = typeof s.seed === "number" && Number.isFinite(s.seed) ? Math.trunc(s.seed) : "world";
  const theme = typeof s.theme === "string" && /^[A-Z0-9_]{1,32}$/.test(s.theme) ? s.theme : "scene";
  return `worm-postcard-${seed}-${theme}.png`;
}