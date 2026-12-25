// The pale swatches come from AI娘素材索引. The saturated inks identify
// players on the board independently of the seat and company brand.
type Swatch = { paper: string; ink: string };
const swatches: Record<string, Swatch> = {
  DeepSeek: { paper: '#dfedfc', ink: '#3777ea' },
  GPT: { paper: '#ede6fb', ink: '#9658d2' },
  Claude: { paper: '#ffe4d7', ink: '#f28138' },
  Gemini: { paper: '#e4e7ff', ink: '#5a60d7' },
  Grok: { paper: '#fff0c8', ink: '#e3a51a' },
  GLM: { paper: '#dbeeea', ink: '#128e72' },
  Kimi: { paper: '#fbe2ee', ink: '#db539e' },
  Qwen: { paper: '#e2ebff', ink: '#36589c' },
  MiniMax: { paper: '#ffdfdb', ink: '#ec5156' },
  Muse: { paper: '#dceef8', ink: '#109ebd' },
  MiMo: { paper: '#ffead3', ink: '#cf6321' },
  Doubao: { paper: '#e5e1ff', ink: '#7651ef' },
};

export function roleColors(name: string): Swatch {
  return swatches[name]!;
}
