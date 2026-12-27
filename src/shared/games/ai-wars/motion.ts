import type { Hero, Seat } from './engine.ts';
import { duelRelease, motionRanges } from './motion-release.ts';
import { legacyRelease, legacyRanges } from './motion-v1.ts';

export const releases = [duelRelease, legacyRelease] as const;
export type Release = (typeof releases)[number];
export type Motion = Release | undefined;

// The artwork is directional. GPT has separate performances for the two seats.
export function rangesFor(pack: Motion, hero: Hero, seat: Seat) {
  if (pack?.label === 'V2') {
    if (hero === 'GPT' && seat === 0)
      return { idle: motionRanges.GPT.idle, skill: motionRanges.GPT.leftSkill };
    return motionRanges[hero];
  }
  if (pack?.label === 'V1' && (hero === 'GLM' || hero === 'DeepSeek')) return legacyRanges[hero];
}
