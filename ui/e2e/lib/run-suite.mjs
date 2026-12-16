import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { UI_DIR, UsageError, resolveBrowser } from "./spin-harness.mjs";

// Playwright itself exits 1 for both failed assertions and missing prerequisites.
function setupOnly(report) {
  const errors = [...report.errors];
  function visit(suite) {
    for (const child of suite.suites ?? []) visit(child);
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) errors.push(...test.results.flatMap(r => r.errors));
    }
  }
  visit(report);
  return errors.length && errors.every(e => /^(SetupError:|Error: browserType\.launch:)/.test(e.message));
}

export function runSuite(name, cases = []) {
  let temp;
  try {
    const options = { help: { type: "boolean", short: "h" } };
    const flags = ["base-url", "out", "workers"];
    if (cases.length) flags.push("only");
    if (name === "world-departure-return") {
      flags.push("app", "listen", "seed");
      options["keep-spin"] = { type: "boolean" };
    }
    for (const flag of flags) options[flag] = { type: "string" };
    const { values } = parseArgs({ options });
    if (values.help) {
      console.log(Object.keys(options).map(k => `--${k}`).join(" "), cases.join(", "));
      return;
    }
    resolveBrowser();
    const env = { ...process.env };
    const args = ["test", `e2e/${name}.spec.mjs`];
    if (values.only !== undefined) {
      const selected = values.only.split(",").map(s => s.trim());
      if (selected.some(s => !cases.includes(s))) throw new UsageError(`unknown case: ${values.only}`);
      args.push("-g", selected.join("|"));
    }
    if (values.seed !== undefined && !Number.isInteger(Number(values.seed))) throw new UsageError("invalid seed");
    if (values.workers !== undefined && !/^[1-9]\d*$/.test(values.workers)) throw new UsageError("invalid workers");
    for (const [flag, value] of Object.entries(values)) {
      if (flag === "only") continue;
      if (!value) throw new UsageError(`empty --${flag}`);
      const key = `WORM_E2E_${flag.replaceAll("-", "_").toUpperCase()}`;
      env[key] = flag === "app" || flag === "out" ? resolve(value) : value === true ? "1" : value;
    }
    if (env.WORM_E2E_OUT) mkdirSync(env.WORM_E2E_OUT, { recursive: true });
    else temp = mkdtempSync(join(tmpdir(), "worm-results-"));
    env.WORM_E2E_JSON ||= join(temp || env.WORM_E2E_OUT, "manifest.json");
    const result = spawnSync(join(UI_DIR, "node_modules/.bin/playwright"), args, { cwd: UI_DIR, env, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status === 0) return;
    process.exitCode = setupOnly(JSON.parse(readFileSync(env.WORM_E2E_JSON, "utf8"))) ? 2 : 1;
  } catch (error) {
    console.error(`SETUP ERROR: ${error.message}`);
    process.exitCode = 2;
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
