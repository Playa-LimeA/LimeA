import { useRef } from 'react';
import { useInView } from 'motion/react';
import { useProcessAnimation } from '../../theme/appearance-settings-context';
import type { ProcessAnimation } from '../../../../shared/contracts/appearance';
import { BoardUiSpinnerGlyph } from '../../components/ui/boardui-spinner-glyph';
import './process-activity-indicator.css';

const GRID_LAYOUT = [3, 4, 9, 2, 5, 8, 1, 6, 7];
const GRID_ROUTE = [1, 2, 3, 4, 5, 6, 7, 8, 9, 8, 7, 6, 5, 4, 3, 2];
const TRAIL_OPACITY = [1, 0.72, 0.46];
const IDLE_OPACITY = 0.21;

const gridFrames = GRID_ROUTE.map((head, index) => {
  const neck = GRID_ROUTE.at(index - 1);
  const last = GRID_ROUTE.at(index - 2);
  // During a turn the head revisits a lit cell. Carry the third distinct cell through the turn.
  return [head, neck, last === head ? GRID_ROUTE.at(index - 3) : last];
});

const gridCells = GRID_LAYOUT.map((cell) => {
  const opacities = gridFrames.map((frame) => TRAIL_OPACITY[frame.indexOf(cell)] ?? IDLE_OPACITY);
  return {
    cell,
    opacity: opacities[0],
    animationTimingFunction: `linear(${[...opacities, opacities[0]].join(', ')})`,
  };
});

/** `animation` 用于预览指定样式；省略时跟随外观设置。 */
export function ProcessActivityIndicator({
  active,
  animation: preview,
}: {
  active: boolean;
  animation?: ProcessAnimation;
}) {
  const configured = useProcessAnimation();
  const animation = preview ?? configured;
  const icon = useRef<HTMLSpanElement>(null);
  const inView = useInView(icon);

  return (
    <span
      ref={icon}
      aria-hidden="true"
      className="chat-activity-icon"
      data-animation={animation}
      data-animated={(active && inView) || undefined}
    >
      {animation === 'grid' && (
        <span className="chat-activity-grid">
          {gridCells.map(({ cell, opacity, animationTimingFunction }) => (
            <span
              className="chat-activity-grid-cell"
              key={cell}
              style={{ opacity, animationTimingFunction }}
            />
          ))}
        </span>
      )}
      {animation === 'mobius' && (
        <svg className="chat-activity-mobius" viewBox="0 0 24 24" fill="none">
          <path
            d="M6 16c5 0 7-8 12-8a4 4 0 0 1 0 8c-5 0-7-8-12-8a4 4 0 1 0 0 8Z"
            pathLength="100"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray="87 13"
          />
        </svg>
      )}
      {animation === 'ring' && <BoardUiSpinnerGlyph />}
    </span>
  );
}
