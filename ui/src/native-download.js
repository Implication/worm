// OS-native desktop download (worm#347): platform detection + latest-release
// asset URLs for the worm-desktop binaries. Pure module — the DOM wiring
// lives in main.js; detection is unit-tested in test/native-download.test.mjs.
// Asset names must stay in sync with .github/workflows/release-desktop.yaml
// (the test file enforces that contract).

/** Latest-release download base — GitHub serves the newest matching asset. */
export const RELEASES_BASE = "https://github.com/Implication/worm/releases/latest/download";
/** Fallback when the visitor's OS cannot be detected: the releases page. */
export const RELEASES_PAGE = "https://github.com/Implication/worm/releases/latest";

/**
 * @typedef {"linux"|"macos"|"windows"} NativePlatform
 * @typedef {"arm64"|"x86_64"} NativeArch
 */

/** Asset key -> release asset name (mirror of release-desktop.yaml). */
export const NATIVE_ASSETS = Object.freeze({
  "linux-x86_64": "worm-desktop-linux-x86_64",
  "macos-arm64": "worm-desktop-macos-arm64",
  "macos-x86_64": "worm-desktop-macos-x86_64",
  "windows-x86_64": "worm-desktop-windows-x86_64.exe",
});

/** Human labels for the OS picker + download toast. */
export const NATIVE_LABELS = Object.freeze({
  "linux-x86_64": "Linux",
  "macos-arm64": "macOS (Apple Silicon)",
  "macos-x86_64": "macOS (Intel)",
  "windows-x86_64": "Windows",
});

/**
 * Detect the visitor's desktop platform. Prefers the UA-CH platform hint,
 * then legacy navigator.platform, then the user agent. Android UAs carry
 * "Linux" too — they are not a desktop target and detect as null.
 * @param {{platform?: string|null, userAgent?: string, userAgentData?: {platform?: string}|null}|undefined} nav
 * @returns {NativePlatform|null} null when detection fails
 */
export function detectPlatform(nav) {
  const hinted = nav?.userAgentData?.platform ?? nav?.platform ?? "";
  const ua = nav?.userAgent ?? "";
  const hay = `${hinted} ${ua}`;
  // Legacy navigator.platform values: Win32/Win64, MacIntel/MacPPC/Mac68K.
  if (/Windows|Win32|Win64/i.test(hay)) return "windows";
  if (/Mac/i.test(hay)) return "macos";
  if (/Android/i.test(hay)) return null;
  if (/Linux|X11/i.test(hay)) return "linux";
  return null;
}

/**
 * macOS Apple Silicon vs Intel. Chromium exposes an `architecture` hint via
 * getHighEntropyValues(); without it (or with an unknown value) the result
 * is null and the caller keeps the Apple Silicon default — the visitor can
 * still switch in the picker.
 * @param {string[]|null|undefined} architectureHints e.g. ["arm"] / ["x86"]
 * @returns {NativeArch|null}
 */
export function detectMacArch(architectureHints) {
  const a = (architectureHints ?? [])[0];
  if (a === "x86") return "x86_64";
  if (a === "arm") return "arm64";
  return null;
}

/**
 * Asset key for a platform (+ macOS arch; a null macOS arch defaults to
 * Apple Silicon). Unknown platform -> null.
 * @param {NativePlatform|null} platform
 * @param {NativeArch|null} macArch
 * @returns {string|null}
 */
export function assetKeyFor(platform, macArch) {
  if (platform === "linux") return "linux-x86_64";
  if (platform === "windows") return "windows-x86_64";
  if (platform === "macos") return macArch === "x86_64" ? "macos-x86_64" : "macos-arm64";
  return null;
}

/**
 * Download URL for an asset key; unknown keys fall back to the releases page
 * so the button always leads somewhere useful.
 * @param {string|null} key
 * @returns {string}
 */
export function downloadUrlForKey(key) {
  const asset = key ? NATIVE_ASSETS[key] : null;
  return asset ? `${RELEASES_BASE}/${asset}` : RELEASES_PAGE;
}