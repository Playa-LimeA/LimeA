import { BrandIcon, type BrandIconAppearance, type BrandIconAsset } from './brand-icon';
import { useScrapbookTheme } from '../theme/appearance-settings-context';
import { scrapbookModelIcons } from './scrapbook-model-icons';
import openai from '../assets/model-vendors/openai.svg?url';
import anthropic from '../assets/model-vendors/anthropic.svg?url';
import glm from '../assets/model-vendors/zai.svg?url';
import kimi from '../assets/model-vendors/kimi-color.svg?url';
import deepseek from '../assets/model-vendors/deepseek-color.svg?url';
import bytedance from '../assets/model-vendors/volcengine-color.svg?url';
import alibaba from '../assets/model-vendors/alibabacloud-color.svg?url';
import xiaomi from '../assets/model-vendors/xiaomimimo.svg?url';
import minimax from '../assets/model-vendors/minimax-color.svg?url';
import google from '../assets/model-vendors/gemini-color.svg?url';
import xai from '../assets/model-vendors/xai.svg?url';
import claude from '../assets/model-vendors/claude-color.svg?url';
import qwen from '../assets/model-vendors/qwen-color.svg?url';
import doubao from '../assets/model-vendors/doubao-color.svg?url';
import gemma from '../assets/model-vendors/gemma-color.svg?url';
import grok from '../assets/model-vendors/grok.svg?url';
import meta from '../assets/model-vendors/meta-color.svg?url';
import mistral from '../assets/model-vendors/mistral-color.svg?url';
import cohere from '../assets/model-vendors/cohere-color.svg?url';
import yi from '../assets/model-vendors/yi-color.svg?url';
import openrouter from '../assets/model-vendors/openrouter.svg?url';
import siliconflow from '../assets/model-vendors/siliconcloud-color.svg?url';
import aihubmix from '../assets/model-vendors/aihubmix-color.svg?url';
import ai302 from '../assets/model-vendors/ai302-color.svg?url';
import vercel from '../assets/model-vendors/vercel.svg?url';
import zenmux from '../assets/model-vendors/zenmux.svg?url';
import opencode from '../assets/model-vendors/opencode.svg?url';

const brandIcons: Record<string, BrandIconAsset> = {
  openai: { src: openai, monochrome: true },
  anthropic: { src: anthropic, monochrome: true },
  glm: { src: glm, monochrome: true },
  kimi: { src: kimi },
  deepseek: { src: deepseek },
  bytedance: { src: bytedance },
  alibaba: { src: alibaba },
  xiaomi: { src: xiaomi, monochrome: true },
  minimax: { src: minimax },
  google: { src: google },
  xai: { src: xai, monochrome: true },
  claude: { src: claude },
  qwen: { src: qwen },
  doubao: { src: doubao },
  gemma: { src: gemma },
  grok: { src: grok, monochrome: true },
  meta: { src: meta },
  mistral: { src: mistral },
  cohere: { src: cohere },
  yi: { src: yi },
  openrouter: { src: openrouter, monochrome: true },
  siliconflow: { src: siliconflow },
  aihubmix: { src: aihubmix },
  '302ai': { src: ai302 },
  vercel: { src: vercel, monochrome: true },
  zenmux: { src: zenmux, monochrome: true },
  'opencode-go': { src: opencode, monochrome: true },
};

export interface ModelVendorIconProps extends BrandIconAppearance {
  vendorId: string;
  iconUrl?: string | undefined;
}

export function ModelVendorIcon({ vendorId, iconUrl, ...appearance }: ModelVendorIconProps) {
  const scrapbook = useScrapbookTheme();
  const themed = scrapbook ? scrapbookModelIcons[vendorId] : undefined;
  return (
    <BrandIcon
      asset={iconUrl ? { src: iconUrl } : (themed ?? brandIcons[vendorId])}
      {...appearance}
    />
  );
}
