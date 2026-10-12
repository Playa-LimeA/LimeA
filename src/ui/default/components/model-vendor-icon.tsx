import type { CSSProperties } from 'react';
import { Box } from 'lucide-react';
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

const brandIcons: Record<string, { src: string; monochrome?: boolean }> = {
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
};

export interface ModelVendorIconProps {
  vendorId: string;
  size?: number | string;
  className?: string;
}

export function ModelVendorIcon({
  vendorId,
  size = 'var(--ui-icon-brand)',
  className,
}: ModelVendorIconProps) {
  const icon = brandIcons[vendorId];
  const style: CSSProperties = {
    display: 'inline-block',
    width: size,
    height: size,
    flexShrink: 0,
    verticalAlign: 'middle',
  };

  if (!icon)
    return (
      <Box aria-hidden="true" className={className} size={size} strokeWidth={1.6} style={style} />
    );

  // 外部 SVG 的 currentColor 不继承宿主颜色；使用原图轮廓作遮罩，让单色品牌适配现有主题。
  if (icon.monochrome) {
    const maskStyle: CSSProperties = {
      ...style,
      backgroundColor: 'currentColor',
      maskImage: `url("${icon.src}")`,
      maskPosition: 'center',
      maskRepeat: 'no-repeat',
      maskSize: 'contain',
      WebkitMaskImage: `url("${icon.src}")`,
      WebkitMaskPosition: 'center',
      WebkitMaskRepeat: 'no-repeat',
      WebkitMaskSize: 'contain',
    };
    return <span aria-hidden="true" className={className} style={maskStyle} />;
  }

  return (
    <img
      alt=""
      aria-hidden="true"
      className={className}
      draggable={false}
      src={icon.src}
      style={{ ...style, objectFit: 'contain' }}
    />
  );
}
