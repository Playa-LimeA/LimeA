import type { CSSProperties } from 'react';
import { FACE_NAMES, type Face } from './table-model';

/**
 * 牌面和牌背各有 120、180、270、400、600 像素宽的 5 个版本（3:4），由原图用 Lanczos 预先缩好。
 * 浏览器实时把大图缩到很小时只取附近几个像素，细线和小字会糊；所以按每处的显示宽度
 * 用 srcset 让浏览器挑最接近的一张，高分屏自动用大一号的。
 */
const ART = import.meta.glob<string>('../../../../assets/game-center/bluff-tavern/cards/*.webp', {
  eager: true,
  import: 'default',
  query: '?url',
});

const WIDTHS = [120, 180, 270, 400, 600] as const;

function srcSetOf(name: Face | 'back'): { src: string; srcSet: string } {
  const entries = WIDTHS.map((width) => {
    const url = ART[`../../../../assets/game-center/bluff-tavern/cards/${name}-${width}.webp`];
    if (!url) throw new Error(`missing card art ${name}-${width}`);
    return { width, url };
  });
  return {
    src: entries.at(-1)!.url,
    srcSet: entries.map((entry) => `${entry.url} ${entry.width}w`).join(', '),
  };
}

const SOURCES: Record<Face | 'back', { src: string; srcSet: string }> = {
  deepseek: srcSetOf('deepseek'),
  claude: srcSetOf('claude'),
  gpt: srcSetOf('gpt'),
  gemini: srcSetOf('gemini'),
  back: srcSetOf('back'),
};

/** 每位角色牌的主色，用于万用牌徽章、本轮牌告示等小处。 */
export const FACE_TINT: Record<Face, string> = {
  deepseek: '#3a63d8',
  claude: '#d9774a',
  gpt: '#1f9d7a',
  gemini: '#7a5be0',
};

/**
 * 一张牌：face 为空时画牌背。尺寸由外层的 --card-w 决定，比例 3:4。
 * displayWidth 是这处显示的最大宽度（CSS 像素），用来挑合适的图；和 --card-w 的上限保持一致。
 */
export function PlayingCard({
  face,
  displayWidth,
  className,
  style,
  wild,
}: {
  face: Face | null;
  displayWidth: number;
  className?: string;
  style?: CSSProperties;
  wild?: boolean;
}) {
  const source = SOURCES[face ?? 'back'];
  return (
    <span
      className={`bt-card${face ? '' : ' bt-card-back'}${className ? ` ${className}` : ''}`}
      data-wild={wild ? '' : undefined}
      style={style}
    >
      <img
        alt={face ? FACE_NAMES[face] : ''}
        decoding="async"
        draggable={false}
        sizes={`${displayWidth}px`}
        src={source.src}
        srcSet={source.srcSet}
      />
    </span>
  );
}

/** 可翻面的牌：flipped 为真时显示正面。 */
export function FlipCard({
  face,
  flipped,
  verdict,
  style,
}: {
  face: Face;
  flipped: boolean;
  verdict?: 'true' | 'false' | undefined;
  style?: CSSProperties;
}) {
  return (
    <span
      className="bt-flip"
      data-flipped={flipped ? '' : undefined}
      data-verdict={verdict}
      style={style}
    >
      <span className="bt-flip-inner">
        <PlayingCard className="bt-flip-front" displayWidth={150} face={face} />
        <PlayingCard className="bt-flip-back" displayWidth={150} face={null} />
      </span>
    </span>
  );
}
