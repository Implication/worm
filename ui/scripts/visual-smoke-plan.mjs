import { UsageError } from "../e2e/lib/spin-harness.mjs";

export const HAPPY_PATH_CASE = "arena-cyber";

export function selectCapturePlan({
  requested = null,
  full = false,
  caseSpecs = [],
  roundTrip = "roundtrip",
  noiseFloor = "noise-floor",
} = {}) {
  if (full && requested?.length) {
    throw new UsageError("--full and --cases are mutually exclusive");
  }
  const wanted = requested?.length ? new Set(requested) : null;
  const available = new Set([...caseSpecs.map((c) => c.name), roundTrip, noiseFloor]);
  if (wanted) {
    const missing = [...wanted].filter((name) => !available.has(name));
    if (missing.length) throw new UsageError(`unknown case(s): ${missing.join(", ")}`);
  }
  const cases = wanted
    ? caseSpecs.filter((c) => wanted.has(c.name))
    : full ? caseSpecs : caseSpecs.filter((c) => c.name === HAPPY_PATH_CASE);
  return {
    cases,
    roundTrip: wanted ? wanted.has(roundTrip) : full,
    noiseFloor: wanted ? wanted.has(noiseFloor) : full,
  };
}
