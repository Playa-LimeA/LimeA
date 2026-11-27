import type { CSSProperties } from 'react';

// Adapted from BoardUI SpinnerGlyph (MIT). See LICENSES/BoardUI-LICENSE.txt.
const BOX = 16;
const LINE = 2;

function Arc({
  width,
  blur,
  opacity,
  arc,
  lag,
}: {
  width: number;
  blur: number;
  opacity: number;
  arc: number;
  lag: number;
}) {
  const center = BOX / 2 - LINE / 2;
  const inner = center - width / 2;
  const outer = center + width / 2;
  const bleed = Math.max(0, outer + blur * 2 - BOX / 2);
  const ring = `radial-gradient(circle, transparent ${inner}px, #000 ${inner + 0.5}px, #000 ${outer - 0.5}px, transparent ${outer}px)`;
  const style: CSSProperties = {
    inset: -bleed,
    filter: blur > 0 ? `blur(${blur}px)` : undefined,
    opacity,
    rotate: `${-lag}deg`,
  };

  return (
    <span className="absolute" style={style}>
      <span
        className="absolute inset-0"
        style={{
          background: `conic-gradient(transparent ${360 - arc}deg, currentColor 360deg)`,
          maskImage: ring,
        }}
      />
    </span>
  );
}

/** BoardUI's 16 px decorative spinner. The surrounding activity row supplies the status text. */
export function BoardUiSpinnerGlyph() {
  return (
    <span
      aria-hidden="true"
      className="relative inline-flex shrink-0"
      style={{ width: BOX, height: BOX }}
    >
      <span
        className="absolute inset-0 rounded-full border-current opacity-15"
        style={{ borderWidth: LINE }}
      />
      <span className="boardui-spinner-orbit absolute inset-0">
        <Arc width={LINE * 4} blur={LINE * 1.6} opacity={0.32} arc={110} lag={22} />
        <Arc width={LINE * 2} blur={LINE * 0.6} opacity={0.6} arc={200} lag={9} />
        <Arc width={LINE} blur={0} opacity={1} arc={290} lag={0} />
        <span
          className="absolute top-0 left-1/2 rounded-full bg-current"
          style={{ width: LINE, height: LINE, translate: '-50% 0' }}
        />
      </span>
    </span>
  );
}
