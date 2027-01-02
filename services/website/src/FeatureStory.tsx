import { useEffect, useRef, useState } from 'react';
import { photos, Print } from './Album';
import { ImageViewer } from './ImageViewer';
import type { Character } from './Cast';
import { project } from './site';
import chatIcon from './assets/features/comment.svg';
import learnIcon from './assets/home/library.svg';
import workIcon from './assets/home/workspace.svg';
import teamIcon from './assets/features/company.svg';
import trail from './assets/features/shooting-star-trail.svg';
import spark from './assets/home/twinkles.svg';
import letter from './assets/features/love-letter.svg';
import star from './assets/shooting-star.svg';
import paper from './assets/features/checked-paper.svg';
import soda from './assets/features/lemon-soda.svg';
import town from './assets/features/town.png';
import map from './assets/features/map.png';
import chat from './assets/features/chat.png';
import quiz from './assets/features/quiz.png';
import result from './assets/features/result.png';
import review from './assets/features/review.png';
import office from './assets/features/office.png';
import group from './assets/features/group.png';
import mention from './assets/features/mention.png';
import './feature-story.css';

type Shot = { src: string; label: string; alt: string; plugin?: string };
type Mode = {
  name: string;
  label: string;
  icon: string;
  lead: Character['id'];
  sticker: string;
  caption: string;
  copy: string;
  shots: Shot[];
};

const work: Mode = {
  name: 'Work',
  label: '工作',
  icon: workIcon,
  lead: 'DeepSeek',
  sticker: paper,
  caption: '早上八点，哪来的星星？',
  copy: '报名页把晚上八点写成了早上。请她找到写错的那行代码，再打开审查面板，逐行核对改动。',
  shots: [
    { src: review, label: '代码审查', alt: '工作区的代码对比中，邀请函的小时数从 8 改成了 20' },
  ],
};

const modes: Mode[] = [
  {
    name: 'Chat',
    label: '聊天',
    icon: chatIcon,
    lead: 'Kimi',
    sticker: letter,
    caption: '今晚八点，河边草坪见！',
    copy: '你说上回坐草地有点冷，鲸鲸就多带了条毯子。装上「陪伴小镇」插件，还能去她家看看。',
    shots: [
      {
        src: town,
        label: '鲸鲸的家',
        alt: '一边和鲸鲸约好碰头的时间，一边看她在客厅看电视',
        plugin: '陪伴小镇',
      },
      {
        src: map,
        label: '小镇地图',
        alt: '聊天旁展开小镇地图，河岸步道就在家门口',
        plugin: '陪伴小镇',
      },
      { src: chat, label: '聊天记录', alt: '鲸鲸提议一起去河边看星星，还要带上毯子和热可可' },
    ],
  },
  {
    name: 'Learn',
    label: '学习',
    icon: learnIcon,
    lead: 'Qwen',
    sticker: star,
    caption: '星图上，哪颗星最亮？',
    copy: '请千问大小姐讲讲星图上的圆点和虚线，再出道题考考你。看完批改，没懂的地方接着问。',
    shots: [
      { src: quiz, label: '随堂抽查', alt: '千问讲解星图图例，接着出题请你找出最亮的一颗星' },
      {
        src: result,
        label: '查看批改',
        alt: '提交答案后，千问给出判断和解析，说明星图用圆点大小标记亮度',
      },
    ],
  },
  work,
  {
    name: 'Team',
    label: '团队',
    icon: teamIcon,
    lead: 'MiniMax',
    sticker: soda,
    caption: '谁带星图？谁带热可可？',
    copy: '在群里请全员回复，也能点名让 Kimi 准备星图。装上「团队办公室」插件，看看大家坐在哪儿。',
    shots: [
      {
        src: office,
        label: '办公室',
        alt: '观星筹备组正在讨论分工，右侧是六位成员的三维办公室',
        plugin: '团队办公室',
      },
      { src: group, label: '全员回复', alt: '千问、Grok、Kimi 和 Claude 依次商量拍照和准备物品' },
      { src: mention, label: '群里点名', alt: '在群里点名 Kimi，请她在星图上标注时间和集合地点' },
    ],
  },
];

function Capture({ shots }: { shots: Shot[] }) {
  const [shot, select] = useState(shots[0]!);
  const [failed, setFailed] = useState(false);
  const viewer = useRef<HTMLDialogElement>(null);

  function choose(next: Shot) {
    select(next);
    setFailed(false);
  }

  const steps =
    shots.length === 1 ? (
      <span className="single-shot">{shot.label}</span>
    ) : (
      <div className="shot-steps" role="group" aria-label="切换实机截图">
        {shots.map((item) => (
          <button
            type="button"
            key={item.src}
            aria-pressed={item === shot}
            onClick={() => choose(item)}
          >
            {item.label}
          </button>
        ))}
      </div>
    );

  return (
    <div className="capture">
      {failed ? (
        <div className="shot-fallback">
          <p role="status">截图暂时没加载出来</p>
          <button type="button" onClick={() => setFailed(false)}>
            重新加载
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="shot-open"
          onClick={() => viewer.current?.showModal()}
          aria-label={'放大实机截图，' + shot.alt}
          aria-haspopup="dialog"
        >
          <img
            key={shot.src}
            src={shot.src}
            loading="lazy"
            alt={shot.alt}
            onError={() => setFailed(true)}
          />
        </button>
      )}
      <div className="shot-bar">
        {steps}
        {!failed && (
          <button
            type="button"
            className="shot-loupe"
            aria-label="放大实机截图"
            aria-haspopup="dialog"
            onClick={() => viewer.current?.showModal()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10" cy="10" r="7" />
              <path d="m15 15 6 6M7 10h6M10 7v6" />
            </svg>
            <span>实机截图</span>
          </button>
        )}
      </div>
      <ImageViewer
        viewer={viewer}
        title={'LimeA · ' + (shot.plugin ? shot.plugin + '插件' : shot.label)}
        kind="实机截图"
        source="演示数据"
        shot={shot}
        failed={failed}
        onError={() => setFailed(true)}
      >
        {steps}
      </ImageViewer>
    </div>
  );
}

export function FeatureStory() {
  const [mode, setMode] = useState(() => (window.location.hash === '#work' ? work : modes[0]!));
  const photo = photos.find((item) => item.cast[0] === mode.lead)!;

  // Existing links to the former work chapter still open the code example.
  useEffect(() => {
    const followLink = () => {
      if (window.location.hash === '#work') setMode(work);
    };
    window.addEventListener('hashchange', followLink);
    return () => window.removeEventListener('hashchange', followLink);
  }, []);

  return (
    <section id="features" className="chapter" aria-labelledby="feature-title" tabIndex={-1}>
      <div className="feature-inner">
        <h2 id="feature-title">
          <img className="feature-trail" src={trail} alt="" />
          今晚，一起去<em>看星星</em>吗？
          <img className="feature-spark" src={spark} alt="" />
        </h2>
        <div className="feature-modes" role="group" aria-label="选择会话模式">
          {modes.map((item) => (
            <button
              type="button"
              id={item === work ? 'work' : undefined}
              key={item.name}
              aria-pressed={item === mode}
              onClick={() => {
                if (item !== work && window.location.hash === '#work') {
                  history.replaceState(null, '', '#features');
                }
                setMode(item);
              }}
            >
              <img src={item.icon} alt="" />
              {item.label}
              <span>{item.name}</span>
            </button>
          ))}
        </div>
        <div className="feature-pair">
          <div className="feature-note" aria-live="polite" aria-atomic="true">
            <figure className="story-print" key={mode.name}>
              <div className="scene-img">
                <Print photo={photo} lazy />
              </div>
              <figcaption>{mode.caption}</figcaption>
              <img className="story-sticker" alt="" src={mode.sticker} />
            </figure>
            <p>{mode.copy}</p>
          </div>
          <Capture key={mode.name} shots={mode.shots} />
          <a
            className="mode-guide"
            href={project.guide + '/conversation/conversation-modes.md'}
            target="_blank"
            rel="noreferrer"
          >
            了解会话模式
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 12h17m-6-6 6 6-6 6" />
            </svg>
          </a>
        </div>
      </div>
    </section>
  );
}
