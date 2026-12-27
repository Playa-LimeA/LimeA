import type { BrandIconAsset } from './brand-icon';
import openai from '../assets/scrapbook/providers/logo-gpt.svg?url';
import anthropic from '../assets/scrapbook/providers/logo-anthropic.svg?url';
import glm from '../assets/scrapbook/providers/logo-glm.svg?url';
import kimi from '../assets/scrapbook/providers/logo-kimi.svg?url';
import deepseek from '../assets/scrapbook/providers/logo-deepseek.svg?url';
import bytedance from '../assets/scrapbook/providers/logo-volcengine.svg?url';
import alibaba from '../assets/scrapbook/providers/logo-alibabacloud.svg?url';
import xiaomi from '../assets/scrapbook/providers/logo-mimo.svg?url';
import minimax from '../assets/scrapbook/providers/logo-minimax.svg?url';
import google from '../assets/scrapbook/providers/logo-gemini.svg?url';
import claude from '../assets/scrapbook/providers/logo-claude.svg?url';
import qwen from '../assets/scrapbook/providers/logo-qwen.svg?url';
import doubao from '../assets/scrapbook/providers/logo-doubao-seed.svg?url';
import gemma from '../assets/scrapbook/providers/logo-gemma.svg?url';
import grok from '../assets/scrapbook/providers/logo-grok.svg?url';
import meta from '../assets/scrapbook/providers/logo-meta.svg?url';
import mistral from '../assets/scrapbook/providers/logo-mistral.svg?url';
import cohere from '../assets/scrapbook/providers/logo-cohere.svg?url';
import yi from '../assets/scrapbook/providers/logo-yi.svg?url';

export const scrapbookModelIcons: Record<string, BrandIconAsset> = {
  openai: { src: openai },
  anthropic: { src: anthropic },
  glm: { src: glm },
  kimi: { src: kimi },
  deepseek: { src: deepseek },
  bytedance: { src: bytedance },
  alibaba: { src: alibaba },
  xiaomi: { src: xiaomi },
  minimax: { src: minimax },
  google: { src: google },
  claude: { src: claude },
  qwen: { src: qwen },
  doubao: { src: doubao },
  gemma: { src: gemma },
  grok: { src: grok },
  meta: { src: meta },
  mistral: { src: mistral },
  cohere: { src: cohere },
  yi: { src: yi },
};
