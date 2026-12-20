import { useEffect, useRef, useState } from 'react';
import { assetUrl, type AssetItem } from './asset-library';
import { unavailable } from './post-image';

// 图库滚动时仅为可见区域读取本机上传图。离开后释放内嵌地址，回收站也不常驻原图。
export function AssetImage({
  item,
  alt = '',
  lazy = false,
}: {
  item: AssetItem;
  alt?: string;
  lazy?: boolean;
}) {
  const ref = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(!lazy);
  const [url, setUrl] = useState<string>();
  const image = item.image;
  useEffect(() => {
    const element = ref.current;
    if (!element || !lazy || typeof image === 'string') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), {
      root: element.closest('.wa-browser'),
      rootMargin: '160px',
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [lazy, image]);
  useEffect(() => {
    if (typeof image === 'string') return;
    if (!visible) {
      setUrl(undefined);
      return;
    }
    let active = true;
    void assetUrl(image)
      .catch(() => unavailable)
      .then((value) => {
        if (active) setUrl(value);
      });
    return () => {
      active = false;
    };
  }, [visible, image]);
  return (
    <img ref={ref} src={typeof image === 'string' ? image : url} alt={alt} draggable={false} />
  );
}
