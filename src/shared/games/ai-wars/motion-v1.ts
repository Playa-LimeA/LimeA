// Published V1 directory. These offsets belong only to the original two-character pack.
export const legacyRelease = {
  file: 'AI-Wars-Duel-V1.limeaaw',
  label: 'V1',
  bytes: 37072342,
  sha256: '686996256e38ae032d4d57cdf6c67d4e53282bb65bf51cbab04d1a1d6af82796',
} as const;
export const legacyRanges = {
  DeepSeek: { idle: { offset: 0, length: 4821598 }, skill: { offset: 4821598, length: 5999037 } },
  GLM: {
    idle: { offset: 10820635, length: 17269662 },
    skill: { offset: 28090297, length: 8982045 },
  },
} as const;
