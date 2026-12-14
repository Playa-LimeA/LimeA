import { ArrowRight, Heart, SkipForward } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  ChainStepView,
  ChainView,
} from '../../../../../../../shared/games/draw-guess/chain-view';
import type { MatchView } from '../../../../../../../shared/games/draw-guess/view';
import { rankPlayers } from '../../../../../../../shared/games/draw-guess/scoring';
import type { MatchAction } from '../match-client';
import { Avatar, type PlayerFace } from '../players';
import { Picture } from './picture';

/**
 * 走查：原词 → 每一棒 → 对照卡。画按作画时的 2 倍速回放，放完停一下再揭下一棒的词。
 * 进度由后台记着（reveal-step），关窗重开能接着放。
 */

/** 回放倍速。 */
const PLAYBACK_RATE = 2;
/** 放完一幅画后的停顿，以及一张词卡停留的时间。 */
const BEAT_SECONDS = 0.6;
const WORD_SECONDS = 1.6;

export function RevealScreen({
  view,
  chain,
  faces,
  act,
  onDone,
}: {
  view: MatchView;
  chain: ChainView;
  faces: Record<string, PlayerFace>;
  act: (action: MatchAction) => Promise<unknown>;
  onDone: () => void;
}) {
  const { t } = useTranslation('shell');
  const finished = chain.phase === 'done';
  // 进度：0 还没开始，1 是原词卡，2 起每一棒各一步（第 n 棒在 n + 2），最后一步是对照卡。
  const at = chain.revealAt;
  const total = chain.revealCount;
  const advance = useRef(act);
  advance.current = act;
  // 后台每推一次视图，steps 都是新数组；放进 ref 里，免得自动推进的定时器被反复重置。
  const steps = useRef(chain.steps);
  steps.current = chain.steps;

  // 自动推进：每一步按内容长短停留，放完自动走下一步。
  const [playing, setPlaying] = useState(true);
  useEffect(() => {
    if (!playing || finished || view.status !== 'active' || at >= total) return;
    const step = steps.current[at - 2];
    const duration =
      at === 0
        ? 0.4
        : step?.segments && step.segments.length > 0
          ? Math.max(
              BEAT_SECONDS,
              step.segments.reduce((end, item) => Math.max(end, item.startAt + item.duration), 0) /
                PLAYBACK_RATE,
            ) + BEAT_SECONDS
          : WORD_SECONDS;
    const timer = window.setTimeout(
      () => void advance.current({ op: 'reveal-step', at: at + 1 }),
      duration * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [at, finished, playing, total, view.status]);

  if (finished) return <ChainResults chain={chain} faces={faces} onDone={onDone} view={view} />;

  const current = at >= 2 ? chain.steps[at - 2] : undefined;
  return (
    <section className="dg-reveal">
      <header className="dg-reveal-head">
        <p className="dg-eyebrow">
          {t('gameCenter.drawGuess.chain.revealProgress', { index: at, count: total })}
        </p>
        <div className="dg-reveal-actions">
          <button
            className="dg-secondary"
            onClick={() => setPlaying((value) => !value)}
            type="button"
          >
            {t(
              playing
                ? 'gameCenter.drawGuess.chain.revealPause'
                : 'gameCenter.drawGuess.chain.revealPlay',
            )}
          </button>
          <button
            className="dg-secondary"
            onClick={() => void act({ op: 'reveal-step', at: total })}
            type="button"
          >
            <SkipForward aria-hidden="true" size={16} />{' '}
            {t('gameCenter.drawGuess.chain.revealSkip')}
          </button>
        </div>
      </header>

      {at === 0 && <p className="dg-muted">{t('gameCenter.drawGuess.chain.revealStarting')}</p>}
      {at === 1 && chain.origin && (
        <WordCard label={t('gameCenter.drawGuess.chain.originWord')} word={chain.origin} />
      )}
      {current && (
        <RevealStep
          faces={faces}
          liked={chain.myVotes.includes(current.index)}
          onLike={() => void act({ op: 'vote', step: current.index })}
          step={current}
          userSeat={view.userSeat}
        />
      )}
      {at > chain.steps.length + 1 && <Ending chain={chain} />}
    </section>
  );
}

function WordCard({ label, word }: { label: string; word: string }) {
  return (
    <div className="dg-reveal-word">
      <p className="dg-eyebrow">{label}</p>
      <strong>{word}</strong>
    </div>
  );
}

/** 一棒：画按倍速回放，放完显示票和点评；猜的一棒弹出词和“接住了／走样了”。 */
function RevealStep({
  step,
  faces,
  liked,
  onLike,
  userSeat,
}: {
  step: ChainStepView;
  faces: Record<string, PlayerFace>;
  liked: boolean;
  onLike: () => void;
  userSeat: string;
}) {
  const { t } = useTranslation('shell');
  const face = faces[step.seat];
  const [seconds, setSeconds] = useState(0);
  const mine = step.seat === userSeat;
  useEffect(() => {
    setSeconds(0);
    if (!step.segments || step.segments.length === 0) return;
    const started = performance.now();
    let frame = 0;
    const tick = () => {
      setSeconds(((performance.now() - started) / 1000) * PLAYBACK_RATE);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [step.index, step.segments]);

  if (step.broken)
    return (
      <div className="dg-reveal-step" data-kind="broken">
        <p className="dg-reveal-who">
          {face && <Avatar player={face} size="sm" />}
          {t('gameCenter.drawGuess.chain.brokenStep', { name: face?.name ?? '' })}
        </p>
      </div>
    );

  if (step.kind === 'guess')
    return (
      <div className="dg-reveal-step" data-kind="guess">
        <p className="dg-reveal-who">
          {face && <Avatar player={face} size="sm" />}
          {t('gameCenter.drawGuess.chain.guessedBy', { name: face?.name ?? '' })}
        </p>
        <WordCard
          label={t(
            step.auto
              ? 'gameCenter.drawGuess.chain.autoWord'
              : step.caught
                ? 'gameCenter.drawGuess.chain.caught'
                : 'gameCenter.drawGuess.chain.drifted',
          )}
          word={step.word ?? ''}
        />
      </div>
    );

  const likes = step.likes ?? [];
  return (
    <div className="dg-reveal-step" data-kind="draw">
      <p className="dg-reveal-who">
        {face && <Avatar player={face} size="sm" />}
        {t('gameCenter.drawGuess.chain.drawnBy', { name: face?.name ?? '' })}
      </p>
      <div className="dg-canvas-frame">
        <Picture segments={step.segments ?? []} seconds={seconds} />
      </div>
      <div className="dg-reveal-votes">
        {!mine && (
          <button
            className="dg-like"
            data-liked={liked || undefined}
            disabled={liked}
            onClick={onLike}
            type="button"
          >
            <Heart aria-hidden="true" size={16} />{' '}
            {t(liked ? 'gameCenter.drawGuess.chain.liked' : 'gameCenter.drawGuess.chain.like')}
          </button>
        )}
        <span className="dg-muted">
          {t('gameCenter.drawGuess.chain.likeCount', { count: likes.length })}
        </span>
      </div>
      <ul className="dg-reveal-says">
        {likes.flatMap((like) =>
          like.say
            ? [
                <li key={like.seat}>
                  <strong>{faces[like.seat]?.name ?? ''}</strong>
                  {like.say}
                </li>,
              ]
            : [],
        )}
      </ul>
    </div>
  );
}

/** 最后的对照卡：原词和最后一棒并排。 */
function Ending({ chain }: { chain: ChainView }) {
  const { t } = useTranslation('shell');
  return (
    <div className="dg-reveal-ending" data-complete={chain.complete || undefined}>
      <WordCard label={t('gameCenter.drawGuess.chain.originWord')} word={chain.origin ?? ''} />
      <ArrowRight aria-hidden="true" size={24} />
      <WordCard label={t('gameCenter.drawGuess.chain.endingWord')} word={chain.ending ?? ''} />
      <p className="dg-reveal-verdict">
        {t(
          chain.complete
            ? 'gameCenter.drawGuess.chain.completeChain'
            : 'gameCenter.drawGuess.chain.brokenChain',
        )}
      </p>
    </div>
  );
}

/** 结算：按总分排名，列出接住分、票分和最佳画作。 */
function ChainResults({
  view,
  chain,
  faces,
  onDone,
}: {
  view: MatchView;
  chain: ChainView;
  faces: Record<string, PlayerFace>;
  onDone: () => void;
}) {
  const { t } = useTranslation('shell');
  const scores = chain.scores ?? {};
  const ranked = rankPlayers(
    view.seats.map((seat) => ({
      id: seat.id,
      total: scores[seat.id]?.total ?? 0,
      firstCorrectCount: scores[seat.id]?.caught ?? 0,
      correctCount: scores[seat.id]?.likes ?? 0,
    })),
  );
  return (
    <section className="dg-results">
      <header className="dg-results-chain-head">
        <h2>{t('gameCenter.drawGuess.chain.resultsTitle')}</h2>
        <p className="dg-muted">
          {t(
            chain.complete
              ? 'gameCenter.drawGuess.chain.completeChain'
              : 'gameCenter.drawGuess.chain.brokenChain',
          )}
        </p>
      </header>
      <ol className="dg-results-list">
        {ranked.map((player) => {
          const face = faces[player.id];
          const score = scores[player.id];
          return (
            <li key={player.id} style={{ '--seat': face?.color ?? '#888' } as CSSProperties}>
              <span className="dg-results-place">{player.place}</span>
              {face && <Avatar player={face} size="sm" />}
              <span className="dg-results-name">{face?.name ?? player.id}</span>
              <span className="dg-results-detail">
                {t('gameCenter.drawGuess.chain.scoreDetail', {
                  relay: score?.relay ?? 0,
                  votes: score?.votes ?? 0,
                })}
                {chain.bestDrawing !== undefined &&
                chain.steps[chain.bestDrawing]?.seat === player.id
                  ? ` · ${t('gameCenter.drawGuess.chain.bestDrawing')}`
                  : ''}
              </span>
              <strong>{player.total}</strong>
            </li>
          );
        })}
      </ol>
      <div className="dg-results-actions">
        <button className="dg-primary" onClick={onDone} type="button">
          {t('gameCenter.drawGuess.backToLobby')}
        </button>
      </div>
    </section>
  );
}
