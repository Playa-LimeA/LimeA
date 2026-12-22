import { useState } from 'react';
import { useWords } from '../../panels';
import './ad-slots.css';
import { picture } from '../../pack';

const assistant = picture('icons/assistant.svg');
const render = picture('internet/blibili/covers/cloud-render.webp');
const coast = picture('internet/blibili/covers/street.webp');

type Placement = 'home-feed' | 'detail-related' | 'detail-banner';
type Creative = { productId: string; image: string; product: string; headline: string };

// 仅用于站内排版。每个位置都可以独立撤下，不向视频目录添加投稿。
const samples: Partial<Record<Placement, (t: ReturnType<typeof useWords>) => Creative>> = {
  'home-feed': (t) => ({
    productId: 'cloud-render',
    image: render,
    product: t('bvRender'),
    headline: t('bvRenderOffer'),
  }),
  'detail-related': (t) => ({
    productId: 'meeting-assistant',
    image: assistant,
    product: t('bvAssistant'),
    headline: t('bvAssistantOffer'),
  }),
  'detail-banner': (t) => ({
    productId: 'baidu-maps',
    image: coast,
    product: t('bvMaps'),
    headline: t('bvMapsOffer'),
  }),
};

export function AdSlot({ slot }: { slot: Placement }) {
  const t = useWords();
  const ad = samples[slot]?.(t);
  const [failedImage, setFailedImage] = useState<string>();
  if (!ad || !ad.image || failedImage === ad.image) return null;

  return (
    <div className="bv-ad" data-ad-slot={slot} data-product={ad.productId}>
      <span className="bv-ad-art">
        <img src={ad.image} alt="" draggable={false} onError={() => setFailedImage(ad.image)} />
        <small>{t('bvAd')}</small>
      </span>
      {slot === 'home-feed' ? (
        <span className="bv-info">
          <span className="bv-title">{ad.headline}</span>
          <span className="bv-author">{ad.product}</span>
        </span>
      ) : (
        <span className="bv-ad-copy">
          <strong>{ad.product}</strong>
          <span>{ad.headline}</span>
        </span>
      )}
    </div>
  );
}
