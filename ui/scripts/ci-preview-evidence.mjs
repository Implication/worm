#!/usr/bin/env node
// worm#130 (B3) — CI preview evidence pipeline: native world-sim tests plus
// base/head visual comparison on the pinned B1 harness (PR #163).
//
// B3 of epic #127. Surfaces visual regressions and native sim breakage in the
// existing PR flow (preview-worm-image.yaml) WITHOUT touching deployment,
// image promotion, secrets or tokens. Everything here runs unprivileged on
// the runner; the only network calls are the existing git/npm/cargo fetches.
//
// WHAT IT DOES (in order):
//   1. NATIVE — `cargo test --target x86_64-unknown-linux-gnu` (the world_sim
//      parity/determinism suite + brains + world_journal). Build order matters:
//      src/lib.rs embeds ui/dist/bundle.js via include_str!, so the crate does
//      not compile without the bundle — native host tests are therefore run
//      AFTER UI bundling, never before (AGENTS.md "Build order matters").
//      A native failure is deterministic and cheap: the pipeline fails fast
//      (artifacts + summary are still curated).
//   2. HEAD VISUAL — serve the PR head's wasm on loopback with the pinned Spin
//      CLI and run the B1 contact-sheet harness (ui/scripts/visual-smoke.mjs)
//      against it. The harness's exit semantics ARE the classification:
//        exit 0 = every capture contract held (C1–C5, round trip)
//        exit 1 = contract failure(s)  -> "render-contract" (a BROKEN RENDER)
//        exit 2 = setup error          -> "prerequisite" (missing browser,
//                 unreachable Spin, stale bundle, …) — reported DISTINCTLY
//      so reviewers can tell a broken render from a missing browser
//      prerequisite (issue #130 acceptance evidence).
//   3. BASE COMPARE (advisory) — fetch the PR base commit, and only if the
//      base carries the B1 harness (ui/scripts/visual-smoke.mjs +
//      visual-png.mjs), build and serve the base client and run ITS harness
//      against it (each side uses its own harness version — the only
//      self-consistent pairing — but the same runner, browser pin, viewport,
//      seed and pinned parameters: the same pinned environment). A base
//      without the harness is handled EXPLICITLY: the comparison is skipped
//      with a recorded reason, never a silent pass and never a PR failure.
//      Base-side problems (missing harness, unresolvable commit, base build
//      or contract failures) are ADVISORY: reported prominently in the
//      summary for baseline review, but they never fail the PR — the head is
//      the gate. Noisy pixel differences stay advisory too (the live scene
//      keeps drifting; see the B1 noise-floor measurements) — only
//      deterministic harness errors and native test failures gate.
//   4. PUBLISH — curate a small artifact set (summary, head SHA, native log,
//      both manifests, both contact sheets, compare JSON) into <out>/publish/
//      for actions/upload-artifact with bounded retention, and mirror the
//      summary into $GITHUB_STEP_SUMMARY when set.
//
// EXIT CODES (mirror the B1 harness semantics):
//   0 = clean (or advisory-only skips/notes)
//   1 = hard failure: native test failure OR head render-contract failure
//   2 = prerequisite failure: missing bundle/spin/browser, unreachable Spin,
//       stale bundle — environment, not product
//
// Reproduction (from a fresh main checkout, repo root):
//   npm --prefix ui ci
//   npm --prefix ui run check                              # bundle first!
//   cargo build --target wasm32-wasip2 --release           # embeds the bundle
//   WORM_SPIN_BIN=spin node ui/scripts/ci-preview-evidence.mjs \
//     --base-sha <pr-base-sha> --pr-num <N>
//
// Failure-proof knobs (pass through to the harness, prove the classification):
//   WORM_SMOKE_BLANK=1            head harness trips the blank-canvas/draw
//                                 contracts -> exit 1 "render-contract"
//   WORM_UI_BROWSER=/nonexistent  harness cannot resolve a browser -> exit 2
//                                 "prerequisite" (missing browser prerequisite)

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync, copyFileSync, openSync, closeSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");
const REPO_ROOT = resolve(UI_DIR, "..");

const HEAD_PORT_DEFAULT = 3000;
const BASE_PORT_DEFAULT = 3111;
const HEALTH_TIMEOUT_MS = 90_000; // CDN-loaded Three.js gets a generous boot budget (B1)
const SPIN_READY_TIMEOUT_MS = 60_000;

// ---- CLI -------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {
    out: join(UI_DIR, "preview-evidence"),
    baseSha: process.env.WORM_EVIDENCE_BASE_SHA || null,
    headSha: null,
    prNum: process.env.WORM_EVIDENCE_PR_NUM || null,
    headPort: Number(process.env.WORM_EVIDENCE_HEAD_PORT || HEAD_PORT_DEFAULT),
    basePort: Number(process.env.WORM_EVIDENCE_BASE_PORT || BASE_PORT_DEFAULT),
    spin: process.env.WORM_SPIN_BIN || "spin",
    skipNative: false,
    skipVisual: false,
    forceVisual: process.env.WORM_EVIDENCE_FORCE_VISUAL === "1",
    withBase: process.env.WORM_EVIDENCE_WITH_BASE === "1",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") opts.out = argv[++i];
    else if (a === "--base-sha") opts.baseSha = argv[++i];
    else if (a === "--head-sha") opts.headSha = argv[++i];
    else if (a === "--pr-num") opts.prNum = argv[++i];
    else if (a === "--head-port") opts.headPort = Number(argv[++i]);
    else if (a === "--base-port") opts.basePort = Number(argv[++i]);
    else if (a === "--spin") opts.spin = argv[++i];
    else if (a === "--skip-native") opts.skipNative = true;
    else if (a === "--skip-visual") opts.skipVisual = true;
    else if (a === "--force-visual") opts.forceVisual = true;
    else if (a === "--with-base") opts.withBase = true;
    else if (a === "--help" || a === "-h") { printUsage(); process.exit(0); }
    else throw new UsageError(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(opts.headPort) || !Number.isInteger(opts.basePort)) {
    throw new UsageError("--head-port/--base-port must be integers");
  }
  const outAbs = resolve(opts.out);
  if (
    outAbs === "/" || outAbs === tmpdir() || outAbs === REPO_ROOT || outAbs === UI_DIR ||
    REPO_ROOT.startsWith(outAbs + "/") || UI_DIR.startsWith(outAbs + "/")
  ) {
    throw new UsageError(`refusing to use ${opts.out} as the evidence dir (would wipe a parent of the repo)`);
  }
  opts.out = outAbs;
  return opts;
}

class UsageError extends Error {}
class PrerequisiteError extends Error {} // -> exit 2 (environment, not product)

function printUsage() {
  console.log(`usage: node scripts/ci-preview-evidence.mjs [options]
  --out <dir>          evidence directory (default ui/preview-evidence)
  --base-sha <sha>     PR base commit for the advisory comparison
  --head-sha <sha>     head commit to record (default: git rev-parse HEAD)
  --pr-num <n>         PR number to record in the summary
  --head-port <n>      loopback port for the head Spin serve (default ${HEAD_PORT_DEFAULT})
  --base-port <n>      loopback port for the base Spin serve (default ${BASE_PORT_DEFAULT})
  --spin <path>        Spin CLI binary (default $WORM_SPIN_BIN or "spin" on PATH)
  --skip-native        skip the native host-test phase
  --skip-visual        skip the visual phases (native only)
  --force-visual       run visual phases even if no UI/visual files changed
  --with-base          also rebuild + render the base commit for advisory diff (opt-in)
  Exit: 0 clean/advisory-only, 1 hard failure (native/contract), 2 prerequisite.`);
}

// ---- Small helpers ----------------------------------------------------------
let LOG_FD = null; // set once the evidence dir exists; every command tees here

function logWrite(text) {
  if (LOG_FD !== null) {
    try { writeSync(LOG_FD, text); } catch { /* best-effort logging */ }
  }
}

function run(cmd, args, { cwd, logLabel, allowFailure = true } = {}) {
  const label = logLabel || `${cmd} ${args.join(" ")}`;
  process.stdout.write(`  ▸ ${label}\n`);
  const res = spawnSync(cmd, args, {
    cwd: cwd || REPO_ROOT,
    encoding: "utf8",
    timeout: 30 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = (res.stdout || "") + (res.stderr || "");
  logWrite(`\n===== ${label} (cwd ${cwd || REPO_ROOT}) =====\n${out}\n`);
  if (res.error && res.error.code !== "ETIMEDOUT") {
    // Binary missing / spawn failure — an environment problem, not a product one.
    throw new PrerequisiteError(`${label}: ${res.error.message}`);
  }
  if (res.status !== 0 && !allowFailure) {
    throw new PrerequisiteError(`${label} exited ${res.status}: ${out.slice(-400)}`);
  }
  return { status: res.status ?? 1, out };
}

function git(args, opts = {}) {
  return run("git", args, { ...opts, allowFailure: true });
}

function tail(s, n = 12) {
  const lines = String(s).split("\n").filter(Boolean);
  return lines.slice(-n).join("\n");
}

function nowIso() {
  return new Date().toISOString();
}

// ---- Spin lifecycle ----------------------------------------------------------
function spinVersion(spinBin) {
  const res = spawnSync(spinBin, ["--version"], { encoding: "utf8", timeout: 30_000 });
  if (res.status !== 0) {
    throw new PrerequisiteError(`spin binary not runnable: ${spinBin} (${(res.stderr || res.stdout || "").trim() || res.error?.message || "spawn failed"})`);
  }
  return (res.stdout || "").trim();
}

async function waitForHealth(baseUrl, spinChild, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "no response yet";
  while (Date.now() < deadline) {
    if (spinChild.exitCode !== null) {
      throw new PrerequisiteError(
        `spin exited early (code ${spinChild.exitCode}) — see the spin log above for details`
      );
    }
    try {
      const res = await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(5_000) });
      if (res.status === 200) return;
      lastErr = `HTTP ${res.status}`;
    } catch (e) {
      lastErr = e.message;
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new PrerequisiteError(`spin did not become healthy at ${baseUrl} within ${timeoutMs / 1000}s (last: ${lastErr})`);
}

function startSpin(spinBin, port, cwd, logPath) {
  const logFd = openSync(logPath, "w");
  const child = spawn(spinBin, ["up", "--listen", `127.0.0.1:${port}`], {
    cwd,
    stdio: ["ignore", logFd, logFd],
  });
  child.on("error", () => {}); // surfaced via exitCode polling in waitForHealth
  child.once("exit", () => { try { closeSync(logFd); } catch { /* already closed */ } });
  return child;
}

async function stopSpin(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const exited = await new Promise((res) => {
    const t = setTimeout(() => res(false), 10_000);
    child.once("exit", () => { clearTimeout(t); res(true); });
  });
  if (!exited) {
    child.kill("SIGKILL");
    await new Promise((res) => child.once("exit", () => res(true)));
  }
}

// ---- Phases ------------------------------------------------------------------

// Phase 1 — native host tests (world_sim parity/determinism, brains, journal).
function runNativeTests(outDir) {
  const logPath = join(outDir, "native-tests.log");
  const res = run("cargo", ["test", "--target", "x86_64-unknown-linux-gnu"], {
    logLabel: "cargo test --target x86_64-unknown-linux-gnu (native host tests)",
  });
  writeFileSync(logPath, res.out);
  const results = [];
  const re = /^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/gm;
  let m;
  while ((m = re.exec(res.out)) !== null) {
    results.push({ status: m[1], passed: Number(m[2]), failed: Number(m[3]), ignored: Number(m[4]) });
  }
  const passed = results.reduce((s, r) => s + r.passed, 0);
  const failed = results.reduce((s, r) => s + r.failed, 0);
  return {
    exitCode: res.status,
    ok: res.status === 0 && failed === 0,
    passed,
    failed,
    binaries: results.length,
    log: "native-tests.log",
  };
}

// Phase 2 — head visual run against loopback Spin (B1 harness, unchanged).
async function runHeadVisual(opts, outDir, headUrl) {
  const headRunDir = join(outDir, "head-run");
  const spinLog = join(outDir, "spin-head.log");
  const spinChild = startSpin(opts.spin, opts.headPort, REPO_ROOT, spinLog);
  try {
    await waitForHealth(headUrl, spinChild, SPIN_READY_TIMEOUT_MS);
    const res = run("node", [
      join(UI_DIR, "scripts", "visual-smoke.mjs"),
      "--base-url", headUrl,
      "--out", headRunDir,
    ], { logLabel: `visual-smoke (head) → ${headRunDir}` });
    return { exitCode: res.status, headRunDir, spinLog };
  } finally {
    await stopSpin(spinChild);
  }
}

// Phase 3 — base side: resolve the base commit, verify the harness exists,
// build + serve + run the base's own harness, then compare (advisory).
async function runBaseComparison(opts, outDir, headRunDir, headUrl) {
  const result = {
    status: "skipped",
    reason: null,
    baseSha: opts.baseSha,
    exitCode: null,
    compared: false,
  };
  if (!opts.baseSha) {
    result.reason = "no base SHA provided — comparison skipped (advisory)";
    return result;
  }
  const baseSha = opts.baseSha.trim();

  // 3a. The base commit must exist locally; shallow CI checkouts fetch it on
  // demand (GitHub allows fetching any reachable SHA — verified).
  let probe = git(["cat-file", "-e", baseSha]);
  if (probe.status !== 0) {
    process.stdout.write(`  ▸ base commit ${baseSha.slice(0, 12)} not local — fetching (depth 1)\n`);
    git(["fetch", "--depth=1", "origin", baseSha]);
    probe = git(["cat-file", "-e", baseSha]);
    if (probe.status !== 0) {
      result.reason = `base commit ${baseSha} could not be resolved (unfetchable) — comparison skipped (advisory)`;
      return result;
    }
  }

  // 3b. Explicit "base without the harness" handling (issue #130 scope 1):
  // the comparison needs the base's OWN harness+fixtures; a base predating
  // B1 cannot produce comparable captures, so skip loudly, never silently.
  const harnessFiles = ["ui/scripts/visual-smoke.mjs", "ui/scripts/visual-png.mjs"];
  const missing = harnessFiles.filter(
    (f) => git(["cat-file", "-e", `${baseSha}:${f}`]).status !== 0
  );
  if (missing.length) {
    result.reason =
      `base ${baseSha.slice(0, 12)} predates the B1 visual harness (missing ${missing.join(", ")}) — ` +
      `comparison skipped (advisory); head evidence below still stands on its own`;
    return result;
  }

  // 3c. Materialize the base in a detached worktree outside the repo.
  const baseWt = join(tmpdir(), `worm-evidence-base-${baseSha.slice(0, 12)}-${process.pid}`);
  const added = git(["worktree", "add", "--detach", baseWt, baseSha]);
  if (added.status !== 0) {
    result.reason = `could not create base worktree: ${tail(added.out, 4)} — comparison skipped (advisory)`;
    return result;
  }
  const baseWtUi = join(baseWt, "ui");
  try {
    // 3d. Base build order mirrors head: bundle → native-irrelevant wasm.
    //     The base gets its OWN target dir (no CARGO_TARGET_DIR sharing with
    //     head): sharing would overwrite head's freshly built wasm inside the
    //     shared target/, and a comparison must never corrupt the gate artifact.
    const npmCi = run("npm", ["ci"], { cwd: baseWtUi, logLabel: "base: npm ci" });
    if (npmCi.status !== 0) {
      result.reason = `base npm ci failed — comparison skipped (advisory); tail: ${tail(npmCi.out, 6)}`;
      return result;
    }
    const bundle = run("npm", ["run", "build"], { cwd: baseWtUi, logLabel: "base: esbuild bundle" });
    if (bundle.status !== 0) {
      result.reason = `base bundle build failed — comparison skipped (advisory); tail: ${tail(bundle.out, 6)}`;
      return result;
    }
    const wasm = run("cargo", ["build", "--target", "wasm32-wasip2", "--release"], {
      cwd: baseWt,
      logLabel: "base: cargo build wasm32-wasip2",
    });
    if (wasm.status !== 0) {
      result.reason = `base wasm build failed — comparison skipped (advisory); tail: ${tail(wasm.out, 6)}`;
      return result;
    }

    // 3e. Serve the base and run the BASE's harness against it (same runner,
    // same browser pin, same pinned parameters — the same pinned environment).
    const baseUrl = `http://127.0.0.1:${opts.basePort}`;
    const baseRunDir = join(outDir, "base-run");
    const spinLog = join(outDir, "spin-base.log");
    const spinChild = startSpin(opts.spin, opts.basePort, baseWt, spinLog);
    let baseExit;
    try {
      await waitForHealth(baseUrl, spinChild, SPIN_READY_TIMEOUT_MS);
      const res = run("node", [
        join(baseWtUi, "scripts", "visual-smoke.mjs"),
        "--base-url", baseUrl,
        "--out", baseRunDir,
      ], { cwd: baseWt, logLabel: `visual-smoke (base ${baseSha.slice(0, 12)}) → ${baseRunDir}` });
      baseExit = res.status;
    } catch (e) {
      // Base-side serve/run failures are ADVISORY: the head is the gate, so a
      // broken base (e.g. a base commit whose wasm crashes at boot) is
      // reported for baseline review, never a pipeline prerequisite failure.
      if (e instanceof PrerequisiteError) {
        result.reason = `base serve/run hit a prerequisite error — comparison skipped (advisory): ${e.message}`;
        return result;
      }
      throw e;
    } finally {
      await stopSpin(spinChild);
    }
    result.exitCode = baseExit;
    result.baseRunDir = baseRunDir;

    // 3f. Compare base ↔ head with the HEAD harness's read-only compare mode
    // (each side's captures come from its own harness; the diff is advisory).
    const cmpLog = join(outDir, "compare.log");
    const cmp = run("node", [
      join(UI_DIR, "scripts", "visual-smoke.mjs"),
      "--compare", baseRunDir, headRunDir,
    ], { logLabel: "visual-smoke --compare (advisory pixel noise quantification)" });
    writeFileSync(cmpLog, cmp.out);
    // runCompare writes compare-vs-<dirB-basename>.json into dirA.
    const cmpName = `compare-vs-${basename(headRunDir)}.json`;
    const cmpSrc = join(baseRunDir, cmpName);
    let compare = null;
    if (existsSync(cmpSrc)) {
      copyFileSync(cmpSrc, join(outDir, "compare.json"));
      try { compare = JSON.parse(readFileSync(cmpSrc, "utf8")); } catch { compare = null; }
    }
    result.compared = true;
    result.status = baseExit === 0 ? "compared" : `base-run-exit-${baseExit}`;
    result.compare = summarizeCompare(compare);
    if (baseExit === 1) {
      result.note = "base contracts FAILED — baseline review needed (advisory, does not gate this PR)";
    } else if (baseExit === 2) {
      result.note = "base run hit a setup/prerequisite error (advisory, does not gate this PR)";
    }
    return result;
  } finally {
    git(["worktree", "remove", "--force", baseWt]);
    git(["worktree", "prune"]);
    rmSync(baseWt, { recursive: true, force: true });
  }
}

function summarizeCompare(compare) {
  if (!compare || !Array.isArray(compare.rows)) return null;
  const rows = compare.rows;
  const ok = rows.filter((r) => r.status === "ok");
  const notOk = rows.filter((r) => r.status !== "ok");
  const identical = ok.filter((r) => r.identical).length;
  const worstPct = ok.reduce((m, r) => Math.max(m, r.differingPct), 0);
  const worstMean = ok.reduce((m, r) => Math.max(m, r.meanAbsDelta), 0);
  return {
    rows: rows.length,
    compared: ok.length,
    identical,
    worstDifferingPct: worstPct,
    worstMeanAbsDelta: worstMean,
    notOk: notOk.map((r) => ({ name: r.name, status: r.status })),
  };
}

// ---- Classification ------------------------------------------------------------
// The whole point of B3: a broken render (harness contract failure) must be
// reported DISTINCTLY from a missing browser prerequisite (harness setup
// error). The B1 harness already separates them by exit code; this pipeline
// preserves the separation end to end (statuses + summary + annotations).
function classifyHeadVisual(exitCode) {
  if (exitCode === 0) return { kind: "clean", gating: false };
  if (exitCode === 1) return { kind: "render-contract", gating: true };
  return { kind: "prerequisite", gating: true }; // 2 (or anything unexpected)
}

function annotationFor(classification) {
  if (classification === "native-test-failure") return "::error::native world-sim tests failed — see preview evidence artifacts (native-tests.log)";
  if (classification === "render-contract") return "::error::render contract failure (broken render) — see preview evidence artifacts (head-run manifest + contact sheet)";
  if (classification === "prerequisite") return "::error::browser/Spin prerequisite unavailable (NOT a render failure) — see preview evidence artifacts";
  return null;
}

// ---- Summary -------------------------------------------------------------------
function buildSummary(ctx) {
  const { opts, headSha, headSubject, native, headVisual, base, spinVersionStr, classification } = ctx;
  const lines = [];
  lines.push(`# Worm PR preview evidence${opts.prNum ? ` — PR #${opts.prNum}` : ""}`);
  lines.push("");
  lines.push(`- generated: ${nowIso()}`);
  lines.push(`- head: \`${headSha}\`${headSubject ? ` (${headSubject})` : ""}`);
  lines.push(`- base: ${opts.baseSha ? `\`${opts.baseSha}\`` : "(none provided)"}`);
  lines.push(`- spin: ${spinVersionStr || "n/a"}`);
  lines.push(`- classification: **${classification}**`);
  lines.push("");
  lines.push("## Native world-sim tests (host, x86_64)");
  if (!native) {
    lines.push("- skipped");
  } else {
    lines.push(
      `- result: ${native.ok ? "PASS" : "FAIL"} — ${native.passed} passed, ${native.failed} failed ` +
      `across ${native.binaries} test binary output(s) (log: \`${native.log}\`)`
    );
  }
  lines.push("");
  lines.push("## Head visual run (B1 contact-sheet harness)");
  if (!headVisual) {
    lines.push("- skipped");
  } else {
    const cls = classifyHeadVisual(headVisual.exitCode);
    lines.push(`- harness exit code: ${headVisual.exitCode} → **${cls.kind}**`);
    if (cls.kind === "clean") {
      lines.push("- all capture contracts held (C1–C5 + theme round trip); manifest: `head-run/manifest.json`, contact sheet: `head-run/contact-sheet.png`");
    } else if (cls.kind === "render-contract") {
      lines.push("- CAPTURE CONTRACT FAILURE(S) — a broken render, NOT a prerequisite problem. Inspect `head-run/manifest.json` (per-case `failures`) and `head-run/contact-sheet.png`.");
    } else {
      lines.push("- PREREQUISITE/SETUP FAILURE — missing browser, unreachable Spin or stale bundle; NOT a render failure. Re-run once the environment is fixed.");
    }
  }
  lines.push("");
  lines.push("## Base comparison (advisory — never gates this PR)");
  if (!base) {
    lines.push("- skipped (visual phase did not run)");
  } else if (base.compared) {
    lines.push(`- status: ${base.status}`);
    if (base.note) lines.push(`- note: ${base.note}`);
    if (base.compare) {
      lines.push(
        `- pixel noise (advisory): ${base.compare.identical}/${base.compare.compared} captures pixel-identical; ` +
        `worst differing ${base.compare.worstDifferingPct}% / meanΔ ${base.compare.worstMeanAbsDelta} (see \`compare.json\`)`
      );
    } else {
      lines.push("- compare output unavailable — see `compare.log`");
    }
  } else {
    lines.push(`- SKIPPED (explicit): ${base.reason}`);
  }
  lines.push("");
  lines.push("## Rerun & baseline review");
  lines.push("- Rerun: re-run this workflow (Actions → Re-run jobs), or dispatch `preview-worm-image` with the PR number.");
  lines.push("- Baseline review: open `head-run/contact-sheet.png` (and `base-run/contact-sheet.png` when present) against `compare.json`; the B1 harness pins viewport/seed/steps/clock, so cross-run noise is quantified, not hidden.");
  lines.push("- Noisy pixel/perf differences stay advisory in this lane; deterministic harness errors and native test failures gate.");
  return lines.join("\n") + "\n";
}

function writeStatuses(outDir, statuses) {
  writeFileSync(join(outDir, "statuses.json"), JSON.stringify(statuses, null, 2) + "\n");
}

// Curated, small artifact set for upload (bounded retention is set by the
// workflow's actions/upload-artifact step, not here).
function curatePublish(outDir, { native, headVisual, base, summaryText, statuses }) {
  const pub = join(outDir, "publish");
  mkdirSync(pub, { recursive: true });
  writeFileSync(join(pub, "summary.md"), summaryText);
  writeFileSync(join(pub, "statuses.json"), JSON.stringify(statuses, null, 2) + "\n");
  if (native && existsSync(join(outDir, "native-tests.log"))) {
    copyFileSync(join(outDir, "native-tests.log"), join(pub, "native-tests.log"));
  }
  const copyIf = (src, destName) => {
    if (src && existsSync(src)) copyFileSync(src, join(pub, destName));
  };
  if (headVisual) {
    copyIf(join(headVisual.headRunDir, "manifest.json"), "head-manifest.json");
    copyIf(join(headVisual.headRunDir, "contact-sheet.png"), "head-contact-sheet.png");
  }
  if (base && base.baseRunDir) {
    copyIf(join(base.baseRunDir, "manifest.json"), "base-manifest.json");
    copyIf(join(base.baseRunDir, "contact-sheet.png"), "base-contact-sheet.png");
  }
  copyIf(join(outDir, "compare.json"), "compare.json");
  copyIf(join(outDir, "compare.log"), "compare.log");
  return pub;
}

// Paths whose changes can affect browser visuals (server-only Rust / docs PRs
// skip the Chromium SwiftShader render pass and finish in ~1 min).
const VISUAL_PATH_RE = /^(ui\/src\/|ui\/index\.html$|ui\/legacy\.html$|ui\/rust\.html$|ui\/renderer\/|ui\/package(-lock)?\.json$|ui\/scripts\/(visual-smoke|visual-png|ci-preview-evidence)\.mjs$)/;

function checkVisualPathsChanged(baseSha, headSha) {
  if (!baseSha || !headSha) return { runVisual: true, reason: "no base/head SHA range" };
  let r = git(["diff", "--name-only", `${baseSha}...${headSha}`]);
  if (r.status !== 0) r = git(["diff", "--name-only", `${baseSha}..${headSha}`]);
  if (r.status !== 0) return { runVisual: true, reason: "git diff unavailable (fail-open)" };
  const files = r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!files.length) return { runVisual: true, reason: "empty diff list (fail-open)" };
  const touched = files.filter((f) => VISUAL_PATH_RE.test(f));
  if (!touched.length) {
    return { runVisual: false, reason: `no UI/visual files changed (${files.length} non-UI file(s) touched)` };
  }
  return { runVisual: true, reason: `${touched.length} UI/visual file(s) changed` };
}

// ---- Main ------------------------------------------------------------------------
async function main() {
  const opts = parseArgs(process.argv.slice(2));

  // Preflight — build order and toolchain are prerequisites, not products.
  const bundlePath = join(UI_DIR, "dist", "bundle.js");
  if (!existsSync(bundlePath)) {
    console.error(
      "prerequisite: ui/dist/bundle.js missing — build order matters (AGENTS.md): " +
      "npm --prefix ui run check (bundle) BEFORE cargo build / cargo test " +
      "(src/lib.rs embeds the bundle via include_str!)."
    );
    process.exit(2);
  }
  const headShaRev = git(["rev-parse", "HEAD"]);
  const headSha = opts.headSha || (headShaRev.status === 0 ? headShaRev.out.trim() : null);
  const headSubject = headSha
    ? git(["log", "-1", "--format=%s", headSha]).out.trim()
    : null;

  let visualSkipReason = opts.skipVisual ? "--skip-visual" : null;
  if (!opts.skipVisual && !opts.forceVisual && opts.baseSha && headSha) {
    const check = checkVisualPathsChanged(opts.baseSha, headSha);
    if (!check.runVisual) {
      opts.skipVisual = true;
      visualSkipReason = check.reason;
      console.log(`visual path gate: skipping Chromium capture (${check.reason})`);
    }
  }

  let spinVersionStr = null;
  try {
    spinVersionStr = spinVersion(opts.spin);
  } catch (e) {
    if (opts.skipVisual) {
      console.error(`warning: ${e.message} — continuing (visual phase skipped anyway)`);
      opts.skipVisual = true;
    } else {
      console.error(`prerequisite: ${e.message}`);
      process.exit(2);
    }
  }

  // Fresh evidence dir (never commit; gitignored).
  rmSync(opts.out, { recursive: true, force: true });
  mkdirSync(opts.out, { recursive: true });
  LOG_FD = openSync(join(opts.out, "pipeline.log"), "w");

  const statuses = {
    generatedAt: nowIso(),
    headSha,
    headSubject,
    baseSha: opts.baseSha,
    prNum: opts.prNum,
    spinVersion: spinVersionStr,
    classification: null,
    native: null,
    headVisual: null,
    base: null,
  };

  let exitCode = 0;
  let native = null;
  let headVisual = null;
  let base = null;

  try {
    // Phase 1 — native host tests. Deterministic + cheap: fail fast on error,
    // but still curate artifacts (the issue requires them on failure too).
    if (!opts.skipNative) {
      console.log("phase 1/3: native world-sim tests (host x86_64)");
      native = runNativeTests(opts.out);
      statuses.native = native;
      if (!native.ok) {
        statuses.classification = "native-test-failure";
        exitCode = 1;
      }
    } else {
      console.log("phase 1/3: native tests — skipped (--skip-native)");
    }

    // Phase 2 — head visual run.
    if (exitCode === 0 && !opts.skipVisual) {
      console.log("phase 2/3: head visual run (B1 harness vs loopback Spin)");
      const headUrl = `http://127.0.0.1:${opts.headPort}`;
      try {
        headVisual = await runHeadVisual(opts, opts.out, headUrl);
      } catch (e) {
        if (e instanceof PrerequisiteError) {
          headVisual = { exitCode: 2, headRunDir: join(opts.out, "head-run"), prerequisiteError: e.message };
          console.error(`prerequisite: ${e.message}`);
        } else {
          throw e;
        }
      }
      const cls = classifyHeadVisual(headVisual.exitCode);
      statuses.headVisual = {
        exitCode: headVisual.exitCode,
        kind: cls.kind,
        prerequisiteError: headVisual.prerequisiteError || null,
      };
      if (cls.gating) {
        statuses.classification = cls.kind; // "render-contract" | "prerequisite"
        exitCode = cls.kind === "prerequisite" ? 2 : 1;
      }
    } else if (opts.skipVisual) {
      console.log(`phase 2/3: visual — skipped (${visualSkipReason || "--skip-visual"})`);
    }

    // Phase 3 — base comparison (advisory; opt-in via --with-base so PR CI
    // doesn't spend ~7 min rebuilding and re-rendering main on every push).
    if (exitCode === 0 && !opts.skipVisual && opts.withBase && headVisual && headVisual.exitCode === 0) {
      console.log("phase 3/3: base comparison (advisory, --with-base)");
      base = await runBaseComparison(opts, opts.out, headVisual.headRunDir, `http://127.0.0.1:${opts.headPort}`);
      statuses.base = base;
    } else {
      const skipWhy = opts.skipVisual
        ? `visual phase skipped (${visualSkipReason || "--skip-visual"}) — comparison skipped (advisory)`
        : !opts.withBase
          ? "base comparison is opt-in (--with-base) to keep PR CI fast (advisory)"
          : "head visual phase did not complete cleanly — comparison skipped (advisory)";
      console.log(`phase 3/3: base comparison — skipped (${skipWhy})`);
      base = {
        status: "skipped",
        reason: skipWhy,
        baseSha: opts.baseSha,
      };
      statuses.base = base;
    }
  } finally {
    if (LOG_FD !== null) {
      logWrite(`\n===== pipeline exit ${exitCode} at ${nowIso()} =====\n`);
      try { closeSync(LOG_FD); } catch { /* already closed */ }
      LOG_FD = null;
    }
  }

  // Classification (when nothing gated, it is clean or advisory-only).
  if (!statuses.classification) {
    statuses.classification = base && base.compared ? "clean (comparison advisory-only)" : "clean";
  }

  const summaryText = buildSummary({
    opts, headSha, headSubject, native, headVisual, base, spinVersionStr,
    classification: statuses.classification,
  });
  writeFileSync(join(opts.out, "summary.md"), summaryText);
  writeStatuses(opts.out, statuses);
  const pub = curatePublish(opts.out, { native, headVisual, base, summaryText, statuses });

  // Mirror into the GitHub job summary when running in Actions.
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryText); } catch { /* best effort */ }
  }

  console.log("\n" + summaryText);
  console.log(`evidence dir: ${opts.out}`);
  console.log(`publish dir (upload this): ${pub}`);

  const annotation = annotationFor(statuses.classification);
  if (annotation) console.error(annotation);

  process.exit(exitCode);
}

main().catch((e) => {
  if (e instanceof UsageError) {
    console.error(e.message);
    printUsage();
    process.exit(2);
  }
  if (e instanceof PrerequisiteError) {
    console.error(`prerequisite: ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(2);
});