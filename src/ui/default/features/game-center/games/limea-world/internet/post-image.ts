import type { PostAssetId } from '../../../../../../../shared/games/limea-world/post-assets';
import { sanitizePostSvg } from '../../../../../../../shared/games/limea-world/post-svg';
import deepseek from './assets/deepseek.webp?url';
import claude from './assets/claude.webp?url';
import gpt from './assets/gpt.webp?url';
import gemini from './assets/gemini.webp?url';
import qwen from './assets/qwen.webp?url';
import desk from './forum/photos/maker-after.webp?url';
import train from './forum/photos/city-train.webp?url';
import camera from './notes/photos/camera.webp?url';
import keyboard from './notes/photos/keyboard.webp?url';
import city from './blibili/covers/live-street.webp?url';
import audio from './blibili/covers/live-audio.webp?url';

const pictures: Record<PostAssetId, string> = {
  deepseek,
  claude,
  gpt,
  gemini,
  qwen,
  desk,
  train,
  camera,
  keyboard,
  city,
  audio,
};

export function postImage(post: { assetId?: PostAssetId; svg?: string }): string | undefined {
  if (post.assetId && Object.hasOwn(pictures, post.assetId)) return pictures[post.assetId];
  const safe = post.svg && sanitizePostSvg(post.svg);
  return safe ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(safe) : undefined;
}
