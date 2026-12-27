import type { Hero } from './engine.ts';

// The menu persists lower-case portrait keys. Keep the rules and card catalogue lazy.
export const roster = {
  deepseek: 'DeepSeek',
  gpt: 'GPT',
  glm: 'GLM',
  claude: 'Claude',
  qwen: 'Qwen',
  gemini: 'Gemini',
} as const satisfies Record<Lowercase<Hero>, Hero>;
export const duelists = Object.values(roster);
