import type { LucideIcon, LucideProps } from 'lucide-react';
import { useScrapbookTheme } from '../theme/appearance-settings-context';
import { scrapbookIcons } from './scrapbook-icons';

export type ScrapbookIconName = keyof typeof scrapbookIcons;
export type ScrapbookIconSpec = { name: ScrapbookIconName; fallback: LucideIcon };

type ScrapbookIconProps = Omit<LucideProps, 'name' | 'ref'> & {
  name: ScrapbookIconName;
  fallback?: LucideIcon | undefined;
};

/** 用图片隔离图标内部的样式和渐变标识，操作名称由外层按钮或文字提供。 */
export function ScrapbookIcon({ name, fallback: Icon, children, ...props }: ScrapbookIconProps) {
  const scrapbook = useScrapbookTheme();
  if (!scrapbook) return Icon ? <Icon aria-hidden="true" {...props} /> : children;
  const { className, size = 20, style } = props;
  return (
    <img
      alt=""
      aria-hidden="true"
      className={className ? `scrapbook-icon ${className}` : 'scrapbook-icon'}
      draggable={false}
      height={size}
      src={scrapbookIcons[name]}
      style={style}
      width={size}
    />
  );
}
