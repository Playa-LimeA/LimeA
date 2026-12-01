import { useEffect, useRef, useState } from 'react';
import { Blocks } from 'lucide-react';
import type { PluginMarketApi, PluginMarketItem } from '../../../../shared/contracts/plugin-market';

/** 图标进入视口附近才向后台请求，避免一次性下载整页图标。 */
export function PluginMarketIcon({
  item,
  services,
}: {
  item: PluginMarketItem;
  services: Pick<PluginMarketApi, 'getPluginMarketIcon'>;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const target = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let active = true;
    const element = target.current;
    if (!element || !item.icon) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void services
          .getPluginMarketIcon({ id: item.id, sha256: item.sha256 })
          .then((value) => {
            if (active) setSrc(value);
          })
          .catch(() => {});
      },
      { rootMargin: '160px' },
    );
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [services, item.id, item.sha256, item.icon]);
  return (
    <span className="plugin-market-icon" ref={target}>
      {src ? <img src={src} alt="" /> : <Blocks aria-hidden="true" />}
    </span>
  );
}
