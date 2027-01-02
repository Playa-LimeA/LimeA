import { useLayoutEffect, useRef, useState } from 'react';
import { ImageViewer } from './ImageViewer';
import { ProductImage, ProductStage, type PreviewProps } from './ProductStage';
import { products, type Frame, type Product } from './shopProducts';
import './product-page.css';

function PreviewViewer({ item, shot, close }: { item: Product; shot: Frame; close: () => void }) {
  const viewer = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const dialog = viewer.current!;
    dialog.addEventListener('close', close);
    dialog.showModal();
    return () => dialog.removeEventListener('close', close);
  }, [close]);
  return (
    <ImageViewer
      viewer={viewer}
      title={item.name}
      kind={shot.label}
      shot={shot}
      source={item.tool}
      failed={failed}
      onError={() => setFailed(true)}
    >
      <span>{shot.label}</span>
    </ImageViewer>
  );
}

export function ProductPage({
  item,
  frame,
  select,
  signedIn,
}: PreviewProps & { signedIn: boolean }) {
  const [zoom, setZoom] = useState<Frame | null>(null);
  const next = products[(products.indexOf(item) + 1) % products.length];
  const guideId = item.path + '/guide';
  const previews = item.kind === 'cursor' ? [item.reel, item.guide, ...item.frames] : item.frames;
  const index = previews.findIndex((option) => option === frame);
  const total = previews.length;

  function step(direction: number) {
    select(previews[(index + direction + total) % total]!);
  }

  return (
    <article className={'product-page shop-' + item.kind}>
      <nav className="product-links" aria-label="商品导航">
        <a href="#products">
          <span aria-hidden="true">←</span> 返回小铺
        </a>
        {next && next !== item && (
          <a href={'#' + next.path}>
            <img src={next.icon} alt="" />
            {next.name} <span aria-hidden="true">→</span>
          </a>
        )}
      </nav>

      <div className="product-hero">
        <div className="product-title">
          <p>Windows · 仅供预览</p>
          <strong className="shop-price">{item.priceLabel}</strong>
          <h1>{item.name}</h1>
          <p>{item.description}</p>
        </div>
        <div className="product-print shop-card">
          <ProductStage item={item} frame={frame} select={select} enlarge={() => setZoom(frame)} />
          <div className="frame-caption">
            <button type="button" aria-label="上一张预览" onClick={() => step(-1)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m14 5-7 7 7 7" />
              </svg>
            </button>
            <span aria-live="polite" aria-atomic="true">
              {frame.label}
              {index >= 0 && (
                <small>
                  {String(index + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
                </small>
              )}
            </span>
            <button type="button" aria-label="下一张预览" onClick={() => step(1)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m10 5 7 7-7 7" />
              </svg>
            </button>
          </div>
        </div>
        <div className="product-picker" role="group" aria-label={item.name + '预览'}>
          {previews.map((option) => (
            <button
              type="button"
              key={option.src}
              aria-pressed={frame === option}
              onClick={() => select(option)}
            >
              {option === item.guide ? '静态图鉴' : option.label}
            </button>
          ))}
          <a href={'#' + guideId}>
            {item.kind === 'cursor' ? '查看 17 款指针和使用说明' : '管理工具与使用说明'} ↓
          </a>
        </div>
      </div>

      <section className="product-guide" id={guideId} tabIndex={-1} aria-labelledby="guide-title">
        <div className="shop-divider">
          <h2 id="guide-title">{item.guide.label}</h2>
          <a href={'#' + item.path}>回到预览 ↑</a>
        </div>
        <div className="guide-layout">
          <button
            type="button"
            className="guide-image"
            aria-haspopup="dialog"
            onClick={() => setZoom(item.guide)}
          >
            <ProductImage frame={item.guide} />
            <span>{item.kind === 'cursor' ? '放大指针图鉴' : '放大 PetDock 实机截图'} ↗</span>
          </button>
          <div className="guide-paper">
            <h3>用 {item.tool} 打开</h3>
            <ol>
              {item.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <details>
              <summary>购买流程预览</summary>
              <ol>
                <li>{signedIn ? '确认当前 LimeA 账号。' : '登录 LimeA 账号。'}</li>
                <li>前往第三方支付平台付款。</li>
                <li>回到「我的资源」领取 {item.format} 文件和激活码。</li>
              </ol>
            </details>
            <p>小铺预览期间暂不开放购买。</p>
          </div>
        </div>
      </section>
      {zoom && <PreviewViewer item={item} shot={zoom} close={() => setZoom(null)} />}
    </article>
  );
}
