// Postcard capture (worm#149): the pure contract, tested failure-first.
//
// Coverage:
//   • canvas pick: the visible 3D canvas wins; the hidden 2D canvas is never
//     captured by accident; missing canvases report no-canvas.
//   • capture: dimensions + approximate bytes on success; tainted canvases
//     and zero-size backing stores are stable, visible errors.
//   • clipboard: unavailable clipboard (missing API or rejected write) is a
//     stable error the UI can surface — never a silent drop.
//   • filename hygiene: seed/theme identify the file; junk falls back.
import test from "node:test";
import assert from "node:assert/strict";
import {
  POSTCARD_ERRORS,
  capturePostcardPng,
  copyImageToClipboard,
  copyTextToClipboard,
  downloadDataUrl,
  pickCaptureCanvas,
  postcardFilename,
} from "../src/postcard.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

/** Minimal canvas stub: id, backing size, configurable toDataURL. */
function canvasStub(id, { width = 640, height = 400, display = "block", toDataURL } = {}) {
  return {
    id, width, height,
    style: { display },
    toDataURL: toDataURL || ((/** @type {string} */ mime) => {
      assert.equal(mime, "image/png");
      return PNG;
    }),
  };
}

/** Minimal document stub over a map of id → element. */
function docStub(byId) {
  return {
    getElementById: (id) => byId[id] || null,
    createElement: () => ({ style: {}, click() { this.clicked = true; }, remove() { this.removed = true; } }),
    body: { appendChild() {}, removeChild() {} },
    documentElement: { appendChild() {}, removeChild() {} },
  };
}

test("pickCaptureCanvas: the visible 3D canvas wins over the hidden 2D one", () => {
  const voxel = canvasStub("voxel-canvas");
  const game = canvasStub("game-canvas", { display: "none" });
  assert.equal(pickCaptureCanvas(docStub({ "voxel-canvas": voxel, "game-canvas": game })), voxel);
});

test("pickCaptureCanvas: 2D fallback mode captures the game canvas", () => {
  const voxel = canvasStub("voxel-canvas", { display: "none" });
  const game = canvasStub("game-canvas");
  assert.equal(pickCaptureCanvas(docStub({ "voxel-canvas": voxel, "game-canvas": game })), game);
});

test("pickCaptureCanvas: no canvases → null (never a fabricated element)", () => {
  assert.equal(pickCaptureCanvas(docStub({})), null);
  assert.equal(pickCaptureCanvas(null), null);
});

test("capture: success reports dimensions, bytes and the canvas id", () => {
  const canvas = canvasStub("voxel-canvas", { width: 1280, height: 800 });
  const r = capturePostcardPng({ canvas });
  assert.equal(r.ok, true);
  /** @type {any} */ (r);
  assert.equal(r.width, 1280);
  assert.equal(r.height, 800);
  assert.equal(r.canvasId, "voxel-canvas");
  assert.ok(r.bytes > 0);
  assert.equal(r.dataUrl, PNG);
});

test("capture: onRender runs in the SAME task before the read (WebGL buffer rule)", () => {
  const order = [];
  const canvas = canvasStub("voxel-canvas", {
    toDataURL: () => { order.push("read"); return PNG; },
  });
  capturePostcardPng({ canvas, onRender: () => order.push("render") });
  assert.deepEqual(order, ["render", "read"]);
});

test("capture: a tainted canvas is a visible error, never a silent blank", () => {
  const tainted = Object.assign(new Error("blocked"), { name: "SecurityError" });
  const canvas = canvasStub("voxel-canvas", {
    toDataURL: () => { throw tainted; },
  });
  const r = capturePostcardPng({ canvas });
  assert.equal(r.ok, false);
  /** @type {any} */ (r);
  assert.equal(r.error, POSTCARD_ERRORS.TAINTED);
  assert.ok(r.message.includes("blocked"));
});

test("capture: zero-size backing store and missing canvas are stable errors", () => {
  const blank = capturePostcardPng({ canvas: canvasStub("voxel-canvas", { width: 0, height: 0 }) });
  assert.equal(blank.ok, false);
  /** @type {any} */ (blank);
  assert.equal(blank.error, POSTCARD_ERRORS.UNAVAILABLE);

  const none = capturePostcardPng({ canvas: null, doc: docStub({}) });
  assert.equal(none.ok, false);
  /** @type {any} */ (none);
  assert.equal(none.error, POSTCARD_ERRORS.NO_CANVAS);
});

test("clipboard: missing APIs resolve with the clipboard-unavailable code", async () => {
  const noNav = await copyTextToClipboard("x", { navigator: {} });
  assert.equal(noNav.ok, false);
  /** @type {any} */ (noNav);
  assert.equal(noNav.error, POSTCARD_ERRORS.CLIPBOARD);

  const noWrite = await copyTextToClipboard("x", { navigator: { clipboard: {} } });
  assert.equal(/** @type {any} */ (noWrite).error, POSTCARD_ERRORS.CLIPBOARD);

  const noItem = await copyImageToClipboard(PNG, {
    navigator: { clipboard: { write: async () => {} } }, // write exists, ClipboardItem does not
  });
  assert.equal(/** @type {any} */ (noItem).error, POSTCARD_ERRORS.CLIPBOARD);
});

test("clipboard: a rejected write is reported, never thrown", async () => {
  const nav = { clipboard: { writeText: async () => { throw new Error("denied"); } } };
  const r = await copyTextToClipboard("x", { navigator: nav });
  assert.equal(r.ok, false);
  /** @type {any} */ (r);
  assert.equal(r.error, POSTCARD_ERRORS.CLIPBOARD);
  assert.ok(r.message.includes("denied"));
});

test("clipboard: happy paths resolve ok", async () => {
  let wrote = null;
  const nav = { clipboard: { writeText: async (t) => { wrote = t; } } };
  const r = await copyTextToClipboard("https://x/?scene=abc", { navigator: nav });
  assert.equal(r.ok, true);
  assert.equal(wrote, "https://x/?scene=abc");

  class FakeItem { constructor(map) { this.map = map; } }
  const fakeFetch = async () => ({ blob: async () => ({ type: "image/png" }) });
  let items = null;
  const nav2 = { clipboard: { write: async (arr) => { items = arr; } } };
  const r2 = await copyImageToClipboard(PNG, {
    navigator: nav2, ClipboardItem: FakeItem, fetch: /** @type {any} */ (fakeFetch),
  });
  assert.equal(r2.ok, true);
  assert.equal(items.length, 1);
  assert.ok(items[0] instanceof FakeItem);
});

test("download: anchor flow returns the filename; missing document is an error", () => {
  const doc = docStub({});
  const r = downloadDataUrl(PNG, "worm-postcard-1-CYBER.png", { doc });
  assert.equal(r.ok, true);
  /** @type {any} */ (r);
  assert.equal(r.filename, "worm-postcard-1-CYBER.png");

  // Node has no document and an explicit null doc must report, not throw.
  const none = downloadDataUrl(PNG, "x.png", { doc: null });
  assert.equal(none.ok, false);
  /** @type {any} */ (none);
  assert.equal(none.error, POSTCARD_ERRORS.UNAVAILABLE);
});

test("postcardFilename: seed+theme identify the file; junk falls back", () => {
  assert.equal(postcardFilename({ seed: 1337, theme: "CYBER" }), "worm-postcard-1337-CYBER.png");
  assert.equal(postcardFilename({ seed: NaN, theme: "lower case!" }), "worm-postcard-world-scene.png");
  assert.equal(postcardFilename({}), "worm-postcard-world-scene.png");
});