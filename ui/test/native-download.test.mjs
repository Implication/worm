// OS-native download detection contracts (worm#347).
// Pure-module tests: no DOM, no network — the URLs are string contracts
// against the release-desktop.yaml asset names.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  detectPlatform, detectMacArch, assetKeyFor, downloadUrlForKey,
  NATIVE_ASSETS, NATIVE_LABELS, RELEASES_BASE, RELEASES_PAGE,
} from "../src/native-download.js";

test("detects the three desktop platforms from UA-CH platform hints", () => {
  assert.equal(detectPlatform({ userAgentData: { platform: "Windows" }, userAgent: "" }), "windows");
  assert.equal(detectPlatform({ userAgentData: { platform: "macOS" }, userAgent: "" }), "macos");
  assert.equal(detectPlatform({ userAgentData: { platform: "Linux" }, userAgent: "" }), "linux");
});

test("falls back to legacy navigator.platform values", () => {
  assert.equal(detectPlatform({ platform: "Win32", userAgent: "" }), "windows");
  assert.equal(detectPlatform({ platform: "MacIntel", userAgent: "" }), "macos");
  assert.equal(detectPlatform({ platform: "Linux x86_64", userAgent: "" }), "linux");
});

test("falls back to the user agent when platform hints are empty", () => {
  assert.equal(
    detectPlatform({ platform: "", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }),
    "windows",
  );
  assert.equal(
    detectPlatform({ platform: "", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" }),
    "macos",
  );
  assert.equal(
    detectPlatform({ platform: "", userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101" }),
    "linux",
  );
});

test("Android UAs are not desktop Linux", () => {
  assert.equal(
    detectPlatform({ platform: "", userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36" }),
    null,
  );
  assert.equal(detectPlatform({ userAgentData: { platform: "Android" }, userAgent: "" }), null);
});

test("unknown or missing platform info detects as null", () => {
  assert.equal(detectPlatform({ platform: "", userAgent: "" }), null);
  assert.equal(detectPlatform(undefined), null);
  assert.equal(detectPlatform({}), null);
});

test("macOS arch hints map to asset arches; unknown hints stay null", () => {
  assert.equal(detectMacArch(["arm"]), "arm64");
  assert.equal(detectMacArch(["x86"]), "x86_64");
  assert.equal(detectMacArch(null), null);
  assert.equal(detectMacArch([]), null);
  assert.equal(detectMacArch(["unknown"]), null);
  assert.equal(detectMacArch(undefined), null);
});

test("asset keys: macOS defaults to Apple Silicon, unknown platform is null", () => {
  assert.equal(assetKeyFor("linux", null), "linux-x86_64");
  assert.equal(assetKeyFor("windows", null), "windows-x86_64");
  assert.equal(assetKeyFor("macos", null), "macos-arm64");
  assert.equal(assetKeyFor("macos", "arm64"), "macos-arm64");
  assert.equal(assetKeyFor("macos", "x86_64"), "macos-x86_64");
  assert.equal(assetKeyFor(null, null), null);
});

test("download URLs point at the latest release assets; bad keys fall back", () => {
  for (const [key, asset] of Object.entries(NATIVE_ASSETS)) {
    assert.equal(downloadUrlForKey(key), `${RELEASES_BASE}/${asset}`);
  }
  assert.equal(downloadUrlForKey("plan9-sparc"), RELEASES_PAGE);
  assert.equal(downloadUrlForKey(null), RELEASES_PAGE);
});

test("every asset key has a picker label", () => {
  for (const key of Object.keys(NATIVE_ASSETS)) {
    assert.ok(NATIVE_LABELS[key], `missing label for ${key}`);
  }
});

test("release workflow ships exactly the assets the UI links to", () => {
  const wf = readFileSync(
    new URL("../../.github/workflows/release-desktop.yaml", import.meta.url),
    "utf8",
  );
  for (const asset of Object.values(NATIVE_ASSETS)) {
    assert.ok(wf.includes(asset), `release-desktop.yaml missing asset ${asset}`);
  }
});