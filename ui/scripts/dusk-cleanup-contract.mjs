// DUSK-cleanup contract (worm#367): decides which `dusk-*` instanced batches
// surviving a non-DUSK phase count as leaked outgoing-DUSK state. The
// dusk-roundtrip lane must measure leaked CONTENT, not scene-graph
// membership: persistent pools (e.g. dusk-sandbox-mist, added once at
// renderer init and never removed) are parked hidden + zero-instance outside
// DUSK by design and must not fail the lane.

/**
 * @typedef {{ name?: string|null, count?: number, visible?: boolean }} DecorBatch
 */

/**
 * A dusk-* batch leaks when it carries instances (count > 0) or is still
 * visibly rendered — a visible pool means the theme-exit sweep never ran,
 * even if momentarily empty. Hidden + zero-instance is parked state.
 * @param {DecorBatch|null|undefined} batch
 * @returns {boolean}
 */
export function isLeakedDuskBatch(batch) {
  if (!batch || !String(batch.name ?? "").startsWith("dusk-")) return false;
  return (batch.count ?? 0) > 0 || batch.visible === true;
}

/**
 * @param {DecorBatch[]|null|undefined} batches
 * @returns {DecorBatch[]}
 */
export function findLeakedDuskBatches(batches) {
  return (batches || []).filter(isLeakedDuskBatch);
}