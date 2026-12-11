import type { CSSProperties } from 'react';
import type { LucideIcon } from 'lucide-react';

/** 圆角方形应用图标；有作者提供的图片时显示图片，否则用线条图形加两段底色占位。 */
export function AppIcon({
  glyph: Glyph,
  tint,
  image,
  size = 'home',
}: {
  glyph: LucideIcon;
  tint: readonly [string, string];
  image?: string | undefined;
  size?: 'home' | 'dock' | 'splash' | 'row';
}) {
  const style = { '--icon-from': tint[0], '--icon-to': tint[1] } as CSSProperties;
  return (
    <span aria-hidden="true" className="gc-icon" data-size={size} style={style}>
      {image ? (
        <img alt="" draggable={false} src={image} />
      ) : (
        <Glyph className="gc-icon-glyph" strokeWidth={1.75} />
      )}
    </span>
  );
}
