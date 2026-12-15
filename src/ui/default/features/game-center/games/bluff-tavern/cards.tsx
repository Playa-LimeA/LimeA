import type { CSSProperties } from 'react';
import backArt from '../../../../assets/game-center/bluff-tavern/cards/back.webp';
import claudeArt from '../../../../assets/game-center/bluff-tavern/cards/claude.webp';
import deepseekArt from '../../../../assets/game-center/bluff-tavern/cards/deepseek.webp';
import geminiArt from '../../../../assets/game-center/bluff-tavern/cards/gemini.webp';
import gptArt from '../../../../assets/game-center/bluff-tavern/cards/gpt.webp';
import { FACE_NAMES, type Face } from './table-model';

export const FACE_ART: Record<Face, string> = {
  deepseek: deepseekArt,
  claude: claudeArt,
  gpt: gptArt,
  gemini: geminiArt,
};

export const BACK_ART = backArt;

/** 每位角色牌的主色，用于万用牌徽章、本轮牌告示等小处。 */
export const FACE_TINT: Record<Face, string> = {
  deepseek: '#3a63d8',
  claude: '#d9774a',
  gpt: '#1f9d7a',
  gemini: '#7a5be0',
};

/** 一张牌：face 为空时画牌背。尺寸由外层的 --card-w 决定，比例 3:4。 */
export function PlayingCard({
  face,
  className,
  style,
  wild,
}: {
  face: Face | null;
  className?: string;
  style?: CSSProperties;
  wild?: boolean;
}) {
  return (
    <span
      className={`bt-card${face ? '' : ' bt-card-back'}${className ? ` ${className}` : ''}`}
      data-wild={wild ? '' : undefined}
      style={style}
    >
      <img
        alt={face ? FACE_NAMES[face] : ''}
        draggable={false}
        src={face ? FACE_ART[face] : backArt}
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
        <PlayingCard className="bt-flip-front" face={face} />
        <PlayingCard className="bt-flip-back" face={null} />
      </span>
    </span>
  );
}
