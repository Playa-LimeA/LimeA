import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { DrawingSegment } from '../../../../../../../shared/games/draw-guess/view';
import { drawSegments } from '../stroke-player';

/**
 * 把一幅画按时间线画到 800 × 600 的画布上。seconds 省略时直接画完整幅，
 * 走查回放时由调用方按倍速传入当前秒数。
 */
export function Picture({
  segments,
  seconds = Infinity,
  label,
}: {
  segments: readonly DrawingSegment[];
  seconds?: number;
  label?: string;
}) {
  const { t } = useTranslation('shell');
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    drawSegments(context, segments, seconds);
  }, [seconds, segments]);
  return (
    <canvas
      aria-label={label ?? t('gameCenter.drawGuess.canvasLabel')}
      height={600}
      ref={canvas}
      width={800}
    />
  );
}
