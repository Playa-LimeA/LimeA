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

// 缺图要显式占位，否则短片和视频站会替换为与投稿无关的默认封面。
export const unavailable =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 144"><rect width="240" height="144" fill="#e8edf1"/><g stroke="#8293a4" stroke-width="3" fill="none"><rect x="98" y="55" width="44" height="34" rx="4"/><path d="m99 83 10-10 15 15m3-12 6-7 9 10M93 46l54 52"/></g></svg>',
  );

export function postImage(
  post: { assetId?: PostAssetId; svg?: string; libraryId?: string },
  published?: ReadonlyMap<string, string>,
): string | undefined {
  if (post.libraryId) return published?.get(post.libraryId) ?? unavailable;
  if (post.assetId && Object.hasOwn(pictures, post.assetId)) return pictures[post.assetId];
  const safe = post.svg && sanitizePostSvg(post.svg);
  return safe ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(safe) : undefined;
}
