import { useState } from 'react';
import { cast, portraitUrl, type Character } from './Cast';
import { photos, Print, type Photo } from './Album';
import { FeatureStory } from './FeatureStory';
import { ProviderAlbum } from './ProviderAlbum';
import { GameShelf } from './GameShelf';
import { project } from './site';
import spark from './assets/home/twinkles.svg';
import tape from './assets/home/lavender.svg';
import camera from './assets/home/polaroid.svg';
import picture from './assets/home/read-image.svg';
import speech from './assets/features/comment.svg';
import book from './assets/home/library.svg';
import shop from './assets/home/character-market.svg';
import './chapters.css';

const playPhoto = photos.find((photo) => photo.cast[0] === 'Doubao')!;

function Scene({ photo }: { photo: Photo }) {
  return (
    <figure className="scene">
      <div className="scene-img">
        <Print key={photo.src} photo={photo} lazy />
      </div>
      <img className="scene-tape" src={tape} alt="" />
      <img className="scene-sticker" src={camera} alt="" />
      <figcaption>{photo.title}</figcaption>
    </figure>
  );
}
function More({ href, children }: { href: string; children: string }) {
  return (
    <a className="more" href={href} target="_blank" rel="noreferrer">
      {children}
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 12h17m-6-6 6 6-6 6" />
      </svg>
    </a>
  );
}
export function Chapters({ initial }: { initial: Character }) {
  const [friend, pick] = useState(initial);
  const selected =
    photos.findLast(
      (p) =>
        p !== playPhoto &&
        p.cast[0] !== 'Kimi' &&
        p.cast[0] !== friend.id &&
        p.cast.includes(friend.id),
    ) ?? photos[0]!;
  return (
    <>
      <FeatureStory />
      <section id="friends" className="chapter" aria-labelledby="friends-title" tabIndex={-1}>
        <div className="gang" role="group" aria-label="选择伙伴">
          {cast.map((c) => (
            <button
              key={c.id}
              title={c.id}
              aria-label={c.id}
              aria-pressed={friend === c}
              onClick={() => pick(c)}
            >
              <img alt="" src={portraitUrl(c)} />
            </button>
          ))}
        </div>
        <div className="spread">
          <div className="words">
            <div className="tag">认识伙伴</div>
            <h2 id="friends-title">
              今天，想<em>和谁</em>一起？
              <img alt="" src={spark} />
            </h2>
            <div className="say" aria-live="polite">
              <strong style={{ borderColor: friend.color }}>{friend.id}</strong>
              {friend.line}
            </div>
            <p>
              在「角色管理」里，你可以亲手定制角色。
              <br />
              导出 <strong>.limea</strong> 角色卡，朋友导入就能用。
            </p>
            <dl className="card-contents">
              <dt>
                <img src={picture} alt="" />
                形象
              </dt>
              <dd>挑选头像、封面和生图参考图</dd>
              <dt>
                <img src={speech} alt="" />
                人设
              </dt>
              <dd>写下性格，用对话示例展示语气</dd>
              <dt>
                <img src={book} alt="" />
                世界书
              </dt>
              <dd>聊到关键词时，带出相关的故事</dd>
            </dl>
            <div className="friend-links">
              <a
                className="character-shop"
                href={project.characters}
                target="_blank"
                rel="noreferrer"
              >
                <img src={shop} alt="" />
                逛逛角色商店
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 19 19 5M6 5h13v13" />
                </svg>
              </a>
              <More href={project.characterFormat}>角色卡格式说明</More>
            </div>
          </div>
          <Scene photo={selected} />
        </div>
      </section>
      <ProviderAlbum />
      <GameShelf>
        <More href={project.releases}>下载 LimeA Windows 版</More>
      </GameShelf>
    </>
  );
}
