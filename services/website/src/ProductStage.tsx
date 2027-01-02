import { useState } from 'react';
import { type Frame, type Product } from './shopProducts';

export type PreviewProps = { item: Product; frame: Frame; select: (frame: Frame) => void };

export function ProductImage({ frame, onFailure }: { frame: Frame; onFailure?: () => void }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span role="status">图片暂时没加载出来</span>;
  return <img src={frame.src} alt={frame.alt} onError={onFailure ?? (() => setFailed(true))} />;
}

export function ProductStage({
  item,
  frame,
  select,
  enlarge,
}: PreviewProps & { enlarge?: () => void }) {
  const image = (
    <ProductImage
      key={frame.src}
      frame={frame}
      onFailure={frame.poster ? () => select(item.guide) : undefined}
    />
  );
  const poster = frame === item.guide || !!frame.poster;
  return (
    <div className="shop-stage">
      {enlarge ? (
        <button
          type="button"
          className="shop-scene"
          data-poster={poster}
          aria-haspopup="dialog"
          aria-label={'放大预览 · ' + frame.alt}
          onClick={enlarge}
        >
          {image}
        </button>
      ) : (
        <a
          className="shop-scene"
          data-poster={poster}
          href={'#' + item.path}
          aria-label={frame.alt + '。查看' + item.name + '详情'}
        >
          {image}
        </a>
      )}
      <span className="shop-tag">
        <img src={item.icon} alt="" />
        {item.category}
      </span>
      <svg className="shop-hearts" aria-hidden="true" viewBox="0 0 58 14">
        {[0, 21, 42].map((x) => (
          <path
            key={x}
            transform={'translate(' + x + ' 0)'}
            d="M0 3H2V1H6V3H8V1H12V3H14V8H12V10H10V12H8V14H6V12H4V10H2V8H0Z"
          />
        ))}
      </svg>
      {item.kind === 'cursor' && !enlarge && (
        <button
          type="button"
          className="shop-motion"
          onClick={() => select(frame === item.guide ? item.frames[0] : item.guide)}
        >
          {frame === item.guide ? '播放动图' : '静态图'}
        </button>
      )}
    </div>
  );
}
