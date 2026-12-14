import { Pause, Pencil } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasDocument, CanvasEditor } from '@limea/plugin-api/canvas';
import {
  rankPoints,
  timePoints,
  timeTierIndex,
} from '../../../../../../shared/games/draw-guess/scoring';
import type {
  MatchView,
  RoundView,
  SeatScore,
} from '../../../../../../shared/games/draw-guess/view';
import { mountCanvas } from '../../../canvas/canvas-editor';
import { Feed } from './feed';
import type { MatchAction } from './match-client';
import { Avatar, PlayerRail, type PlayerFace } from './players';
import { drawSegments, toSnapshot } from './stroke-player';

const SAVE_DELAY_MS = 1500;

export interface SnapshotSource {
  capture(): Promise<string | undefined>;
}

export function RoundScreen({
  view,
  round,
  elapsed,
  faces,
  act,
  onDrawing,
  snapshotSource,
}: {
  view: MatchView;
  round: RoundView;
  elapsed: number;
  faces: Record<string, PlayerFace>;
  act: (action: MatchAction) => Promise<boolean>;
  onDrawing: (round: number, document: CanvasDocument) => void;
  snapshotSource: { current: SnapshotSource | undefined };
}) {
  const { t } = useTranslation('shell');
  const userPaints = round.painter === view.userSeat;
  const painter = view.seats.find((seat) => seat.id === round.painter);
  if (round.phase === 'choosing' && userPaints && round.choices)
    return (
      <WordChoice
        choices={round.choices}
        count={round.count}
        index={round.index}
        left={Math.max(0, Math.ceil((round.limit ?? 15) - elapsed))}
        onChoose={(choice) => void act({ op: 'choose-word', choice })}
      />
    );
  const self = round.guessers[view.userSeat];
  const userCanGuess =
    round.phase === 'drawing' &&
    self !== undefined &&
    self.correctAt === undefined &&
    self.chancesLeft > 0;
  const correct = Object.values(round.guessers).filter(
    (guesser) => guesser.rank !== undefined,
  ).length;
  const roundSeconds = view.roundSeconds;
  const remaining = Math.max(
    0,
    Math.ceil(roundSeconds - (round.phase === 'drawing' ? elapsed : roundSeconds)),
  );
  const tier = timeTierIndex(round.phase === 'drawing' ? elapsed : roundSeconds, roundSeconds);
  const progress =
    round.phase === 'drawing'
      ? Math.min(1, elapsed / roundSeconds)
      : round.phase === 'reveal'
        ? 1
        : 0;
  const totals = Object.fromEntries(
    view.seats.map((seat) => [seat.id, view.totals[seat.id]?.total ?? 0]),
  );
  return (
    <section className="dg-round" data-tier={tier < 2 ? 'high' : tier < 4 ? 'mid' : 'low'}>
      <header className="dg-round-head">
        <div className="dg-round-title">
          <span className="dg-eyebrow">
            {t('gameCenter.drawGuess.roundOf', { index: round.index + 1, count: round.count })}
          </span>
          <span className="dg-round-painter">
            {painter && <Avatar player={faces[painter.id] ?? painter} size="sm" />}
            {userPaints && round.answer
              ? t('gameCenter.drawGuess.youDraw', { word: round.answer })
              : t('gameCenter.drawGuess.painterDraws', { name: painter?.name ?? '' })}
          </span>
        </div>
        <Hint round={round} />
        <div className="dg-round-tools">
          <span className="dg-preview-label">
            {t('gameCenter.drawGuess.callsUsed', { count: view.modelCalls })}
          </span>
          <button className="dg-chip" onClick={() => void act({ op: 'pause' })} type="button">
            <Pause aria-hidden="true" size={14} />
            {t('gameCenter.drawGuess.pause')}
          </button>
        </div>
      </header>
      <div className="dg-round-body">
        <PlayerRail
          elapsed={elapsed}
          faces={faces}
          round={round}
          seats={view.seats}
          totals={totals}
        />
        <div className="dg-stage">
          <div
            className="dg-paper dg-taped"
            data-editable={userPaints || undefined}
            style={{ '--dg-progress': String(progress) } as CSSProperties}
          >
            {userPaints ? (
              <UserCanvas
                onChange={(document) => onDrawing(round.index, document)}
                readOnly={round.phase !== 'drawing'}
                snapshotSource={snapshotSource}
              />
            ) : (
              <Playback
                elapsed={round.phase === 'drawing' ? elapsed : Infinity}
                round={round}
                snapshotSource={snapshotSource}
              />
            )}
            <span aria-hidden="true" className="dg-countdown" />
            {round.phase === 'choosing' && !userPaints && (
              <div className="dg-thinking">
                <Pencil aria-hidden="true" size={28} />
                <p>{t('gameCenter.drawGuess.thinking', { name: painter?.name ?? '' })}</p>
              </div>
            )}
            {round.phase === 'reveal' && round.scores && (
              <Reveal
                faces={faces}
                left={Math.max(0, Math.ceil((round.limit ?? 6) - elapsed))}
                round={round}
                scores={round.scores}
                view={view}
              />
            )}
          </div>
          <div className="dg-stage-foot">
            {round.phase === 'drawing' && (
              <span
                className="dg-timer"
                aria-label={t('gameCenter.drawGuess.timeLeft', { seconds: remaining })}
              >
                {remaining}
                <small>s</small>
              </span>
            )}
            <NowWorth
              correct={correct}
              elapsed={elapsed}
              guessers={Object.keys(round.guessers).length}
              painter={userPaints}
              phase={round.phase}
              roundSeconds={roundSeconds}
              self={self}
            />
          </div>
        </div>
        <aside className="dg-side">
          <Feed faces={faces} items={round.feed} seats={view.seats} />
          <InputBar
            disabled={!userCanGuess}
            label={t('gameCenter.drawGuess.answerLabel')}
            maxLength={20}
            onSubmit={(text) => act({ op: 'guess', text })}
            placeholder={
              userCanGuess
                ? t('gameCenter.drawGuess.answerPlaceholder', { count: self.chancesLeft })
                : t('gameCenter.drawGuess.answerClosed')
            }
            tone="answer"
          />
          <InputBar
            disabled={view.status !== 'active'}
            label={t('gameCenter.drawGuess.chatLabel')}
            maxLength={40}
            onSubmit={(text) => act({ op: 'chat', text })}
            placeholder={t('gameCenter.drawGuess.chatPlaceholder')}
            tone="chat"
          />
        </aside>
      </div>
    </section>
  );
}

/** 角色作画：按时间线逐笔播放，笔尖跟着当前那一笔走。 */
function Playback({
  round,
  elapsed,
  snapshotSource,
}: {
  round: RoundView;
  elapsed: number;
  snapshotSource: { current: SnapshotSource | undefined };
}) {
  const { t } = useTranslation('shell');
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pen, setPen] = useState<{ x: number; y: number }>();
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    setPen(drawSegments(context, round.segments, elapsed));
  }, [elapsed, round.segments]);
  useEffect(() => {
    snapshotSource.current = {
      capture: async () => (canvas.current ? toSnapshot(canvas.current) : undefined),
    };
    return () => {
      snapshotSource.current = undefined;
    };
  }, [snapshotSource]);
  return (
    <>
      <canvas
        aria-label={t('gameCenter.drawGuess.canvasLabel')}
        height={600}
        ref={canvas}
        width={800}
      />
      {pen && (
        <span
          aria-hidden="true"
          className="dg-pen"
          style={{ left: `${(pen.x / 800) * 100}%`, top: `${(pen.y / 600) * 100}%` }}
        >
          <Pencil size={22} />
        </span>
      )}
      {round.skipped && <p className="dg-skipped">{t('gameCenter.drawGuess.skipped')}</p>}
    </>
  );
}

/** 用户作画：共享画板；每次改动最多等 1.5 秒存到后台。 */
function UserCanvas({
  readOnly,
  onChange,
  snapshotSource,
}: {
  readOnly: boolean;
  onChange: (document: CanvasDocument) => void;
  snapshotSource: { current: SnapshotSource | undefined };
}) {
  const { i18n } = useTranslation('shell');
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<CanvasEditor>(undefined);
  const latest = useRef<CanvasDocument>({ version: 1, shapes: [] });
  const save = useRef(onChange);
  save.current = onChange;
  useEffect(() => {
    if (!host.current) return;
    let timer = 0;
    let pending: CanvasDocument | undefined;
    const flush = () => {
      if (pending) save.current(pending);
      pending = undefined;
    };
    // 每次挂载都用一个新的子节点：画板会在宿主上建影子根，同一节点不能建两次
    //（开发模式下效果会执行两次，语言切换也会重新挂载）。
    const mount = document.createElement('div');
    host.current.append(mount);
    const instance = mountCanvas(mount, {
      document: latest.current,
      readOnly: false,
      language: i18n.language,
      onChange: (document) => {
        latest.current = document;
        pending = document;
        window.clearTimeout(timer);
        timer = window.setTimeout(flush, SAVE_DELAY_MS);
      },
    });
    editor.current = instance;
    snapshotSource.current = {
      capture: async () => toSnapshot(instance.snapshot().dataUrl),
    };
    return () => {
      window.clearTimeout(timer);
      flush();
      snapshotSource.current = undefined;
      editor.current = undefined;
      // 画板内部有自己的 React 根，放到本次提交之后再卸载，避免同步卸载正在渲染的根。
      window.setTimeout(() => {
        instance.destroy();
        mount.remove();
      });
    };
  }, [i18n.language, snapshotSource]);
  useEffect(() => {
    editor.current?.setReadOnly(readOnly);
    if (readOnly && editor.current) save.current(editor.current.getDocument());
  }, [readOnly]);
  return <div className="dg-editor" ref={host} />;
}

function WordChoice({
  choices,
  index,
  count,
  left,
  onChoose,
}: {
  choices: readonly { answer: string; category: string }[];
  index: number;
  count: number;
  left: number;
  onChoose: (choice: number) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <section className="dg-choose">
      <p className="dg-eyebrow">{t('gameCenter.drawGuess.roundOf', { index: index + 1, count })}</p>
      <h2>{t('gameCenter.drawGuess.chooseTitle')}</h2>
      <p className="dg-muted">{t('gameCenter.drawGuess.chooseHint', { seconds: left })}</p>
      <div className="dg-choose-list">
        {choices.map((choice, position) => (
          <button key={choice.answer} onClick={() => onChoose(position)} type="button">
            <strong>{choice.answer}</strong>
            <span>{choice.category}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Hint({ round }: { round: RoundView }) {
  const { t } = useTranslation('shell');
  const hint = round.hint;
  if (!hint) return <div className="dg-hint" />;
  const chars = round.answer ? [...round.answer] : hint.revealed;
  return (
    <div
      className="dg-hint"
      aria-label={t('gameCenter.drawGuess.hintLabel', {
        count: hint.length,
        category: hint.category,
      })}
    >
      <span className="dg-hint-word" aria-hidden="true">
        {chars.map((char, i) => (
          <span data-open={char ? true : undefined} key={i}>
            {char ?? ''}
          </span>
        ))}
      </span>
      <span className="dg-hint-meta">
        {t('gameCenter.drawGuess.hintMeta', { count: hint.length, category: hint.category })}
      </span>
    </div>
  );
}

function NowWorth({
  self,
  elapsed,
  correct,
  guessers,
  painter,
  phase,
  roundSeconds,
}: {
  self: RoundView['guessers'][string] | undefined;
  elapsed: number;
  correct: number;
  guessers: number;
  painter: boolean;
  phase: RoundView['phase'];
  roundSeconds: number;
}) {
  const { t } = useTranslation('shell');
  let text: string;
  if (painter) text = t('gameCenter.drawGuess.worth.painter', { correct, total: guessers });
  else if (self?.correctAt !== undefined)
    text = t('gameCenter.drawGuess.worth.done', {
      points: timePoints(self.correctAt, roundSeconds) + rankPoints(self.rank ?? 1),
    });
  else if (self && self.chancesLeft === 0) text = t('gameCenter.drawGuess.worth.out');
  else if (phase === 'reveal') return null;
  else if (phase !== 'drawing') text = t('gameCenter.drawGuess.worth.waiting');
  else
    return (
      <p className="dg-worth">
        {t('gameCenter.drawGuess.worth.label')}
        <strong>+{timePoints(elapsed, roundSeconds)}</strong>
        <span>{t('gameCenter.drawGuess.worth.time')}</span>
        <strong>+{rankPoints(correct + 1)}</strong>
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
  maxLength,
  onSubmit,
}: {
  label: string;
  placeholder: string;
  disabled: boolean;
  tone: 'answer' | 'chat';
  maxLength: number;
  onSubmit: (text: string) => Promise<boolean>;
}) {
  const { t } = useTranslation('shell');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = value.trim();
    if (!text || busy) return;
    setBusy(true);
    const ok = await onSubmit(text);
    setBusy(false);
    if (ok) setValue('');
  };
  return (
    <form className="dg-input" data-tone={tone} onSubmit={(event) => void submit(event)}>
      <label>
        <span className="dg-input-label">{label}</span>
        <input
          disabled={disabled}
          maxLength={maxLength}
          onChange={(event) => setValue(event.target.value)}
          placeholder={placeholder}
          value={value}
        />
      </label>
      <button disabled={disabled || busy || !value.trim()} type="submit">
        {tone === 'answer'
          ? t('gameCenter.drawGuess.submitAnswer')
          : t('gameCenter.drawGuess.send')}
      </button>
    </form>
  );
}

function Reveal({
  view,
  round,
  scores,
  faces,
  left,
}: {
  view: MatchView;
  round: RoundView;
  scores: Record<string, SeatScore>;
  faces: Record<string, PlayerFace>;
  left: number;
}) {
  const { t } = useTranslation('shell');
  const guessers = view.seats
    .filter((seat) => seat.id !== round.painter)
    .sort((a, b) => (scores[a.id]?.place ?? 99) - (scores[b.id]?.place ?? 99));
  const painter = view.seats.find((seat) => seat.id === round.painter);
  const painterScore = scores[round.painter];
  const remarkSeat = round.remark
    ? view.seats.find((seat) => seat.id === round.remark?.seat)
    : undefined;
  return (
    <div className="dg-reveal" role="dialog" aria-label={t('gameCenter.drawGuess.revealLabel')}>
      <p className="dg-eyebrow">
        {round.skipped ? t('gameCenter.drawGuess.skipped') : t('gameCenter.drawGuess.answerIs')}
      </p>
      <h2 className="dg-reveal-answer">{round.answer}</h2>
      <ol className="dg-reveal-list">
        {guessers.map((seat, i) => {
          const score = scores[seat.id];
          if (!score) return null;
          return (
            <li key={seat.id} style={{ '--delay': `${i * 140}ms` } as CSSProperties}>
              <Avatar player={faces[seat.id] ?? seat} size="sm" />
              <span className="dg-reveal-name">{seat.name}</span>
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
            <Avatar player={faces[painter.id] ?? painter} size="sm" />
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
      {round.remark && remarkSeat && (
        <p className="dg-remark">
          <Avatar player={faces[remarkSeat.id] ?? remarkSeat} size="sm" />
          {round.remark.text}
        </p>
      )}
      <p className="dg-muted">{t('gameCenter.drawGuess.nextIn', { seconds: left })}</p>
    </div>
  );
}
