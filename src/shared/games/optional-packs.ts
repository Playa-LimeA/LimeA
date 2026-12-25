import { worldPack } from './limea-world/pack-lock.ts';

export const journeyRelease = {
  label: 'V22',
  mode: 'match',
  bytes: 14487941,
  expanded: 48344304,
  sha256: '8f57f3b6d26a5875433584f9511ae90a263ab5a47cd38d8a45c9e83dbcad1e8a',
  media: 216,
  music: { name: 'Saltwater_Afternoon.mp3', bytes: 4067541 },
} as const;

export const optionalPacks = {
  'compute-journey': {
    ...journeyRelease,
    file: 'Compute-Journey-Saltwater-V22.limeajourney',
  },
  'limea-world': {
    ...worldPack,
    file: `LimeA-World-${worldPack.version}.limeaworld`,
  },
} as const;
export type OptionalPack = keyof typeof optionalPacks;
