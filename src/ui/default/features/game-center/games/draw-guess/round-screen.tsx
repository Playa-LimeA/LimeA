import { FastForward, Pencil, SkipForward } from 'lucide-react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasEditor } from '@limea/plugin-api/canvas';
import {
  ROUND_SECONDS,
  rankPoints,
  timePoints,
  timeTierIndex,
} from '../../../../../../shared/games/draw-guess/scoring';
import { mountCanvas } from '../../../canvas/canvas-editor';
import {
  USER_ID,
  type BanterLevel,
  type DemoPlayer,
  type DemoRound,
  type DemoWord,
} from './demo-data';
import { Feed } from './feed';
import { Avatar, PlayerRail } from './players';
import {
  allResolved,
  canGuess,
  createRound,
  roundReducer,
  scoreRound,
  type PlayerRoundScore,
} from './round-state';
import { buildTimeline, clearPaper, drawTimeline, renderStrokesToDataUrl } from './stroke-player';

/** 作画从第 1 秒开始播放；补笔在第 40 秒发起，播放前留出模型返回的时间。 */
const DRAW_DELAY = 1;
const EXTRA_AT = 40;
const EXTRA_DELAY = 1.5;
const REVEAL_SECONDS = 6;
const HINT_AT = [45, 70];

export interface RoundOutcome {
  scores: Record<string, PlayerRoundScore>;
  answer: string;
  painterId: string;
  image: string;
}

type Stage = 'choose' | 'play' | 'reveal';

export function RoundScreen({
  round,
  index,
  count,
  players,
  totals,
  banter,
  onDone,
}: {
  round: DemoRound;
  index: number;
  count: number;
  players: readonly DemoPlayer[];
  totals: Record<string, number>;
  banter: BanterLevel;
  onDone: (outcome: RoundOutcome) => void;
}) {
  const userPaints = round.painterId === USER_ID;
  const [word, setWord] = useState<DemoWord | undefined>(round.word);
  const [stage, setStage] = useState<Stage>(userPaints ? 'choose' : 'play');
  if (stage === 'choose' || !word)
    return (
      <WordChoice
        choices={round.wordChoices ?? []}
        count={count}
        index={index}
        onChoose={(choice) => {
          setWord(choice);
          setStage('play');
        }}
      />
    );
  return (
    <LiveRound
      banter={banter}
      count={count}
      index={index}
      onDone={onDone}
      players={players}
      round={round}
      totals={totals}
      word={word}
    />
  );
}

function WordChoice({
  choices,
  index,
  count,
  onChoose,
}: {
  choices: readonly DemoWord[];
  index: number;
  count: number;
  onChoose: (word: DemoWord) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <section className="dg-choose">
      <p className="dg-eyebrow">{t('gameCenter.drawGuess.roundOf', { index: index + 1, count })}</p>
      <h2>{t('gameCenter.drawGuess.chooseTitle')}</h2>
      <p className="dg-muted">{t('gameCenter.drawGuess.chooseHint')}</p>
      <div className="dg-choose-list">
        {choices.map((choice) => (
          <button key={choice.answer} onClick={() => onChoose(choice)} type="button">
            <strong>{choice.answer}</strong>
            <span>{choice.category}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function LiveRound({
  round,
  word,
  index,
  count,
  players,
  totals,
  banter,
  onDone,
}: {
  round: DemoRound;
  word: DemoWord;
  index: number;
  count: number;
  players: readonly DemoPlayer[];
  totals: Record<string, number>;
  banter: BanterLevel;
  onDone: (outcome: RoundOutcome) => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const userPaints = round.painterId === USER_ID;
  const painter = players.find((player) => player.id === round.painterId);
  const [state, dispatch] = useReducer(roundReducer, undefined, () =>
    createRound(
      word,
      round.painterId,
      players.map((player) => player.id),
    ),
  );
  const [elapsed, setElapsed] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [revealed, setRevealed] = useState(false);
  const [pen, setPen] = useState<{ x: number; y: number }>();
  const clock = useRef({ elapsed: 0, last: 0, nextEvent: 0, speed: 1 });
  const stateRef = useRef(state);
  stateRef.current = state;
  clock.current.speed = speed;

  const canvas = useRef<HTMLCanvasElement>(null);
  const editorHost = useRef<HTMLDivElement>(null);
  const editor = useRef<CanvasEditor>(undefined);
  const timeline = useMemo(() => buildTimeline(round.strokes ?? []), [round.strokes]);
  const extraTimeline = useMemo(
    () => buildTimeline(round.extraStrokes ?? []),
    [round.extraStrokes],
  );
  const events = useMemo(
    () =>
      round.events
        .filter((event) => event.kind === 'guess' || (event.level ?? 1) <= banter)
        .map((event) => ({ ...event, text: event.text.replaceAll('{answer}', word.answer) })),
    [banter, round.events, word.answer],
  );

  // 用户当画家时挂载共享画板，揭晓时转为只读并截图。
  useEffect(() => {
    if (!userPaints || !editorHost.current) return;
    const instance = mountCanvas(editorHost.current, {
      document: { version: 1, shapes: [] },
      readOnly: false,
      language: i18n.language,
      onChange: () => undefined,
    });
    editor.current = instance;
    return () => {
      instance.destroy();
      editor.current = undefined;
    };
  }, [i18n.language, userPaints]);

  const reveal = useCallback(() => setRevealed(true), []);

  // 对局时钟：推进时间、按脚本触发角色发言和补笔。
  useEffect(() => {
    if (revealed) return;
    let frame = 0;
    clock.current.last = performance.now();
    const tick = (now: number) => {
      const c = clock.current;
      c.elapsed = Math.min(ROUND_SECONDS, c.elapsed + ((now - c.last) / 1000) * c.speed);
      c.last = now;
      for (
        let event = events[c.nextEvent];
        event && event.at <= c.elapsed;
        event = events[c.nextEvent]
      ) {
        dispatch({ type: event.kind, playerId: event.from, text: event.text, at: event.at });
        c.nextEvent += 1;
      }
      if (c.elapsed >= EXTRA_AT && round.extraStrokes && !allResolved(stateRef.current))
        dispatch({ type: 'extra', at: EXTRA_AT });
      setElapsed(c.elapsed);
      if (c.elapsed >= ROUND_SECONDS) {
        reveal();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [events, reveal, revealed, round.extraStrokes]);

  useEffect(() => {
    if (!revealed && Object.keys(state.guessers).length > 0 && allResolved(state)) reveal();
  }, [reveal, revealed, state]);

  // 角色作画：每帧整张重画。
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || userPaints) return;
    clearPaper(context);
    const main = drawTimeline(
      context,
      timeline,
      revealed ? timeline.duration + 1 : elapsed - DRAW_DELAY,
    );
    let extra;
    if (state.extraAt !== undefined)
      extra = drawTimeline(
        context,
        extraTimeline,
        revealed ? extraTimeline.duration + 1 : elapsed - state.extraAt - EXTRA_DELAY,
      );
    setPen(revealed ? undefined : (extra ?? main));
  }, [elapsed, extraTimeline, revealed, state.extraAt, timeline, userPaints]);

  useEffect(() => {
    if (revealed) editor.current?.setReadOnly(true);
  }, [revealed]);

  const scores = useMemo(() => (revealed ? scoreRound(state) : undefined), [revealed, state]);

  const finish = useCallback(() => {
    if (!scores) return;
    const strokes = [
      ...(round.strokes ?? []),
      ...(state.extraAt !== undefined ? (round.extraStrokes ?? []) : []),
    ];
    const image = userPaints
      ? (editor.current?.snapshot().dataUrl ?? '')
      : renderStrokesToDataUrl(strokes);
    onDone({ scores, answer: word.answer, painterId: round.painterId, image });
  }, [onDone, round, scores, state.extraAt, userPaints, word.answer]);

  const shownTotals = scores
    ? Object.fromEntries(
        players.map((player) => [
          player.id,
          (totals[player.id] ?? 0) + (scores[player.id]?.total ?? 0),
        ]),
      )
    : totals;
  const at = () => clock.current.elapsed;
  const userCanGuess = canGuess(state, USER_ID);
  const remaining = Math.max(0, Math.ceil(ROUND_SECONDS - elapsed));
  const tier = timeTierIndex(elapsed);
  const borderStyle = {
    '--dg-progress': String(Math.min(1, elapsed / ROUND_SECONDS)),
  } as CSSProperties;

  return (
    <section className="dg-round" data-tier={tier < 2 ? 'high' : tier < 4 ? 'mid' : 'low'}>
      <header className="dg-round-head">
        <div className="dg-round-title">
          <span className="dg-eyebrow">
            {t('gameCenter.drawGuess.roundOf', { index: index + 1, count })}
          </span>
          <span className="dg-round-painter">
            {painter && <Avatar player={painter} size="sm" />}
            {userPaints
              ? t('gameCenter.drawGuess.youDraw', { word: word.answer })
              : t('gameCenter.drawGuess.painterDraws', { name: painter?.name ?? '' })}
          </span>
        </div>
        <Hint
          answer={word.answer}
          category={word.category}
          elapsed={elapsed}
          revealed={revealed || userPaints}
        />
        <div className="dg-round-tools">
          <span className="dg-preview-label">{t('gameCenter.drawGuess.preview')}</span>
          <button
            aria-pressed={speed > 1}
            className="dg-chip"
            onClick={() => setSpeed((value) => (value > 1 ? 1 : 4))}
            type="button"
          >
            <FastForward aria-hidden="true" size={14} />
            {t('gameCenter.drawGuess.fast')}
          </button>
          <button className="dg-chip" disabled={revealed} onClick={reveal} type="button">
            <SkipForward aria-hidden="true" size={14} />
            {t('gameCenter.drawGuess.skip')}
          </button>
        </div>
      </header>
      <div className="dg-round-body">
        <PlayerRail elapsed={elapsed} players={players} round={state} totals={shownTotals} />
        <div className="dg-stage">
          <div
            className="dg-paper dg-taped"
            data-editable={userPaints || undefined}
            style={borderStyle}
          >
            {userPaints ? (
              <div className="dg-editor" ref={editorHost} />
            ) : (
              <canvas
                aria-label={t('gameCenter.drawGuess.canvasLabel')}
                height={600}
                ref={canvas}
                width={800}
              />
            )}
            {pen && (
              <span
                aria-hidden="true"
                className="dg-pen"
                style={{ left: `${(pen.x / 800) * 100}%`, top: `${(pen.y / 600) * 100}%` }}
              >
                <Pencil size={22} />
              </span>
            )}
            <span aria-hidden="true" className="dg-countdown" />
            {revealed && scores && (
              <Reveal
                answer={word.answer}
                onNext={finish}
                painterId={round.painterId}
                players={players}
                scores={scores}
              />
            )}
          </div>
          <div className="dg-stage-foot">
            <span
              className="dg-timer"
              aria-label={t('gameCenter.drawGuess.timeLeft', { seconds: remaining })}
            >
              {remaining}
              <small>s</small>
            </span>
            <NowWorth
              elapsed={elapsed}
              painter={userPaints}
              rank={state.correctCount + 1}
              state={state}
            />
          </div>
        </div>
        <aside className="dg-side">
          <Feed items={state.feed} players={players} />
          <InputBar
            disabled={!userCanGuess || revealed}
            label={t('gameCenter.drawGuess.answerLabel')}
            onSubmit={(text) => dispatch({ type: 'guess', playerId: USER_ID, text, at: at() })}
            placeholder={
              userCanGuess
                ? t('gameCenter.drawGuess.answerPlaceholder', {
                    count: state.guessers[USER_ID]?.chancesLeft ?? 0,
                  })
                : t('gameCenter.drawGuess.answerClosed')
            }
            tone="answer"
          />
          <InputBar
            disabled={revealed}
            label={t('gameCenter.drawGuess.chatLabel')}
            onSubmit={(text) => dispatch({ type: 'chat', playerId: USER_ID, text, at: at() })}
            placeholder={t('gameCenter.drawGuess.chatPlaceholder')}
            tone="chat"
          />
        </aside>
      </div>
    </section>
  );
}

function Hint({
  answer,
  category,
  elapsed,
  revealed,
}: {
  answer: string;
  category: string;
  elapsed: number;
  revealed: boolean;
}) {
  const { t } = useTranslation('shell');
  const chars = [...answer];
  // 第 45 秒揭示一个字，第 70 秒再揭示一个；至少留一个字不揭示。
  const shown = HINT_AT.filter((second, i) => elapsed >= second && chars.length > i + 1).length;
  return (
    <div
      className="dg-hint"
      aria-label={t('gameCenter.drawGuess.hintLabel', { count: chars.length, category })}
    >
      <span className="dg-hint-word" aria-hidden="true">
        {chars.map((char, i) => (
          <span data-open={revealed || i < shown || undefined} key={i}>
            {revealed || i < shown ? char : ''}
          </span>
        ))}
      </span>
      <span className="dg-hint-meta">
        {t('gameCenter.drawGuess.hintMeta', { count: chars.length, category })}
      </span>
    </div>
  );
}

function NowWorth({
  state,
  elapsed,
  rank,
  painter,
}: {
  state: ReturnType<typeof createRound>;
  elapsed: number;
  rank: number;
  painter: boolean;
}) {
  const { t } = useTranslation('shell');
  const self = state.guessers[USER_ID];
  let text: string;
  if (painter)
    text = t('gameCenter.drawGuess.worth.painter', {
      correct: state.correctCount,
      total: Object.keys(state.guessers).length,
    });
  else if (self?.correctAt !== undefined)
    text = t('gameCenter.drawGuess.worth.done', {
      points: timePoints(self.correctAt) + rankPoints(self.rank ?? 1),
    });
  else if (self && self.chancesLeft === 0) text = t('gameCenter.drawGuess.worth.out');
  else
    return (
      <p className="dg-worth">
        {t('gameCenter.drawGuess.worth.label')}
        <strong>+{timePoints(elapsed)}</strong>
        <span>{t('gameCenter.drawGuess.worth.time')}</span>
        <strong>+{rankPoints(rank)}</strong>
        <span>{t('gameCenter.drawGuess.worth.rank')}</span>
      </p>
    );
  return <p className="dg-worth">{text}</p>;
}

function InputBar({
  label,
  placeholder,
  disabled,
  tone,
  onSubmit,
}: {
  label: string;
  placeholder: string;
  disabled: boolean;
  tone: 'answer' | 'chat';
  onSubmit: (text: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [value, setValue] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim()) return;
    onSubmit(value);
    setValue('');
  };
  return (
    <form className="dg-input" data-tone={tone} onSubmit={submit}>
      <label>
        <span className="dg-input-label">{label}</span>
        <input
          disabled={disabled}
          maxLength={tone === 'answer' ? 20 : 40}
          onChange={(event) => setValue(event.target.value)}
          placeholder={placeholder}
          value={value}
        />
      </label>
      <button disabled={disabled || !value.trim()} type="submit">
        {tone === 'answer'
          ? t('gameCenter.drawGuess.submitAnswer')
          : t('gameCenter.drawGuess.send')}
      </button>
    </form>
  );
}

function Reveal({
  answer,
  scores,
  players,
  painterId,
  onNext,
}: {
  answer: string;
  scores: Record<string, PlayerRoundScore>;
  players: readonly DemoPlayer[];
  painterId: string;
  onNext: () => void;
}) {
  const { t } = useTranslation('shell');
  const [left, setLeft] = useState(REVEAL_SECONDS);
  const next = useRef(onNext);
  next.current = onNext;
  useEffect(() => {
    if (left <= 0) {
      next.current();
      return;
    }
    const timer = window.setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [left]);
  const guessers = players
    .filter((player) => player.id !== painterId)
    .sort((a, b) => (scores[a.id]?.place ?? 99) - (scores[b.id]?.place ?? 99));
  const painter = players.find((player) => player.id === painterId);
  const painterScore = scores[painterId];
  return (
    <div className="dg-reveal" role="dialog" aria-label={t('gameCenter.drawGuess.revealLabel')}>
      <p className="dg-eyebrow">{t('gameCenter.drawGuess.answerIs')}</p>
      <h2 className="dg-reveal-answer">{answer}</h2>
      <ol className="dg-reveal-list">
        {guessers.map((player, i) => {
          const score = scores[player.id];
          if (!score) return null;
          return (
            <li key={player.id} style={{ '--delay': `${i * 140}ms` } as CSSProperties}>
              <Avatar player={player} size="sm" />
              <span className="dg-reveal-name">{player.name}</span>
              {score.total > 0 ? (
                <span className="dg-reveal-detail">
                  {t('gameCenter.drawGuess.revealGuess', {
                    seconds: Math.round(score.correctAt ?? 0),
                    time: score.time,
                    rank: score.rank,
                  })}
                </span>
              ) : (
                <span className="dg-reveal-detail dg-muted">
                  {t('gameCenter.drawGuess.revealMiss')}
                </span>
              )}
              <strong>+{score.total}</strong>
            </li>
          );
        })}
        {painter && painterScore && (
          <li data-painter style={{ '--delay': `${guessers.length * 140}ms` } as CSSProperties}>
            <Avatar player={painter} size="sm" />
            <span className="dg-reveal-name">{painter.name}</span>
            <span className="dg-reveal-detail">
              {t('gameCenter.drawGuess.revealPainter', {
                share: painterScore.share,
                quick: painterScore.quick,
              })}
            </span>
            <strong>+{painterScore.total}</strong>
          </li>
        )}
      </ol>
      <button className="dg-primary" onClick={onNext} type="button">
        {t('gameCenter.drawGuess.next', { seconds: left })}
      </button>
    </div>
  );
}
