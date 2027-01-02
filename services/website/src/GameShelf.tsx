import { useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { games, hosts, type GamePreview } from './gameCollection';
import { ImageViewer } from './ImageViewer';
import controller from './assets/home/game-center.svg';
import spark from './assets/home/twinkles.svg';
import './game-shelf.css';

function Console({
  title,
  preview,
  steps,
}: {
  title: string;
  preview: GamePreview;
  steps: ReactNode;
}) {
  const viewer = useRef<HTMLDialogElement>(null);
  const [failedSrc, setFailedSrc] = useState<string>();
  const failed = failedSrc === preview.src;
  const kind = preview.illustration ? '游戏插画' : '实机截图';
  return (
    <div className="game-console">
      {failed ? (
        <div className="game-screen game-error">
          <span role="status">画面暂时没加载出来</span>
          <button type="button" onClick={() => setFailedSrc(undefined)}>
            重新加载
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="game-screen"
          aria-label={'放大' + kind + '，' + preview.alt}
          aria-haspopup="dialog"
          onClick={() => viewer.current?.showModal()}
        >
          <span className="game-loading" aria-hidden="true">
            正在读取卡带…
          </span>
          <img
            key={preview.src}
            className={preview.illustration ? 'game-art' : undefined}
            src={preview.src}
            alt={preview.alt}
            loading="lazy"
            onError={() => setFailedSrc(preview.src)}
          />
          <span className="game-loupe">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10" cy="10" r="7" />
              <path d="m15 15 6 6M7 10h6M10 7v6" />
            </svg>
            {kind}
          </span>
        </button>
      )}
      <div className="console-trim" aria-hidden="true">
        LimeA
      </div>
      <ImageViewer
        viewer={viewer}
        title={title}
        kind={kind}
        source={kind}
        shot={preview}
        failed={failed}
        onError={() => setFailedSrc(preview.src)}
      >
        {steps}
      </ImageViewer>
    </div>
  );
}

export function GameShelf({ children }: { children: ReactNode }) {
  const [game, setGame] = useState(games[0]!);
  const [preview, setPreview] = useState(game.previews[0]);
  const stage = useRef<HTMLDivElement>(null);

  function choose(next: typeof game, event: MouseEvent) {
    setGame(next);
    setPreview(next.previews[0]);
    // On a phone the bottom row can be a full screen away from the picture.
    // Keep keyboard focus and scroll position together when tabbing through the shelf.
    const panel = stage.current;
    if (event.detail && panel && panel.getBoundingClientRect().top < 0) {
      panel.scrollIntoView({
        block: 'start',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    }
  }

  function invite(person: typeof game.host, event: MouseEvent) {
    const picks = games.filter((item) => item.host === person);
    choose(picks[(picks.indexOf(game) + 1) % picks.length]!, event);
  }

  function roll(event: MouseEvent) {
    const others = games.filter((item) => item !== game);
    choose(others[Math.floor(Math.random() * others.length)]!, event);
  }

  const steps =
    game.previews.length > 1 ? (
      <div className="game-steps" role="group" aria-label="切换游戏画面">
        {game.previews.map((item) => (
          <button
            type="button"
            key={item.src}
            aria-pressed={item === preview}
            onClick={() => setPreview(item)}
          >
            {item.label}
          </button>
        ))}
      </div>
    ) : null;

  return (
    <section id="play" className="chapter" aria-labelledby="game-title" tabIndex={-1}>
      <div className="game-shelf">
        <h2 id="game-title">
          <img src={controller} alt="" />
          今晚，玩<em>哪一款</em>？
          <img src={spark} alt="" />
        </h2>
        <div className="game-stage" ref={stage}>
          <Console
            key={game.title}
            title={game.title + ' · ' + preview.label}
            preview={preview}
            steps={steps}
          />
          <div className="game-info">
            <div className="game-copy" aria-live="polite" aria-atomic="true">
              <span className="tag">{preview.tag}</span>
              <h3>{game.title}</h3>
              <p>{preview.text}</p>
            </div>
            {steps}
            <div
              className="game-invite"
              style={{ '--speaker': hosts.indexOf(game.host) } as CSSProperties}
            >
              <p aria-live="polite" aria-atomic="true">
                <strong>{game.host.name}</strong>
                {game.invite}
              </p>
              <div
                className="game-hosts"
                role="group"
                aria-label="点头像换邀约，再点一次换她推荐的下一款游戏"
              >
                {hosts.map((person) => (
                  <button
                    type="button"
                    key={person.id}
                    aria-label={person.name + '的邀约'}
                    aria-pressed={game.host === person}
                    title={person.name + (game.host === person ? '，再推荐一款' : '，今天玩什么？')}
                    onClick={(event) => invite(person, event)}
                  >
                    <img src={person.portrait} alt="" />
                  </button>
                ))}
                <span aria-hidden="true">
                  <svg viewBox="0 0 48 26">
                    <path d="M46 5c-6 13-22 16-21 7 1-8 13-4 8 3C28 23 14 20 3 12m10-2L3 12l6 9" />
                  </svg>
                  戳头像换邀约
                </span>
              </div>
            </div>
          </div>
        </div>
        <div className="game-rack" role="group" aria-label="游戏卡带收藏册">
          {games.map((item) => (
            <button
              type="button"
              key={item.title}
              aria-pressed={item === game}
              onClick={(event) => choose(item, event)}
            >
              <span className="cartridge" aria-hidden="true">
                <img
                  src={item.icon}
                  loading="lazy"
                  alt=""
                  onError={(event) => {
                    event.currentTarget.hidden = true;
                  }}
                />
                {item === game && (
                  <span className="picked">
                    <svg viewBox="0 0 24 24">
                      <path d="m5 12 5 6 10-14" />
                    </svg>
                  </span>
                )}
              </span>
              {item.title}
            </button>
          ))}
          <button type="button" className="game-roll" onClick={roll}>
            <span aria-hidden="true">
              <span key={game.title} className="game-die" />
            </span>
            随机抽一张
          </button>
        </div>
        <div className="game-download">{children}</div>
      </div>
    </section>
  );
}
