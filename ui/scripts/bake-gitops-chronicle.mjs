#!/usr/bin/env node
// The World Scribe (worm#66) + Living World Feed (worm#109): bake GitOps
// history into the chronicle seed, scoped to the CURRENT HEAD BRANCH (not
// only main) so PR preview environments show that branch iterating. Fetches
// merged PRs targeting the branch + the branch's recent commits from the
// GitHub REST API, maps each to a typed ChronicleEvent (MERGED_PR /
// GITOPS_COMMIT — both READ-ONLY feed entries; worm#109 removed the voxel
// obelisk monuments), and writes src/chronicle-gitops.js (a committed
// artifact, like the renderer wasm bundle — CI refreshes it at build time,
// local builds work offline).
//
// Fail-open by design: any fetch/parse failure keeps the committed seed (or
// writes an empty seed on a fresh checkout) and exits 0 — the product build
// must never break on telemetry, mirroring llm-source.js's "telemetry
// failures never punish the game" rule.
//
// Usage:
//   GITHUB_TOKEN=*** node scripts/bake-gitops-chronicle.mjs
//   (CI passes secrets.GITHUB_TOKEN; GITHUB_REPOSITORY defaults to
//   Implication/worm. Branch scope: CHRONICLE_BRANCH env (CI passes the
//   push ref / PR head branch), else the git checkout's branch, else main.
//   CHRONICLE_SHA optionally pins the commits query — the preview workflow
//   passes the PR head SHA so fork PRs bake too.)
//
// The pure mapping functions are exported for unit tests; main() only runs
// when the file is executed directly.

import { writeFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_FILE = join(HERE, "..", "src", "chronicle-gitops.js");
const DEFAULT_REPO = "Implication/worm";
const DEFAULT_BRANCH = "main";
const PER_PAGE = 100;
const COMMIT_CAP = 24; // recent branch commits per bake (bounded seed diff)

// Deterministic 32-bit integer mixer — same algorithm family as
// chronicle.js hashCell, kept local so the bake stays dependency-free.
// Anchors are computed once here and stored in the seed; the client never
// re-derives them, so this mixer only needs to be stable across runs.
export function hashNum(n) {
  let h = n | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministic world anchor for a PR: a ring 24..63 cells around the origin
 * (outside the spawn safe zone), angle + radius from the PR number's hash.
 * The same PR always monuments at the same cell in every world/seed —
 * GitOps history is shared landmarks, not per-seed noise.
 * (worm#109: anchors are feed-display coordinates only — GitOps entries no
 * longer spawn map geometry.)
 * @param {number} pr
 * @returns {{x:number, y:number}}
 */
export function prAnchor(pr) {
  const h = hashNum(Math.imul(pr | 0, 0x9e3779b1) ^ 0x60d5);
  const r = 24 + ((h >>> 8) % 40);
  const ang = ((h & 0xffff) / 0x10000) * Math.PI * 2;
  return { x: Math.round(Math.cos(ang) * r), y: Math.round(Math.sin(ang) * r) };
}

/** FNV-1a string hash → uint32 (commit anchors are keyed by SHA text). */
export function strHash(s) {
  let h = 0x811c9dc5;
  const str = String(s || "");
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic feed anchor for a commit SHA — same ring geometry as
 * prAnchor (salted differently) so commit entries get a stable display
 * coordinate in every world. Read-only: never maps to terrain.
 * @param {string} sha
 * @returns {{x:number, y:number}}
 */
export function commitAnchor(sha) {
  const h = hashNum(strHash(sha) ^ 0xc04417);
  const r = 24 + ((h >>> 8) % 40);
  const ang = ((h & 0xffff) / 0x10000) * Math.PI * 2;
  return { x: Math.round(Math.cos(ang) * r), y: Math.round(Math.sin(ang) * r) };
}

/**
 * Map one GitHub pull-request object to a MERGED_PR ChronicleEvent.
 * Accepts both REST shapes (camelCase `mergedAt` / snake_case `merged_at`).
 * @param {{number:number, title?:string, author?:any, mergedAt?:string, merged_at?:string}} pr
 */
export function prToEvent(pr) {
  const num = pr.number | 0;
  const { x, y } = prAnchor(num);
  const title = String(pr.title || "").slice(0, 120);
  // REST /pulls carries the author as `user`; accept `author` too (webhook/
  // GraphQL shapes) before falling back.
  const author = String(
    (pr.user && (pr.user.login || pr.user)) ||
    (pr.author && (pr.author.login || pr.author)) ||
    "unknown",
  ).slice(0, 40);
  const mergedAt = Date.parse(pr.mergedAt || pr.merged_at || "") || 0;
  return {
    v: 1,
    id: `gitops-pr-${num}`,
    kind: "MERGED_PR",
    seed: null, // GitOps feed entries are shared across every world
    x, y,
    t: mergedAt,
    data: {
      pr: num,
      title,
      author,
      mergedAt,
      lore: `PR #${num} — ${title} (${author})`.slice(0, 200),
    },
  };
}

/** Commit timestamp (ms) from either REST shape; 0 when unparsable. */
export function commitTimeMs(commit) {
  const c = (commit && commit.commit) || {};
  return Date.parse(
    (c.committer && c.committer.date) ||
    (c.author && c.author.date) ||
    c.timestamp || "",
  ) || 0;
}

/**
 * Map one GitHub commit object to a GITOPS_COMMIT ChronicleEvent — the
 * HEAD-branch iteration signal for PR previews (worm#109). Read-only feed
 * entry: never spawns map geometry.
 * @param {{sha:string, commit?:any, author?:any}} commit
 * @param {string} branch
 */
export function commitToEvent(commit, branch) {
  const sha = String((commit && commit.sha) || "").slice(0, 40);
  const { x, y } = commitAnchor(sha);
  const c = (commit && commit.commit) || {};
  const message = String(c.message || commit.message || "").split("\n")[0].trim();
  const author = String(
    (commit.author && (commit.author.login || commit.author)) ||
    (c.author && c.author.name) ||
    "unknown",
  ).slice(0, 40);
  return {
    v: 1,
    id: `gitops-commit-${sha.slice(0, 12)}`,
    kind: "GITOPS_COMMIT",
    seed: null,
    x, y,
    t: commitTimeMs(commit),
    data: {
      sha: sha.slice(0, 12),
      message: message.slice(0, 120),
      author,
      branch: String(branch || "").slice(0, 80),
    },
  };
}

/** Render the event list as the committed ES module source. */
export function renderModule(events, branch = "") {
  const body = events.map((e) => "  " + JSON.stringify(e)).join(",\n");
  return `// GENERATED by scripts/bake-gitops-chronicle.mjs — do not edit by hand.
// The World Scribe (worm#66) + Living World Feed (worm#109): GitOps history
// baked at CI build time into typed ChronicleEvents, scoped to the current
// HEAD branch. MERGED_PR / GITOPS_COMMIT entries are READ-ONLY feed items —
// they never spawn voxel obelisks (worm#109).
//
// Refresh:  GITHUB_TOKEN=*** node scripts/bake-gitops-chronicle.mjs
// CI runs the bake in build.yaml + preview-worm-image.yaml before bundling;
// the committed file is the offline seed (previews, local dev, fresh clones).
export const GITOPS_BRANCH = ${JSON.stringify(String(branch || ""))};
export const GITOPS_CHRONICLE = [
${body}
];
`;
}

async function ghFetch(token, url) {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "worm-lab-chronicle-bake",
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} ${res.statusText}`);
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error("unexpected API payload");
  return list;
}

/**
 * Merged PRs targeting `branch` (canonical order: PR number asc). Scoped to
 * the HEAD branch since worm#109 — on main this is the full merge history;
 * on a feature branch it is whatever merged into that branch.
 */
async function fetchMergedPRs(token, repo, branch) {
  const url = `https://api.github.com/repos/${repo}/pulls?state=closed&base=${encodeURIComponent(branch)}&sort=updated&direction=desc&per_page=${PER_PAGE}`;
  const list = await ghFetch(token, url);
  // Merged-only, canonical order (PR number asc) for stable diffs.
  return list.filter((p) => p && p.merged_at).sort((a, b) => (a.number | 0) - (b.number | 0));
}

/**
 * Recent commits on the HEAD branch (worm#109): the "branch iterating"
 * signal PR previews render in the feed. CHRONICLE_SHA (if set — the preview
 * workflow passes the PR head SHA) pins the query so fork PRs bake too.
 * Canonical order: (time asc, sha asc) for stable diffs.
 */
async function fetchCommits(token, repo, branch) {
  const pinned = String(process.env.CHRONICLE_SHA || "").trim();
  const sha = pinned || encodeURIComponent(branch);
  const url = `https://api.github.com/repos/${repo}/commits?sha=${sha}&per_page=${COMMIT_CAP}`;
  const list = await ghFetch(token, url);
  return list
    .filter((c) => c && c.sha)
    .sort((a, b) => commitTimeMs(a) - commitTimeMs(b) || String(a.sha).localeCompare(String(b.sha)));
}

/**
 * Resolve the branch the chronicle is scoped to (worm#109): explicit
 * CHRONICLE_BRANCH env (CI: push ref / PR head branch), then the git
 * checkout's branch, then main. Detached HEADs (CI PR checkouts) fall
 * through to CHRONICLE_SHA-pinned commits / main.
 */
export function resolveBranch(env = process.env) {
  const explicit = String(env.CHRONICLE_BRANCH || env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || "").trim();
  if (explicit && explicit !== "HEAD") return explicit;
  try {
    const out = execSync("git rev-parse --abbrev-ref HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out && out !== "HEAD") return out;
  } catch (e) { /* not a git checkout (tarball build) — fall through */ }
  return DEFAULT_BRANCH;
}

function writeSeed(events, branch) {
  writeFileSync(OUT_FILE, renderModule(events, branch));
  return events.length;
}

async function main() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  const repo = process.env.GITHUB_REPOSITORY || DEFAULT_REPO;
  const branch = resolveBranch();
  if (!token) {
    console.warn(`[chronicle-bake] no GITHUB_TOKEN/GH_TOKEN — keeping committed seed (${existsSync(OUT_FILE) ? "present" : "MISSING"})`);
    if (!existsSync(OUT_FILE)) writeSeed([], branch);
    return;
  }
  try {
    const prs = await fetchMergedPRs(token, repo, branch);
    const commits = await fetchCommits(token, repo, branch);
    const events = prs.map(prToEvent).concat(commits.map((c) => commitToEvent(c, branch)));
    const n = writeSeed(events, branch);
    console.log(`[chronicle-bake] baked ${prs.length} merged PR(s) + ${commits.length} commit(s) on '${branch}' from ${repo} -> src/chronicle-gitops.js (${n} events)`);
  } catch (err) {
    // Fail-open: keep whatever seed is committed (write an empty one only on
    // a fresh checkout where none exists, so the bundle always resolves).
    console.warn(`[chronicle-bake] bake failed (${err && err.message}) — keeping committed seed`);
    if (!existsSync(OUT_FILE)) writeSeed([], branch);
  }
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) main();
