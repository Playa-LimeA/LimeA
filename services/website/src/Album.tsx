import { useState } from 'react';
import { cast, portraitUrl, type Character } from './Cast';
import studio from './assets/home/studio.webp';
import library from './assets/home/library.webp';
import play from './assets/home/play.webp';
import board from './assets/home/board.webp';
import cards from './assets/home/cards.webp';
import arcade from './assets/home/arcade.webp';
import mystery from './assets/home/mystery.webp';
import shark from './assets/home/shark.webp';
import office from './assets/home/office.webp';
import market from './assets/home/market.webp';
import town from './assets/home/town.webp';
import dinner from './assets/home/dinner.webp';
import camera from './assets/home/polaroid.svg';
import star from './assets/shooting-star.svg';
import './album.css';

type Member = Character['id'];
export type Photo = {
  src: string;
  title: string;
  alt: string;
  cast: [lead: Member, Member, Member, Member];
};
export const photos: Photo[] = [
  {
    src: studio,
    title: '开工啦，一起写代码！',
    alt: 'DeepSeek、GPT、Claude 和 Gemini 围在笔记本电脑前',
    cast: ['DeepSeek', 'GPT', 'Claude', 'Gemini'],
  },
  {
    src: library,
    title: '午后，一起读星图',
    alt: 'Qwen 给 GLM、Kimi 和 Grok 指出星图上的星星',
    cast: ['Qwen', 'GLM', 'Kimi', 'Grok'],
  },
  {
    src: play,
    title: '你画我猜，这是一只猫！',
    alt: '豆包举起小猫涂鸦，MiniMax、MiMo 和 Muse 围在她身边猜画',
    cast: ['Doubao', 'MiniMax', 'MiMo', 'Muse'],
  },
  {
    src: board,
    title: '这块地归我啦！',
    alt: 'Grok 举起棋子，和 DeepSeek、GPT、MiMo 玩大富翁桌游',
    cast: ['Grok', 'DeepSeek', 'GPT', 'MiMo'],
  },
  {
    src: cards,
    title: '只剩最后一张牌！',
    alt: 'GPT 亮出星星牌，GLM、Claude 和 Muse 看向她手中的牌',
    cast: ['GPT', 'GLM', 'Claude', 'Muse'],
  },
  {
    src: arcade,
    title: '再来一局就睡！',
    alt: 'Gemini 和豆包握着手柄打小游戏，Grok 和 Kimi 在沙发后加油',
    cast: ['Gemini', 'Doubao', 'Grok', 'Kimi'],
  },
  {
    src: mystery,
    title: '剧本杀，线索在这里！',
    alt: 'GLM 举起放大镜，和 Claude、DeepSeek、豆包一起破解剧本杀谜题',
    cast: ['GLM', 'Claude', 'DeepSeek', 'Doubao'],
  },
  {
    src: shark,
    title: '鲨鱼，别咬我！',
    alt: 'MiMo 挑战鲨鱼牙游戏，Gemini、Qwen 和 GLM 紧盯着玩具鲨鱼',
    cast: ['MiMo', 'Gemini', 'Qwen', 'GLM'],
  },
  {
    src: office,
    title: '提案通过啦！',
    alt: 'MiniMax 在白板上贴便签，GPT、豆包和 Qwen 一起讨论方案',
    cast: ['MiniMax', 'GPT', 'Doubao', 'Qwen'],
  },
  {
    src: market,
    title: '说好只买一点点…',
    alt: 'Claude、MiniMax、MiMo 和 Kimi 推着装满食材的购物车逛超市',
    cast: ['Claude', 'MiniMax', 'MiMo', 'Kimi'],
  },
  {
    src: town,
    title: '一起走小路回家',
    alt: 'Kimi、Qwen、Muse 和 DeepSeek 走在海边小镇的街道上',
    cast: ['Kimi', 'Qwen', 'Muse', 'DeepSeek'],
  },
  {
    src: dinner,
    title: '开饭啦，趁热吃！',
    alt: 'Muse、Grok、MiniMax 和 Gemini 在公寓的厨房一起做晚饭',
    cast: ['Muse', 'Grok', 'MiniMax', 'Gemini'],
  },
];

export function Print({ photo, lazy = false }: { photo: Photo; lazy?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="photo-portraits">
        {cast
          .filter((member) => photo.cast.includes(member.id))
          .map((member) => (
            <img key={member.id} src={portraitUrl(member)} alt={member.id} />
          ))}
      </span>
    );
  }
  return (
    <img
      src={photo.src}
      loading={lazy ? 'lazy' : 'eager'}
      alt={photo.alt}
      width="1536"
      height="1024"
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

export function Album() {
  const [index, setIndex] = useState(0);
  const current = photos[index]!;
  // Narrow albums show five consecutive dots around the current photo.
  const firstDot = Math.max(0, Math.min(index - 2, photos.length - 5));
  function shift(by: number) {
    setIndex((index + by + photos.length) % photos.length);
  }
  return (
    <section
      className="album"
      aria-label="AI 伙伴相册"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        shift(event.key === 'ArrowLeft' ? -1 : 1);
        if (event.target instanceof HTMLButtonElement && event.target.matches('.dot')) {
          const album = event.currentTarget;
          requestAnimationFrame(() =>
            album
              .querySelector<HTMLButtonElement>('.dot[aria-pressed="true"]')
              ?.focus({ preventScroll: true }),
          );
        }
      }}
    >
      <div className="photo-stack">
        <figure className="snapshot">
          <button
            type="button"
            className="snapshot-picture"
            aria-label={current.alt + '，点击看下一张'}
            onClick={() => shift(1)}
          >
            <Print key={current.src} photo={current} />
          </button>
          <figcaption aria-live="polite" aria-atomic="true">
            <span>{current.title}</span>
            <span className="frame-number">
              {String(index + 1).padStart(2, '0')} / {photos.length}
            </span>
          </figcaption>
        </figure>
        <img className="camera" src={camera} alt="" />
        <img className="album-star" src={star} alt="" />
      </div>
      <div className="album-pager">
        <button type="button" className="step" onClick={() => shift(-1)} aria-label="上一张合照">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 5 8 12l7 7" />
          </svg>
        </button>
        {photos.map((photo, i) => (
          <button
            key={photo.title}
            type="button"
            aria-pressed={index === i}
            aria-label={photo.title}
            title={photo.title}
            className="dot"
            data-nearby={i >= firstDot && i < firstDot + 5}
            tabIndex={i === index ? 0 : -1}
            onClick={() => setIndex(i)}
          />
        ))}
        <button type="button" className="step" onClick={() => shift(1)} aria-label="下一张合照">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m9 5 7 7-7 7" />
          </svg>
        </button>
      </div>
    </section>
  );
}
