// Runtime for per-theme resident characters (issue #320): builds a THREE
// group from a blueprint and animates it from the resident's existing state.
import { characterBlueprintFor, characterVariation } from "./blueprints.js";
import { castPose } from "./pose.js";

const GROUND_Y = 0.06;
// Per-frame cap on the character clock; a stall or tab resume must not skip
// animation phases. The clock never runs faster than real time.
const MAX_STEP_S = 0.1;

/**
 * @param {any} THREE
 * @param {{ box: any, scene: any, game: any, cx?: number, cz?: number,
 *           reducedMotion?: () => boolean, now?: () => number,
 *           scaleFor?: () => number, groundAt?: (x: number, y: number) => number }} ctx
 */
export function createCastCharacters(THREE, ctx) {
  const { box, scene, game, cx = 0, cz = 0, reducedMotion = () => false,
          scaleFor = null, groundAt = null } = ctx;
  // Own wall-clock: the worm's tick rate (speed setting, LLM drive) and the
  // render loop's ts cannot drive the character animation cadence.
  const now = typeof ctx.now === "function" ? ctx.now
    : () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  let lastNow = null;
  let clock = 0;
  /** blueprint id → built slot */
  const slots = new Map();
  /** blueprint id → { blueprint, resident } for the frame being rendered */
  const claimed = new Map();

  function ensureSlot(blueprint) {
    const existing = slots.get(blueprint.id);
    if (existing) return existing;

    const group = new THREE.Group();
    group.name = "cast-" + blueprint.id;
    group.visible = false;
    const base = new THREE.Group();
    group.add(base);

    const pal = blueprint.palette;
    // Low metalness + a touch of self-emission: there is no env map in the
    // night scenes, so the suit/white/gold must stay readable without one.
    const mats = {
      shell: new THREE.MeshStandardMaterial({
        color: pal.shell, emissive: pal.shell, emissiveIntensity: 0.35,
        roughness: 0.5, metalness: 0.05,
      }),
      trim: new THREE.MeshStandardMaterial({
        color: pal.trim, emissive: pal.trim, emissiveIntensity: 0.3,
        roughness: 0.55, metalness: 0.05,
      }),
      accent: new THREE.MeshStandardMaterial({
        color: pal.accent, emissive: pal.accent, emissiveIntensity: 1.4,
        roughness: 0.3, metalness: 0.05,
      }),
      gold: new THREE.MeshStandardMaterial({
        color: pal.gold || "#ffd23f", emissive: pal.gold || "#ffd23f", emissiveIntensity: 0.45,
        roughness: 0.4, metalness: 0.15,
      }),
    };

    /** @type {Map<string, any>} */
    const nodes = new Map();
    /** @type {Map<string, [number, number, number]>} */
    const pivots = new Map();
    for (const g of blueprint.groups) {
      const node = new THREE.Group();
      node.position.set(g.pivot[0], g.pivot[1], g.pivot[2]);
      (g.parent ? nodes.get(g.parent) || base : base).add(node);
      nodes.set(g.id, node);
      pivots.set(g.id, g.pivot);
    }

    const parts = [];
    for (const p of blueprint.parts) {
      const mesh = new THREE.Mesh(box, mats[p.tone] || mats.shell);
      mesh.scale.set(p.size[0], p.size[1], p.size[2]);
      mesh.position.set(p.offset[0], p.offset[1], p.offset[2]);
      if (p.rot) mesh.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
      mesh.castShadow = true;
      (nodes.get(p.group) || base).add(mesh);
      parts.push({ def: p, mesh });
    }
    scene.add(group);
    const slot = { blueprint, group, base, mats, nodes, pivots, parts, variationKey: "" };
    slots.set(blueprint.id, slot);
    return slot;
  }

  function applyVariation(slot, seed, residentId) {
    const key = seed + ":" + residentId;
    if (slot.variationKey !== key) {
      slot.variationKey = key;
      const variation = characterVariation(seed, residentId, slot.blueprint);
      slot.variation = variation;
      slot.base.scale.setScalar(variation.height);
      slot.mats.accent.color.set(variation.accent);
      slot.mats.accent.emissive.set(variation.accent);
      for (const part of slot.parts) {
        if (part.def.role !== "crest") continue;
        const [w, h, d] = part.def.size;
        const bottom = part.def.offset[1] - h / 2;
        part.mesh.scale.set(w, h * variation.crest, d);
        part.mesh.position.set(part.def.offset[0], bottom + (h * variation.crest) / 2, part.def.offset[2]);
      }
    }
    return slot.variation;
  }

  /**
   * True when this resident is drawn by a character rig instead of the shared
   * NPC box pool. Call once per resident per frame, before the box loop.
   * @param {any} resident
   */
  function claim(resident) {
    if (!resident || typeof resident.archetype !== "string") return false;
    const blueprint = characterBlueprintFor(game.env.theme, resident.archetype);
    if (!blueprint) return false;
    claimed.set(blueprint.id, { blueprint, resident });
    return true;
  }

  /** Position + animate every claimed character, hide the rest. Per frame. */
  function update() {
    const t = now();
    if (Number.isFinite(t)) {
      if (lastNow === null) lastNow = t;
      else if (t > lastNow) {
        clock += Math.min((t - lastNow) / 1000, MAX_STEP_S);
        lastNow = t;
      }
    }
    try {
      for (const slot of slots.values()) slot.group.visible = false;
      if (!claimed.size) return;
      const reduced = !!reducedMotion();
      const tSec = clock;
      const seed = game.residents && Number.isFinite(game.residents.seed) ? game.residents.seed : 0;

      for (const { blueprint, resident } of claimed.values()) {
        const slot = ensureSlot(blueprint);
        const variation = applyVariation(slot, seed, resident.id);
        const pose = castPose({
          state: resident.state, mood: resident.mood,
          dirIdx: resident.dirIdx, t: tSec + variation.spark, reducedMotion: reduced,
        });

        slot.group.visible = true;
        const scale = scaleFor ? scaleFor() : 1;
        const ground = groundAt ? groundAt(resident.pos.x, resident.pos.y) : GROUND_Y;
        slot.group.position.set(resident.pos.x - cx, ground + pose.lift * scale, resident.pos.y - cz);
        slot.group.scale.setScalar(scale);
        slot.group.rotation.y = pose.yaw;

        const body = slot.nodes.get("body");
        if (body) {
          const p = slot.pivots.get("body") || [0, 0, 0];
          body.position.y = p[1] + pose.bodyY;
          body.rotation.x = pose.bodyPitch;
        }
        const head = slot.nodes.get("head");
        if (head) { head.rotation.y = pose.headYaw; head.rotation.x = pose.headPitch; }
        const armL = slot.nodes.get("armL");
        if (armL) { armL.rotation.x = pose.armLX; armL.rotation.z = pose.armLZ; }
        const armR = slot.nodes.get("armR");
        if (armR) { armR.rotation.x = pose.armRX; armR.rotation.z = pose.armRZ; }
        const legL = slot.nodes.get("legL");
        if (legL) legL.rotation.x = pose.legLX;
        const legR = slot.nodes.get("legR");
        if (legR) legR.rotation.x = pose.legRX;
        slot.mats.accent.emissiveIntensity = 1.4 * pose.glow;
      }
    } finally {
      claimed.clear();
    }
  }

  function debug() {
    const live = [];
    for (const slot of slots.values()) {
      if (!slot.group.visible) continue;
      live.push({
        id: slot.blueprint.id,
        parts: slot.parts.length,
        x: +slot.group.position.x.toFixed(2),
        z: +slot.group.position.z.toFixed(2),
        yaw: +slot.group.rotation.y.toFixed(3),
        variationKey: slot.variationKey,
      });
    }
    return { slots: slots.size, clock: +clock.toFixed(3), live };
  }

  return { claim, update, debug };
}
