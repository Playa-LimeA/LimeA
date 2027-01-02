import { useState } from 'react';
import { cast, portraitUrl, type Character } from './Cast';
import { ShopItemInfo } from './ShopItemInfo';
import { IconGallery } from './IconGallery';
import github from './assets/home/logo-github.svg';
import town from './assets/home/town.webp';
import library from './assets/home/library.webp';
import board from './assets/home/board.webp';
import soda from './assets/features/lemon-soda.svg';
import letter from './assets/features/love-letter.svg';
import camera from './assets/home/polaroid.svg';
import star from './assets/shooting-star.svg';
import game from './assets/home/game-center.svg';
import cake from './assets/shop/icons/strawberry-cake.svg';
import cassette from './assets/shop/icons/cassette.svg';
import coffee from './assets/shop/icons/iced-coffee.svg';
import movie from './assets/shop/icons/clapperboard.svg';
import calendar from './assets/shop/icons/calendar.svg';
import dice from './assets/shop/icons/dice.svg';
import like from './assets/shop/icons/like-message.svg';
import bell from './assets/shop/icons/notifications.svg';
import palette from './assets/shop/icons/palette.svg';
import saved from './assets/shop/icons/saved.svg';
import send from './assets/shop/icons/send-message.svg';
import './free-resources.css';

function Portraits({ people }: { people: Character[] }) {
  return (
    <div className="resource-portraits">
      {people.map((person) => (
        <img key={person.id} src={portraitUrl(person)} alt={person.id} />
      ))}
    </div>
  );
}

function Journal({ photo, sticker, title }: { photo: string; sticker: string; title: string }) {
  return (
    <div className="journal-print">
      <div>
        <img src={photo} alt="" />
        <span>{title}</span>
      </div>
      <img src={sticker} alt="" />
    </div>
  );
}

function IconSheet({ icons, label }: { icons: string[]; label: string }) {
  return (
    <div className="icon-print" role="img" aria-label={label}>
      {icons.map((icon) => (
        <img key={icon} src={icon} alt="" />
      ))}
    </div>
  );
}

export const freeResources = [
  {
    path: 'products/anime-chibi-head-icons',
    kind: 'avatars',
    name: 'Q 版头像 Skill',
    priceLabel: '免费',
    category: 'Codex Skill',
    intro: '把角色画成分层 SVG 头像',
    description:
      '给 Codex 一张角色参考图，从发型、眼睛到小发饰，逐层画成透明背景的 SVG 头像。附 9 枚头像参考，可以对照检查缩小后的细节。',
    icon: portraitUrl(cast[1]),
    github: 'https://github.com/Playa-LimeA/anime-chibi-head-icons',
    command: 'npx anime-chibi-head-icons@latest',
    samples: [
      { label: '第一组', art: <Portraits people={[cast[0], cast[1], cast[2]]} /> },
      { label: '第二组', art: <Portraits people={[cast[3], cast[4], cast[5]]} /> },
      { label: '第三组', art: <Portraits people={[cast[6], cast[7], cast[8]]} /> },
    ],
  },
  {
    path: 'products/scrapbook-ui',
    kind: 'journal',
    name: '手账风 UI Skill',
    priceLabel: '免费',
    category: 'Codex Skill',
    intro: '用纸张、胶带和贴纸做网页',
    description:
      '让 Codex 帮你做一本可以逛的手账。从贴纸字标、彩色导航到贴着胶带的照片，附带可复用的图标和排版示例，适合做个人博客和项目主页。',
    icon: camera,
    github: 'https://github.com/Playa-LimeA/scrapbook-ui',
    command: 'npx scrapbook-ui@latest',
    samples: [
      { label: '小镇日记', art: <Journal photo={town} sticker={soda} title="沿着海边走走" /> },
      { label: '读书笔记', art: <Journal photo={library} sticker={coffee} title="午后的星图" /> },
      { label: '游戏手账', art: <Journal photo={board} sticker={dice} title="轮到我掷骰子啦！" /> },
    ],
  },
  {
    path: 'products/scrapbook-icons',
    kind: 'icons',
    name: '手账图标库',
    priceLabel: '开源分享',
    category: 'npm · MIT',
    intro: '234 枚 SVG，支持 React 组件',
    description:
      '把柠檬汽水贴进日记，给发送按钮装一架纸飞机。Scrapbook Icons 收录了 234 枚 SVG 图形，可以直接用原图，也可以从 scrapbook-icons/react 引入组件。',
    icon: palette,
    github: 'https://github.com/Playa-LimeA/Scrapbook-Icons',
    npm: 'https://www.npmjs.com/package/scrapbook-icons',
    command: 'npm install scrapbook-icons',
    samples: [
      {
        label: '手账贴纸',
        art: (
          <IconSheet
            icons={[soda, letter, cake, cassette, movie, coffee, star, camera]}
            label="汽水、信封、蛋糕、磁带、场记板、咖啡、星星和拍立得"
          />
        ),
      },
      {
        label: '界面图标',
        art: (
          <IconSheet
            icons={[game, palette, calendar, like, send, dice, saved, bell]}
            label="游戏、配色、日历、点赞、发送、骰子、收藏和通知"
          />
        ),
      },
    ],
  },
] as const;

type Resource = (typeof freeResources)[number];

export function FreeShelf() {
  return (
    <>
      <div className="shop-divider">
        <span>免费分享</span>
        <span>Skill 与图标库</span>
      </div>
      <div className="resource-shelf">
        {freeResources.map((item) => (
          <article
            className={'shop-card resource-' + item.kind}
            aria-label={item.name}
            key={item.path}
          >
            <a href={'#' + item.path} className="shop-card-link">
              <div className="resource-art" aria-hidden="true">
                {item.samples[0].art}
              </div>
              <ShopItemInfo item={item} />
            </a>
          </article>
        ))}
      </div>
    </>
  );
}

function InstallCommand({ command }: { command: string }) {
  const [status, setStatus] = useState('复制命令');
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setStatus('已复制');
    } catch {
      setStatus('请手动复制');
    }
  }
  return (
    <div className="resource-install">
      <p>在项目目录下运行</p>
      <div>
        <code>{command}</code>
        <button type="button" onClick={copy} aria-live="polite">
          {status}
        </button>
      </div>
    </div>
  );
}

export function FreeResourcePage({ item }: { item: Resource }) {
  const [sample, setSample] = useState<Resource['samples'][number]>(item.samples[0]);
  const next = freeResources[(freeResources.indexOf(item) + 1) % freeResources.length];
  const galleryId = item.kind === 'icons' ? item.path + '/guide' : null;
  return (
    <article className={'product-page resource-page resource-' + item.kind}>
      <nav className="product-links" aria-label="商品导航">
        <a href="#products">
          <span aria-hidden="true">←</span> 返回小铺
        </a>
        {next && (
          <a href={'#' + next.path}>
            <img src={next.icon} alt="" />
            {next.name} <span aria-hidden="true">→</span>
          </a>
        )}
      </nav>
      <div className="product-hero">
        <div className="product-title">
          <p>{item.category}</p>
          <strong className="shop-price">{item.priceLabel}</strong>
          <h1>{item.name}</h1>
          <p>{item.description}</p>
        </div>
        <div className="product-print shop-card">
          <div className="resource-art" aria-live="polite">
            {sample.art}
          </div>
          <div className="shop-frames" role="group" aria-label={item.name + '预览'}>
            {item.samples.map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={sample === option}
                onClick={() => setSample(option)}
              >
                {option.label}
              </button>
            ))}
            {galleryId && <a href={'#' + galleryId}>全部图标 ↓</a>}
          </div>
        </div>
        <div className="resource-access">
          <InstallCommand command={item.command} />
          <div className="resource-links">
            {'npm' in item && (
              <a href={item.npm} target="_blank" rel="noreferrer">
                在 npm 查看 ↗
              </a>
            )}
            <a href={item.github} target="_blank" rel="noreferrer">
              <img src={github} alt="" />
              GitHub 仓库 ↗
            </a>
          </div>
        </div>
      </div>
      {galleryId && <IconGallery id={galleryId} />}
    </article>
  );
}
