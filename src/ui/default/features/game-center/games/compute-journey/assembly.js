import { power } from './card-ledger.js';

// Sound and geometry must agree on the first instant of contact, just
// before the rebound. Later layers may already be in flight at this time.
const start = 0.13,
  interval = 0.132,
  fall = 0.215,
  contact = 0.76;
const contacts = Array.from({ length: 4 }, (_, i) => start + i * interval + fall * contact);

// The workshop, camera and board share one clock. Let the ink reach the
// far corner of the rear plot before the first layer appears at 0.13.
export function constructionCue(kind, t) {
  const fresh = kind === 'build';
  const assembly = fresh ? Math.max(0, (t - 0.44) / 0.56) : t;
  const hit = (t - 0.235) / 0.125;
  const imprint = fresh && assembly < start;
  const phase = imprint
    ? hit < 0
      ? 'stamp'
      : 'ink'
    : [0.262, 0.394, 0.526, 0.7].filter((start) => assembly >= start).length;
  const landed = contacts.findLastIndex((at) => assembly >= at) + 1;
  return { t, assembly, hit, imprint, phase, landed };
}

// An answer can advance to the next seat or open a follow-up prompt. Observe
// the committing player's actual equipment and lots, even for company effects.
export function commitChoice(trip, index) {
  const { state, pending } = trip.game;
  const { me, built, lots } = state;
  const levels = lots.map((lot) => lot.level);
  const slot = pending.purpose === 'gear' ? pending.options[index]?.value : -1;
  const previous = me.gear[slot];
  const before = power(state, me);
  const next = trip.answer(index);
  const total = power(state, me);
  const owner = { name: me.name, before, total };
  if (slot >= 0 && state.installed && me.gear[slot] === pending.card) {
    return { next, change: { ...owner, kind: 'install', slot, previous, card: me.gear[slot] } };
  }
  // A relocation changes two levels but does not count as construction.
  if (state.built > built) {
    const index = lots.findIndex((lot, i) => lot.owner === me && lot.level > levels[i]);
    if (index >= 0) {
      const { id, level } = lots[index];
      return { next, change: { ...owner, kind: levels[index] ? 'upgrade' : 'build', id, level } };
    }
  }
  return { next };
}

// Each lot in the verified art packs has the same vertical seams. The meshes
// batch pieces by material, so split individual instances, not entire meshes.
// On an upgrade leave the shared plinth / first storey in place.
const seams = [
  null,
  [0.18, 0.285, 0.55, 0.69],
  [0.414, 0.72, 0.85, 0.974],
  [0.83, 1.14, 1.24, 1.32],
];
export function createAssembly(block, level) {
  const heights = seams[level];
  const batches = [];
  block.traverse((mesh) => {
    if (!mesh.isInstancedMesh) return;
    const attr = mesh.instanceMatrix;
    const original = attr.array.slice();
    const pieces = [];
    for (let offset = 0; offset < original.length; offset += 16) {
      const y = original[offset + 13];
      // Three status lamps belong to the street tile, not the server rack.
      if (Math.abs(y - 0.299) < 0.0001) continue;
      const layer = heights.findLastIndex((min) => y >= min);
      if (layer >= 0) pieces.push({ offset, layer });
    }
    if (pieces.length) batches.push({ attr, original, pieces });
  });

  // Rigid parts drop onto the previous storey, with a small damped rebound.
  function frame(t) {
    const lifts = heights.map((_, i) => {
      const u = (t - start - i * interval) / fall;
      if (u < 0) return null;
      if (u >= 1) return 0;
      if (u < contact) return (0.62 - i * 0.06) * (1 - (u / contact) ** 2);
      return 0.024 * Math.sin(((u - contact) / (1 - contact)) * Math.PI);
    });
    for (const { attr, original, pieces } of batches) {
      const a = attr.array;
      a.set(original);
      for (const { offset, layer } of pieces) {
        const lift = lifts[layer];
        if (lift === null) a.fill(0, offset, offset + 12);
        else a[offset + 13] += lift;
      }
      attr.needsUpdate = true;
    }
  }

  function finish() {
    for (const { attr, original } of batches) {
      attr.array.set(original);
      attr.needsUpdate = true;
    }
  }
  return { frame, finish };
}
