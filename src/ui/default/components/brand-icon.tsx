import type { CSSProperties } from 'react';
import { Box } from 'lucide-react';

export interface BrandIconAsset {
  src: string;
  monochrome?: boolean;
}

export interface BrandIconAppearance {
  size?: number | string;
  className?: string;
}

export function BrandIcon({
  asset,
  size = 'var(--ui-icon-brand)',
  className,
}: BrandIconAppearance & { asset: BrandIconAsset | undefined }) {
  const style: CSSProperties = {
    display: 'inline-block',
    width: size,
    height: size,
    flexShrink: 0,
    verticalAlign: 'middle',
  };

  if (!asset)
    return (
      <Box aria-hidden="true" className={className} size={size} strokeWidth={1.6} style={style} />
    );

  // 外部 SVG 的 currentColor 不继承宿主颜色；用原图轮廓作遮罩以适配主题。
  if (asset.monochrome) {
    const maskStyle: CSSProperties = {
      ...style,
      backgroundColor: 'currentColor',
      maskImage: `url("${asset.src}")`,
      maskPosition: 'center',
      maskRepeat: 'no-repeat',
      maskSize: 'contain',
      WebkitMaskImage: `url("${asset.src}")`,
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
      src={asset.src}
      style={{ ...style, objectFit: 'contain' }}
    />
  );
}
