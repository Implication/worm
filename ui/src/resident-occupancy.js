// Resident occupancy (worm#330): the single predicate that decides whether a
// cell may hold a pedestrian. Every walker decision and every render-time
// placement goes through it, so "resident standing on a blocked cell" is
// structurally impossible rather than handled after the fact.
//
// Blocked = whatever the worm's own sensors already treat as blocked (solid
// terrain, props, billboards, monorail pylons, chronicle overlays) PLUS active
// construction slots (the owner's "no work on the square") PLUS a cell taken by
// the main worm's body. The worm's movement, collision, sensors and RNG streams
// are untouched: this module only reads.

import { cellBlocked } from "./sandbox.js";

/**
 * One occupancy view of a world. Rebuilt per step; the predicate is only ever
 * called on the handful of cells the cast is looking at.
 *
 * NOTE on `obstacles`: this is the game's obstacle *mode* string ("CLEAR" /
 * "MAZE" / ...), not a list — it is the same value `cellBlocked` takes. When it
 * is absent the caller has no world data, so nothing blocks and the legacy
 * open-grid behaviour of the unit tests is preserved.
 *
 * @param {{ seed?: number, chron?: any, obstacles?: string | null,
 *           arch?: any, ledger?: any, sandbox?: boolean, wormBody?: any[] | null }} ctx
 *   stepResidents context.
 */
export function createOccupancy(ctx = {}) {
  const seed = Number.isFinite(+ctx.seed) ? Math.floor(+ctx.seed) : 0;
  const chron = ctx.chron && typeof ctx.chron.events !== "undefined" ? ctx.chron : null;
  const obstacles = ctx.obstacles == null ? null : ctx.obstacles;
  const arch = ctx.arch || null;
  const ledger = ctx.ledger && typeof ctx.ledger.list === "function" ? ctx.ledger : null;
  const sandbox = !!ctx.sandbox;
  const hasWorld = obstacles !== null;

  // Worm body cells (arena only): a pedestrian that walks through the worm is a
  // bug, not a feature.
  const wormBody = sandbox || !Array.isArray(ctx.wormBody) ? null
    : new Set(ctx.wormBody.filter((p) => p && Number.isFinite(+p.x) && Number.isFinite(+p.y))
      .map((p) => Math.floor(+p.x) + "," + Math.floor(+p.y)));

  /** Cells under active construction — the "square with the work" in arena. */
  function activeWorkCells() {
    const cells = new Set();
    if (sandbox || !ledger) return cells;
    const S = Math.max(1, (arch && arch.slot) | 0);
    for (const m of ledger.list()) {
      if (!m || m.kind !== "CONSTRUCT") continue;
      // A finished structure already blocks via cellBlocked; only an
      // unfinished (or damaged) slot counts as live work.
      let finished = false;
      if (typeof ledger.slotState === "function") {
        const st = ledger.slotState(seed, arch, Math.floor(+m.sx || 0), Math.floor(+m.sy || 0));
        finished = !!(st && st.structure && st.constructed && !st.damaged);
      }
      if (finished) continue;
      const sx = Math.floor(+m.sx || 0) * S;
      const sy = Math.floor(+m.sy || 0) * S;
      for (let x = sx; x < sx + S; x++) {
        for (let y = sy; y < sy + S; y++) cells.add(x + "," + y);
      }
    }
    return cells;
  }

  const work = activeWorkCells();

  /**
   * True when a pedestrian may NOT stand on (x, y). x/y may be floats — the
   * cell is floored.
   * @param {number} x @param {number} y
   */
  function blocked(x, y) {
    if (!Number.isFinite(+x) || !Number.isFinite(+y)) return true;
    const cx = Math.floor(+x);
    const cy = Math.floor(+y);
    const key = cx + "," + cy;
    if (work.has(key)) return true;
    if (wormBody && wormBody.has(key)) return true;
    if (!hasWorld) return false;
    return cellBlocked(seed, cx, cy, chron, obstacles, arch, ledger);
  }

  /**
   * Next cell along the shortest walk out of a blocked region. BFS over the
   * 4-neighbourhood to the nearest free cell, bounded so a pathological world
   * cannot stall the step. Returns null when already free or when no free cell
   * is reachable inside the bound.
   *
   * Evacuation is the one case where a resident may be standing on a blocked
   * cell: they are leaving it, not living on it. Callers flag that so the
   * "never rests on blocked ground" invariant stays precise.
   * @param {number} x @param {number} y
   */
  function nearestFreeStep(x, y) {
    const sx = Math.floor(+x);
    const sy = Math.floor(+y);
    if (!blocked(sx, sy)) return null;
    const MAX_R = 24;
    const prev = new Map([[sx + "," + sy, null]]);
    const queue = [[sx, sy]];
    let found = null;
    for (let head = 0; head < queue.length && !found; head++) {
      const [cx, cy] = queue[head];
      if (Math.max(Math.abs(cx - sx), Math.abs(cy - sy)) > MAX_R) continue;
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const nx = cx + dx;
        const ny = cy + dy;
        const key = nx + "," + ny;
        if (prev.has(key)) continue;
        prev.set(key, [cx, cy]);
        if (!blocked(nx, ny)) { found = key; break; }
        queue.push([nx, ny]);
      }
    }
    if (!found) return null;
    // Walk the parent chain back to the first step out of the current cell.
    let cur = prev.get(found);
    let step = found;
    while (cur && cur.join(",") !== sx + "," + sy) {
      step = cur.join(",");
      cur = prev.get(step);
    }
    const [px, py] = step.split(",").map(Number);
    return { x: px, y: py };
  }

  return { blocked, nearestFreeStep, seed, arch, obstacles, sandbox, hasWorld };
}
