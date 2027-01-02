import { useLayoutEffect, useState } from 'react';
import { cast, portraitUrl } from './Cast';
import gifts from './assets/shop/gifts.svg';
import { products, type Frame, type Product } from './shopProducts';
import { ProductPage } from './ProductPage';
import { ProductStage, type PreviewProps } from './ProductStage';
import { ShopItemInfo } from './ShopItemInfo';
import { freeResources, FreeShelf, FreeResourcePage } from './FreeResources';
import './shop.css';

function ShopSign() {
  return (
    <div className="shop-sign">
      <div className="shop-keeper" aria-hidden="true">
        <img src={portraitUrl(cast[0])} alt="" />
        <span>欢迎光临！</span>
      </div>
      <div className="shop-heading">
        <h1>
          <span className="wordmark">LimeA</span> 小铺
        </h1>
        <p>
          做点小工具，<span>给桌面添点可爱。</span>
        </p>
      </div>
      <img className="shop-gifts" src={gifts} alt="" />
    </div>
  );
}

function ProductCard({ item, frame, select }: PreviewProps) {
  const href = '#' + item.path;
  return (
    <article className={'shop-card shop-' + item.kind} aria-label={item.name}>
      <ProductStage item={item} frame={frame} select={select} />
      <div className="shop-frames" role="group" aria-label={item.name + '预览'}>
        {item.frames
          .filter((option) => item.featured.includes(option.src))
          .map((option) => (
            <button
              key={option.src}
              type="button"
              aria-pressed={frame === option}
              onClick={() => select(option)}
            >
              {option.label}
            </button>
          ))}
        <a href={href + '/guide'}>
          {item.guide.label} <span aria-hidden="true">↗</span>
        </a>
      </div>
      <a href={href} className="shop-card-link">
        <ShopItemInfo item={item} />
      </a>
    </article>
  );
}

function initialFrame(item: Product, listing: boolean) {
  if (item.kind === 'cursor') {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return item.guide;
    if (!listing) return item.reel;
  }
  return item.frames[0];
}

export function Shop({ path, signedIn }: { path: string; signedIn: boolean }) {
  const current = products.find((item) => item.path === path);
  const resource = freeResources.find((item) => item.path === path);
  const listing = path === 'products';
  const title = listing
    ? 'LimeA 小铺'
    : (resource?.name ?? current?.name ?? '商品未找到') + ' · LimeA 小铺';
  // Returning to the shelf keeps the visitor's last preview for each item.
  const [frames, setFrames] = useState<Record<string, Frame>>({});

  function preview(item: Product) {
    // The portrait reel belongs on the detail page, not in the shelf's landscape preview.
    const key = listing && item.kind === 'cursor' ? item.path + '/card' : item.path;
    return {
      item,
      frame: frames[key] ?? initialFrame(item, listing),
      select: (frame: Frame) => setFrames((prev) => ({ ...prev, [key]: frame })),
    };
  }

  useLayoutEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);

  return (
    <div className="shop">
      <div className="shop-page">
        {listing ? (
          <>
            <ShopSign />
            <FreeShelf />
            <div className="shop-divider">
              <span>银狼系列</span>
              <span>付费作品 · 仅供预览</span>
            </div>
            <div className="shop-shelf">
              {products.map((item) => (
                <ProductCard key={item.path} {...preview(item)} />
              ))}
            </div>
          </>
        ) : resource ? (
          <FreeResourcePage key={resource.path} item={resource} />
        ) : current ? (
          <ProductPage key={current.path} {...preview(current)} signedIn={signedIn} />
        ) : (
          <div className="shop-missing">
            <h1>没找到这件商品</h1>
            <a href="#products">← 返回小铺</a>
          </div>
        )}
      </div>
    </div>
  );
}
