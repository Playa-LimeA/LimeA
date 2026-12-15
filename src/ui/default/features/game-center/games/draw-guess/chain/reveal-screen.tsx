import { ArrowRight, ChevronsRight, Heart, SkipForward } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  ChainLineView,
  ChainStepView,
  ChainView,
} from '../../../../../../../shared/games/draw-guess/chain-view';
import type { MatchView } from '../../../../../../../shared/games/draw-guess/view';
import { rankPlayers } from '../../../../../../../shared/games/draw-guess/scoring';
import type { SfxCue } from '../../../audio/audio-cues';
import { useGameAudio } from '../../../audio/audio-context';
import type { MatchAction } from '../match-client';
import { Avatar, type PlayerFace } from '../players';
import { Picture } from './picture';

/**
 * 走查：一条链一条链地放。每条链是原词卡 → 每一棒 → 对照卡。
 * 画按作画时的 2 倍速回放，放完停一会；下一棒猜的词不换页，而是在这幅画的右上角揭晓：
 * 先一段鼓点前奏，再“啪”地弹出答案。进度由后台记着（reveal-step），关窗重开能接着放。
 */

/** 回放倍速。 */
const PLAYBACK_RATE = 2;
/** 画放完后停多久再进入揭晓。 */
const AFTER_DRAWING_SECONDS = 1.2;
/** 鼓点前奏的长度，之后弹出答案。 */
const SUSPENSE_SECONDS = 1.45;
/** 答案弹出后停留多久。 */
const ANSWER_HOLD_SECONDS = 2.6;
const ORIGIN_SECONDS = 2.2;
/** 一条弹幕从右飘到左的时长，以及相邻两条的间隔。 */
const DANMAKU_SECONDS = 6;
const DANMAKU_GAP_SECONDS = 1.1;
/** 弹幕的行数：放在画的上半部分，错开不重叠。 */
const DANMAKU_LANES = 3;

/** 画放完后等多久再进揭晓：有点评时要等弹幕飘完。 */
function holdAfterDrawing(step: ChainStepView | undefined): number {
  const comments = (step?.likes ?? []).filter((like) => like.say).length;
  if (comments === 0) return AFTER_DRAWING_SECONDS;
  return Math.max(AFTER_DRAWING_SECONDS, DANMAKU_SECONDS + DANMAKU_GAP_SECONDS * (comments - 1));
}
const ENDING_SECONDS = 3.4;

/** 走查进度对应的位置：第几条链，链里的第几项（0 原词卡，1..R 每一棒，R + 1 对照卡）。 */
function positionOf(at: number, rounds: number): { chain: number; item: number } | undefined {
  if (at < 1) return undefined;
  const block = rounds + 2;
  return { chain: Math.floor((at - 1) / block), item: (at - 1) % block };
}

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
  const at = chain.revealAt;
  const total = chain.revealCount;
  const block = chain.rounds + 2;
  const advance = useRef(act);
  advance.current = act;
  // 后台每推一次视图，chains 都是新数组；放进 ref 里，免得自动推进的定时器被反复重置。
  const lines = useRef(chain.chains);
  lines.current = chain.chains;

  // 自动推进：每一步按内容长短停留，放完自动走下一步。
  const [playing, setPlaying] = useState(true);
  useEffect(() => {
    if (!playing || finished || view.status !== 'active' || at >= total) return;
    const position = positionOf(at, chain.rounds);
    const step =
      position && position.item >= 1 && position.item <= chain.rounds
        ? lines.current[position.chain]?.steps[position.item - 1]
        : undefined;
    const duration =
      at === 0
        ? 0.6
        : !position || position.item === 0
          ? ORIGIN_SECONDS
          : position.item === chain.rounds + 1
            ? ENDING_SECONDS
            : step?.kind === 'guess'
              ? SUSPENSE_SECONDS + ANSWER_HOLD_SECONDS
              : step?.segments && step.segments.length > 0
                ? step.segments.reduce(
                    (end, item) => Math.max(end, item.startAt + item.duration),
                    0,
                  ) /
                    PLAYBACK_RATE +
                  holdAfterDrawing(step)
                : ORIGIN_SECONDS;
    const timer = window.setTimeout(
      () => void advance.current({ op: 'reveal-step', at: at + 1 }),
      duration * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [at, chain.rounds, finished, playing, total, view.status]);

  if (finished) return <ChainResults chain={chain} faces={faces} onDone={onDone} view={view} />;

  const position = positionOf(at, chain.rounds);
  const line = position ? chain.chains[position.chain] : undefined;
  const current =
    position && line && position.item >= 1 && position.item <= chain.rounds
      ? line.steps[position.item - 1]
      : undefined;
  const owner = line ? faces[line.owner] : undefined;
  const nextChainAt = position ? (position.chain + 1) * block + 1 : 1;
  // 猜的一棒不换页：继续显示上一棒的画，答案在右上角揭晓。
  const shown =
    current?.kind === 'guess' && line && position ? line.steps[position.item - 2] : current;
  return (
    <section className="dg-chain-reveal" data-reveal-at={at}>
      <header className="dg-chain-reveal-head">
        <p className="dg-eyebrow">
          {position
            ? t('gameCenter.drawGuess.chain.revealChainOf', {
                index: position.chain + 1,
                count: chain.chains.length,
                name: owner?.name ?? '',
              })
            : t('gameCenter.drawGuess.chain.revealProgress', { index: at, count: total })}
        </p>
        <div className="dg-chain-reveal-actions">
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
          {nextChainAt < total && (
            <button
              className="dg-secondary"
              onClick={() => void act({ op: 'reveal-step', at: nextChainAt })}
              type="button"
            >
              <ChevronsRight aria-hidden="true" size={16} />{' '}
              {t('gameCenter.drawGuess.chain.revealNextChain')}
            </button>
          )}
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

      <div className="dg-chain-reveal-body">
        {at === 0 && <p className="dg-muted">{t('gameCenter.drawGuess.chain.revealStarting')}</p>}
        {position?.item === 0 && line?.origin && (
          <OriginCard
            key={at}
            label={t('gameCenter.drawGuess.chain.originOf', { name: owner?.name ?? '' })}
            word={line.origin}
          />
        )}
        {shown && (
          <RevealStep
            answer={current?.kind === 'guess' ? current : undefined}
            faces={faces}
            key={shown.key}
            liked={chain.myVotes.includes(shown.key)}
            onLike={() => void act({ op: 'vote', step: shown.key })}
            step={shown}
            userSeat={view.userSeat}
          />
        )}
        {position && line && position.item === chain.rounds + 1 && <Ending key={at} line={line} />}
      </div>
    </section>
  );
}

function WordCard({ label, word }: { label: string; word: string }) {
  return (
    <div className="dg-chain-reveal-word">
      <p className="dg-eyebrow">{label}</p>
      <strong>{word}</strong>
    </div>
  );
}

/** 只在挂载后播一次音效；开发模式下效果会执行两次，放进定时器里让第一次被撤掉。 */
function useCue(cue: SfxCue | undefined, delayMs = 0) {
  const audio = useGameAudio();
  useEffect(() => {
    if (!cue) return;
    const timer = window.setTimeout(() => audio.play(cue), delayMs);
    return () => window.clearTimeout(timer);
  }, [audio, cue, delayMs]);
}

/** 原词卡：发牌一样亮出来。 */
function OriginCard({ label, word }: { label: string; word: string }) {
  useCue('deal');
  return <WordCard label={label} word={word} />;
}

/**
 * 一幅画：按倍速回放，放完显示票和点评。answer 是下一棒猜的词：
 * 有它时画直接画完整幅，右上角先打鼓点，再弹出答案。
 */
function RevealStep({
  step,
  answer,
  faces,
  liked,
  onLike,
  userSeat,
}: {
  step: ChainStepView;
  answer: ChainStepView | undefined;
  faces: Record<string, PlayerFace>;
  liked: boolean;
  onLike: () => void;
  userSeat: string;
}) {
  const { t } = useTranslation('shell');
  const face = faces[step.seat];
  const [seconds, setSeconds] = useState(answer ? Infinity : 0);
  const mine = step.seat === userSeat;
  // 每推一次视图 segments 都是新数组；只在换到另一棒时重新开始回放。
  const hasDrawing = Boolean(step.segments && step.segments.length > 0);
  const replay = hasDrawing && !answer;
  useEffect(() => {
    if (!replay) {
      setSeconds(Infinity);
      return;
    }
    setSeconds(0);
    const started = performance.now();
    let frame = 0;
    const tick = () => {
      setSeconds(((performance.now() - started) / 1000) * PLAYBACK_RATE);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [replay, step.key]);

  const likes = step.likes ?? [];
  const missing = step.broken || step.blank || !hasDrawing;
  const drawingEnd = (step.segments ?? []).reduce(
    (end, item) => Math.max(end, item.startAt + item.duration),
    0,
  );
  // 画放完才飘弹幕；揭晓下一棒答案时画还在，但不再重放弹幕，免得抢答案的戏。
  const danmaku = !answer && !missing && seconds >= drawingEnd;
  return (
    <div className="dg-chain-reveal-step" data-kind={missing ? 'broken' : 'draw'}>
      <p className="dg-chain-reveal-who">
        {face && <Avatar player={face} size="sm" />}
        {t(
          missing ? 'gameCenter.drawGuess.chain.brokenStep' : 'gameCenter.drawGuess.chain.drawnBy',
          { name: face?.name ?? '' },
        )}
      </p>
      <div className="dg-chain-reveal-stage">
        <div className="dg-canvas-frame" data-missing={missing || undefined}>
          {missing ? (
            <p className="dg-chain-reveal-missing">{t('gameCenter.drawGuess.chain.noDrawing')}</p>
          ) : (
            <Picture segments={step.segments ?? []} seconds={seconds} />
          )}
        </div>
        {danmaku && <Danmaku faces={faces} likes={likes} />}
        {answer && <AnswerBadge answer={answer} faces={faces} key={answer.key} />}
      </div>
      {!missing && (
        <div className="dg-chain-reveal-votes">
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
      )}
    </div>
  );
}

/** 点评弹幕：每条是一个带座位颜色的气泡，头像在前、话在后，从画的右边飘到左边。 */
function Danmaku({
  likes,
  faces,
}: {
  likes: readonly { seat: string; say?: string }[];
  faces: Record<string, PlayerFace>;
}) {
  const comments = likes.filter((like) => like.say);
  if (comments.length === 0) return null;
  return (
    <ul aria-live="polite" className="dg-danmaku">
      {comments.map((like, index) => {
        const face = faces[like.seat];
        return (
          <li
            className="dg-danmaku-item"
            key={like.seat}
            style={
              {
                '--seat': face?.color ?? '#888888',
                '--lane': String(index % DANMAKU_LANES),
                '--delay': `${index * DANMAKU_GAP_SECONDS}s`,
                '--fly': `${DANMAKU_SECONDS}s`,
              } as CSSProperties
            }
          >
            {face && <Avatar player={face} size="sm" />}
            <span className="dg-danmaku-text">
              <strong>{face?.name ?? ''}</strong>
              {like.say}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** 画右上角的揭晓卡：鼓点前奏时只露出猜的人和三个跳动的点，然后“啪”地弹出答案。 */
function AnswerBadge({
  answer,
  faces,
}: {
  answer: ChainStepView;
  faces: Record<string, PlayerFace>;
}) {
  const { t } = useTranslation('shell');
  const face = faces[answer.seat];
  const [open, setOpen] = useState(false);
  useCue('drumroll');
  useCue('reveal-hit', SUSPENSE_SECONDS * 1000);
  useEffect(() => {
    setOpen(false);
    const timer = window.setTimeout(() => setOpen(true), SUSPENSE_SECONDS * 1000);
    return () => window.clearTimeout(timer);
  }, [answer.key]);
  const verdict = answer.auto ? 'auto' : answer.caught ? 'caught' : 'drifted';
  return (
    <div
      aria-live="polite"
      className="dg-chain-answer"
      data-open={open || undefined}
      data-verdict={open ? verdict : undefined}
    >
      <p className="dg-chain-answer-who">
        {face && <Avatar player={face} size="sm" />}
        {t('gameCenter.drawGuess.chain.guessedBy', { name: face?.name ?? '' })}
      </p>
      {open ? (
        <>
          <strong className="dg-chain-answer-word">{answer.word ?? ''}</strong>
          <span className="dg-chain-answer-verdict">
            {t(
              verdict === 'auto'
                ? 'gameCenter.drawGuess.chain.autoWord'
                : verdict === 'caught'
                  ? 'gameCenter.drawGuess.chain.caught'
                  : 'gameCenter.drawGuess.chain.drifted',
            )}
          </span>
        </>
      ) : (
        <span
          aria-label={t('gameCenter.drawGuess.chain.revealing')}
          className="dg-chain-answer-dots"
        >
          <i />
          <i />
          <i />
        </span>
      )}
    </div>
  );
}

/** 一条链放完：原词和最后一棒并排。 */
function Ending({ line }: { line: ChainLineView }) {
  const { t } = useTranslation('shell');
  useCue(line.complete ? 'fanfare' : 'lose');
  return (
    <div className="dg-chain-reveal-ending" data-complete={line.complete || undefined}>
      <WordCard label={t('gameCenter.drawGuess.chain.originWord')} word={line.origin ?? ''} />
      <ArrowRight aria-hidden="true" size={24} />
      <WordCard label={t('gameCenter.drawGuess.chain.endingWord')} word={line.ending ?? ''} />
      <p className="dg-chain-reveal-verdict">
        {t(
          line.complete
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
  const completed = chain.chains.filter((line) => line.complete).length;
  const bestOwner =
    chain.bestDrawing === undefined
      ? undefined
      : chain.chains.flatMap((line) => line.steps).find((step) => step.key === chain.bestDrawing)
          ?.seat;
  const ranked = rankPlayers(
    view.seats.map((seat) => ({
      id: seat.id,
      total: scores[seat.id]?.total ?? 0,
      firstCorrectCount: scores[seat.id]?.caught ?? 0,
      correctCount: scores[seat.id]?.likes ?? 0,
    })),
  );
  return (
    <section className="dg-results dg-chain-results">
      <header className="dg-results-chain-head">
        <h2>{t('gameCenter.drawGuess.chain.resultsTitle')}</h2>
        <p className="dg-muted">
          {t('gameCenter.drawGuess.chain.resultsSummary', {
            complete: completed,
            count: chain.chains.length,
          })}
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
                {bestOwner === player.id ? ` · ${t('gameCenter.drawGuess.chain.bestDrawing')}` : ''}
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
