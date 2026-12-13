/** 可序列化的随机数（mulberry32）。状态只是一个 32 位整数，存进对局快照即可复现。 */
export interface RngState {
  seed: number;
}

export function createRng(seed: number): RngState {
  return { seed: seed >>> 0 };
}

/** 返回 [0, 1) 的随机数，并原地推进状态。 */
export function nextRandom(state: RngState): number {
  state.seed = (state.seed + 0x6d2b79f5) >>> 0;
  let t = state.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function randomInt(state: RngState, min: number, max: number): number {
  return min + Math.floor(nextRandom(state) * (max - min + 1));
}

export function randomBetween(state: RngState, min: number, max: number): number {
  return min + nextRandom(state) * (max - min);
}

export function shuffle<T>(state: RngState, items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = randomInt(state, 0, i);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}
