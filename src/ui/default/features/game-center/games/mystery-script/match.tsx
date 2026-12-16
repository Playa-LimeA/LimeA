import { AtSign, Pause, Play, Send } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import type { GameCharacterOption } from '../../../../../../shared/contracts/game-center';
import type {
  MysteryLineView,
  MysteryMatchView,
  MysteryReview,
  MysteryScopeView,
  MysterySeatView,
} from '../../../../../../shared/games/mystery-script/view';
import { useGameAudio } from '../../audio/audio-context';
import { createSpeechPlayer } from '../undercover/speech-player';
import { usePauseOnLeave } from '../use-pause-on-leave';
import { actionId, errorText, request, useMysteryMatch } from './match-client';

const STEP_LABEL: Record<
  string,
  | 'stepRead'
  | 'stepNarrate'
  | 'stepDiscuss'
  | 'stepRound'
  | 'stepGroups'
  | 'stepPerform'
  | 'stepChoice'
  | 'stepEnding'
> = {
  read: 'stepRead',
  narrate: 'stepNarrate',
  clues: 'stepNarrate',
  discuss: 'stepDiscuss',
  round: 'stepRound',
  groups: 'stepGroups',
  perform: 'stepPerform',
  choice: 'stepChoice',
  ending: 'stepEnding',
};

function Avatar({
  seat,
  characters,
}: {
  seat: MysterySeatView | undefined;
  characters: GameCharacterOption[];
}) {
  const character = characters.find((item) => item.characterId === seat?.characterId);
  const image = seat?.portrait ?? character?.avatar ?? null;
  return (
    <span className="ms-avatar" style={{ borderColor: seat?.color ?? 'var(--ms-line)' }}>
      {image ? <img alt="" draggable={false} src={image} /> : [...(seat?.roleName ?? '主')][0]}
    </span>
  );
}

function Line({
  line,
  seats,
  characters,
  hostName,
  userSeat,
}: {
  line: MysteryLineView;
  seats: MysterySeatView[];
  characters: GameCharacterOption[];
  hostName: string;
  userSeat: string;
}) {
  const { t } = useTranslation();
  const seat = seats.find((item) => item.id === line.seatId);
  const to = seats.find((item) => item.id === line.addressee);
  if (line.kind === 'narrate')
    return (
      <li className="ms-line ms-line-narrate">
        <span className="ms-line-host">
          {t('gameCenter.mysteryScript.host')} · {hostName}
        </span>
        <p>{line.content}</p>
      </li>
    );
  return (
    <li
      className="ms-line"
      data-kind={line.kind}
      data-mine={line.seatId === userSeat || undefined}
      data-host={!seat || undefined}
    >
      <Avatar characters={characters} seat={seat} />
      <div className="ms-line-body">
        <span className="ms-line-who">
          {seat
            ? `${seat.roleName}（${seat.name}）`
            : `${t('gameCenter.mysteryScript.host')} · ${hostName}`}
          {to ? <span className="ms-line-to"> → {to.roleName}</span> : null}
          {line.kind === 'report' ? (
            <span className="ms-tag">{t('gameCenter.mysteryScript.reportTitle')}</span>
          ) : null}
        </span>
        <p>{line.content}</p>
      </div>
    </li>
  );
}

function Composer({
  seats,
  userSeat,
  scope,
  disabled,
  onSay,
  onPass,
}: {
  seats: MysterySeatView[];
  userSeat: string;
  scope: MysteryScopeView;
  disabled: boolean;
  onSay: (text: string, to: string | null) => Promise<boolean>;
  onPass: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [to, setTo] = useState<string | null>(null);
  const members = seats.filter((seat) => scope.members.includes(seat.id) && seat.id !== userSeat);
  const asking = scope.addressee === userSeat;
  const myTurn = scope.mode === 'round' && scope.turn === userSeat;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    if (await onSay(value, to)) {
      setText('');
      setTo(null);
    }
  };
  if (scope.done)
    return (
      <p className="ms-muted ms-composer-note">
        {t(
          scope.mode === 'round'
            ? 'gameCenter.mysteryScript.roundDone'
            : 'gameCenter.mysteryScript.limitReached',
        )}
      </p>
    );
  return (
    <form className="ms-composer" onSubmit={(event) => void submit(event)}>
      <label className="ms-mention">
        <AtSign aria-hidden="true" size={15} />
        <span className="ms-visually-hidden">{t('gameCenter.mysteryScript.mention')}</span>
        <select onChange={(event) => setTo(event.target.value || null)} value={to ?? ''}>
          <option value="">{t('gameCenter.mysteryScript.nobody')}</option>
          {members.map((seat) => (
            <option key={seat.id} value={seat.role}>
              {seat.roleName}
            </option>
          ))}
        </select>
      </label>
      <input
        aria-label={t('gameCenter.mysteryScript.inputPlaceholder')}
        maxLength={300}
        onChange={(event) => setText(event.target.value)}
        placeholder={t('gameCenter.mysteryScript.inputPlaceholder')}
        value={text}
      />
      <button className="ms-primary ms-small" disabled={disabled || !text.trim()} type="submit">
        <Send aria-hidden="true" size={15} />
        {t('gameCenter.mysteryScript.send')}
      </button>
      {asking || myTurn ? (
        <button className="ms-ghost ms-small" disabled={disabled} onClick={onPass} type="button">
          {t(myTurn ? 'gameCenter.mysteryScript.skipTurn' : 'gameCenter.mysteryScript.pass')}
        </button>
      ) : null}
    </form>
  );
}

/** 讨论进度和“下一位”：用户看完（或听完）一句，后台才放出下一句。 */
function ScopeStatus({
  scope,
  userSeat,
  seatName,
  onNext,
}: {
  scope: MysteryScopeView;
  userSeat: string;
  seatName: (id: string | null) => string;
  onNext: () => void;
}) {
  const { t } = useTranslation();
  let status: React.ReactNode = null;
  if (scope.awaiting && !scope.done)
    status = (
      <button className="ms-primary ms-small" onClick={onNext} type="button">
        {t('gameCenter.mysteryScript.nextSpeaker')}
      </button>
    );
  else if (scope.thinking)
    status = (
      <p className="ms-thinking">
        {t('gameCenter.mysteryScript.thinking', { name: seatName(scope.thinking) })}
      </p>
    );
  else if (scope.mode === 'round' && scope.turn)
    status = (
      <p className="ms-asking">
        {scope.turn === userSeat
          ? t('gameCenter.mysteryScript.roundYou')
          : t('gameCenter.mysteryScript.roundTurn', { name: seatName(scope.turn) })}
      </p>
    );
  return (
    <div className="ms-scope-status">
      <span className="ms-muted">
        {t('gameCenter.mysteryScript.lineProgress', { lines: scope.lines, max: scope.maxLines })}
      </span>
      {status}
    </div>
  );
}

/** 用户所在讨论范围里等确认的发言行号。 */
function awaitingOf(view: MysteryMatchView): number | null {
  const { stage } = view;
  const own =
    stage.type === 'discuss'
      ? stage.scope
      : stage.type === 'groups' && stage.phase === 'talk'
        ? stage.scopes.find((scope) => scope.members.includes(view.userSeat))
        : undefined;
  return own?.awaiting ?? null;
}

function PauseCountdown({ seconds, onDone }: { seconds: number; onDone: () => void }) {
  const { t } = useTranslation();
  const [left, setLeft] = useState(seconds);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (left <= 0) {
      done.current();
      return;
    }
    const timer = window.setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [left]);
  return (
    <p className="ms-pause-note">
      {t('gameCenter.mysteryScript.pause')} {left > 0 ? left : ''}
    </p>
  );
}

function ReviewPanel({ services, view }: { services: DesktopApi; view: MysteryMatchView }) {
  const { t } = useTranslation();
  const [review, setReview] = useState<MysteryReview>();
  useEffect(() => {
    void request(services, { op: 'review', matchId: view.id })
      .then((response) => response.op === 'mystery-review' && setReview(response.review))
      .catch(() => undefined);
  }, [services, view.id]);
  if (!review) return null;
  return (
    <section className="ms-review">
      <h2 className="ms-section">{t('gameCenter.mysteryScript.reviewChoices')}</h2>
      <ul className="ms-review-choices">
        {view.seats.map((seat) => {
          const choice = review.choices[seat.id];
          return (
            <li key={seat.id}>
              <strong>{seat.roleName}</strong>（{seat.name}）：{choice?.option ?? '—'}
              {choice?.auto ? (
                <span className="ms-tag">{t('gameCenter.mysteryScript.autoChosen')}</span>
              ) : null}
              {choice?.note ? <q>{choice.note}</q> : null}
            </li>
          );
        })}
      </ul>
      <h2 className="ms-section">{t('gameCenter.mysteryScript.reviewBooks')}</h2>
      {review.books.map((book) => {
        const seat = view.seats.find((item) => item.id === book.seatId);
        return (
          <details className="ms-review-book" key={book.seatId}>
            <summary>
              {seat?.roleName}（{seat?.name}）
            </summary>
            {book.fragments.map((fragment) => (
              <article key={fragment.title}>
                <h3>{fragment.title}</h3>
                <p>{fragment.text}</p>
              </article>
            ))}
          </details>
        );
      })}
    </section>
  );
}

export function MatchScreen({
  services,
  initial,
  characters,
  readAloud,
  onExit,
}: {
  services: DesktopApi;
  initial: MysteryMatchView;
  characters: GameCharacterOption[];
  readAloud: boolean;
  onExit: () => void;
}) {
  const { t } = useTranslation();
  const audio = useGameAudio();
  const match = useMysteryMatch(services, initial);
  const { view, send, busy } = match;
  const [seenFragments] = useState(() => new Set(initial.book.map((item) => item.id)));
  const [bookIndex, setBookIndex] = useState(() => Math.max(0, initial.book.length - 1));
  const [selectedClue, setSelectedClue] = useState<string | null>(null);
  const logRef = useRef<HTMLOListElement>(null);

  const latest = match.latest;
  usePauseOnLeave(() => {
    if (latest.current.status === 'active')
      void request(services, { op: 'pause', matchId: latest.current.id }).catch(() => undefined);
  });

  // 朗读：按顺序读新出现的角色发言和旁白，自己的话不读；读完正在等确认的那句就自动下一位。
  const queue = useRef<number[]>([]);
  const speech = useMemo(
    () =>
      readAloud
        ? createSpeechPlayer(services, (playing) => audio.duck('speech', playing), 'mystery-script')
        : null,
    [audio, readAloud, services],
  );
  useEffect(() => () => void speech?.dispose(), [speech]);
  // 用户看完一句：告诉后台放出下一句。朗读结束和点“下一位”都走这里；
  // 重复或过期的确认后台会拒绝，忽略即可，新视图随事件到达。
  const confirm = useRef((lineNo: number) => {
    void request(services, {
      op: 'next',
      matchId: latest.current.id,
      lineNo,
      clientActionId: actionId(),
    }).catch(() => undefined);
  });
  const acknowledge = (lineNo: number) => {
    queue.current = [];
    void speech?.stop();
    confirm.current(lineNo);
  };
  const spoken = useRef(new Set(initial.lines.map((line) => line.lineNo)));
  const reading = useRef(false);
  useEffect(() => {
    if (!speech || view.status !== 'active') return;
    for (const line of view.lines)
      if (!spoken.current.has(line.lineNo)) {
        spoken.current.add(line.lineNo);
        if (line.seatId !== view.userSeat) queue.current.push(line.lineNo);
      }
    if (reading.current) return;
    reading.current = true;
    void (async () => {
      while (queue.current.length) {
        const next = queue.current.shift()!;
        const result = await speech.speak(view.id, next);
        // 朗读失败时不自动继续，留给用户点“下一位”。
        if (result === 'played' && awaitingOf(latest.current) === next) confirm.current(next);
      }
      reading.current = false;
    })();
  }, [latest, speech, view.id, view.lines, view.status, view.userSeat]);
  useEffect(() => {
    if (view.status !== 'active') {
      queue.current = [];
      void speech?.stop();
    }
  }, [speech, view.status]);

  useEffect(() => {
    if (view.book.length - 1 > bookIndex && view.book.some((item) => !seenFragments.has(item.id)))
      setBookIndex(view.book.length - 1);
  }, [bookIndex, seenFragments, view.book]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' });
  }, [view.lines.length]);

  const stage = view.stage;
  const ownScope: MysteryScopeView | undefined =
    stage.type === 'discuss'
      ? stage.scope
      : stage.type === 'groups'
        ? stage.scopes.find((scope) => scope.members.includes(view.userSeat))
        : undefined;
  const visibleLines = view.lines.filter((line) =>
    stage.type === 'groups' && stage.phase === 'talk' && ownScope
      ? line.stepId !== view.step.id || line.scope === ownScope.scope || line.scope === 'public'
      : true,
  );
  const seatName = (id: string | null | undefined) =>
    view.seats.find((seat) => seat.id === id)?.roleName ?? '';
  const advance = () => void send({ op: 'advance', matchId: view.id, clientActionId: actionId() });
  const fragment = view.book[bookIndex];

  let actions: React.ReactNode = null;
  if (view.status === 'active' && !view.finished) {
    switch (stage.type) {
      case 'read':
        actions = (
          <button className="ms-primary" disabled={busy} onClick={advance} type="button">
            {t('gameCenter.mysteryScript.readDone')}
          </button>
        );
        break;
      case 'narrate':
        actions = (
          <button className="ms-primary" disabled={busy} onClick={advance} type="button">
            {t('gameCenter.mysteryScript.continue')}
          </button>
        );
        break;
      case 'discuss':
        actions = (
          <>
            <ScopeStatus
              onNext={() => stage.scope.awaiting && acknowledge(stage.scope.awaiting)}
              scope={stage.scope}
              seatName={seatName}
              userSeat={view.userSeat}
            />
            {stage.scope.mode !== 'round' && stage.scope.addressee === view.userSeat ? (
              <p className="ms-asking">
                {t('gameCenter.mysteryScript.addressedYou', {
                  name:
                    seatName(
                      [...view.lines].reverse().find((line) => line.addressee === view.userSeat)
                        ?.seatId,
                    ) || t('gameCenter.mysteryScript.host'),
                })}
              </p>
            ) : null}
            <Composer
              disabled={busy}
              onPass={() => void send({ op: 'pass', matchId: view.id, clientActionId: actionId() })}
              onSay={(text, to) =>
                send({ op: 'say', matchId: view.id, text, to, clientActionId: actionId() })
              }
              scope={stage.scope}
              seats={view.seats}
              userSeat={view.userSeat}
            />
            <button
              className={stage.scope.done ? 'ms-primary' : 'ms-ghost'}
              disabled={busy}
              onClick={advance}
              type="button"
            >
              {t(
                stage.scope.done
                  ? 'gameCenter.mysteryScript.continue'
                  : 'gameCenter.mysteryScript.endDiscussion',
              )}
            </button>
          </>
        );
        break;
      case 'groups':
        if (stage.phase === 'choose')
          actions = (
            <div className="ms-choose-group">
              <p>{t('gameCenter.mysteryScript.chooseGroup')}</p>
              {Array.from({ length: stage.groupCount }, (_, index) => (
                <button
                  className="ms-primary ms-small"
                  disabled={busy}
                  key={index}
                  onClick={() =>
                    void send({
                      op: 'choose-group',
                      matchId: view.id,
                      group: index,
                      clientActionId: actionId(),
                    })
                  }
                  type="button"
                >
                  {t('gameCenter.mysteryScript.groupName', { index: index + 1 })}
                </button>
              ))}
            </div>
          );
        else if (stage.phase === 'talk' && ownScope) {
          const away = stage.scopes.filter((scope) => scope.scope !== ownScope.scope);
          actions = (
            <>
              <p className="ms-muted">
                {t('gameCenter.mysteryScript.groupName', {
                  index: Number(ownScope.scope.split(':')[1]) + 1,
                })}
                ：{ownScope.members.map((id) => seatName(id)).join('、')}
                {' · '}
                {t('gameCenter.mysteryScript.groupAway', {
                  count: away.reduce((sum, scope) => sum + scope.lines, 0),
                })}
              </p>
              <ScopeStatus
                onNext={() => ownScope.awaiting && acknowledge(ownScope.awaiting)}
                scope={ownScope}
                seatName={seatName}
                userSeat={view.userSeat}
              />
              <Composer
                disabled={busy}
                onPass={() =>
                  void send({ op: 'pass', matchId: view.id, clientActionId: actionId() })
                }
                onSay={(text, to) =>
                  send({ op: 'say', matchId: view.id, text, to, clientActionId: actionId() })
                }
                scope={ownScope}
                seats={view.seats}
                userSeat={view.userSeat}
              />
              {!ownScope.done ? (
                <button className="ms-ghost" disabled={busy} onClick={advance} type="button">
                  {t('gameCenter.mysteryScript.endDiscussion')}
                </button>
              ) : null}
            </>
          );
        } else if (stage.phase === 'report')
          actions =
            stage.reporter === view.userSeat ? (
              <ReportBox
                disabled={busy}
                onSubmit={(text) =>
                  void send({ op: 'report', matchId: view.id, text, clientActionId: actionId() })
                }
              />
            ) : (
              <p className="ms-thinking">
                {t('gameCenter.mysteryScript.reportWaiting', { name: seatName(stage.reporter) })}
              </p>
            );
        break;
      case 'perform':
        actions =
          stage.action?.kind === 'pause' ? (
            <PauseCountdown key={view.sequence} onDone={advance} seconds={stage.action.seconds} />
          ) : (
            <>
              <p className="ms-muted">
                {stage.action?.kind === 'recite' && stage.action.seat === view.userSeat
                  ? t('gameCenter.mysteryScript.reciteYou')
                  : t('gameCenter.mysteryScript.reciteOther', {
                      name: seatName(stage.action?.kind === 'recite' ? stage.action.seat : null),
                    })}
              </p>
              <button className="ms-primary" disabled={busy} onClick={advance} type="button">
                {t('gameCenter.mysteryScript.continue')}
              </button>
            </>
          );
        break;
      case 'choice':
        actions = (
          <ChoiceBox
            busy={busy}
            matchId={view.id}
            send={send}
            stage={stage}
            total={view.seats.length}
          />
        );
        break;
      case 'ending':
        actions = (
          <button className="ms-primary" disabled={busy} onClick={advance} type="button">
            {t('gameCenter.mysteryScript.continue')}
          </button>
        );
        break;
      case 'memory':
        actions = (
          <p className="ms-thinking">
            {t('gameCenter.mysteryScript.memory', { count: stage.pending })}
          </p>
        );
        break;
    }
  }

  const clue = view.clues.find((item) => item.id === selectedClue);

  return (
    <div className="ms-match">
      <header className="ms-topbar">
        <strong>{view.script.title}</strong>
        <span className="ms-muted">
          {view.act.count
            ? t('gameCenter.mysteryScript.act', {
                index: view.act.index + 1,
                count: view.act.count,
              })
            : ''}
          {view.act.title ? ` · ${view.act.title}` : ''}
          {' · '}
          {view.step.title ??
            t(
              `gameCenter.mysteryScript.${stage.type === 'memory' ? 'stepMemory' : (STEP_LABEL[view.step.type] ?? 'stepRead')}`,
            )}
        </span>
        {view.status === 'active' ? (
          <button
            aria-label={t('gameCenter.mysteryScript.paused')}
            className="ms-icon-button"
            onClick={() => void send({ op: 'pause', matchId: view.id })}
            type="button"
          >
            <Pause aria-hidden="true" size={16} />
          </button>
        ) : null}
      </header>

      <aside className="ms-book" aria-label={t('gameCenter.mysteryScript.myBook')}>
        <h2 className="ms-section">{t('gameCenter.mysteryScript.myBook')}</h2>
        <div className="ms-book-tabs" role="tablist">
          {view.book.map((item, index) => (
            <button
              aria-selected={index === bookIndex}
              key={item.id}
              onClick={() => {
                seenFragments.add(item.id);
                setBookIndex(index);
              }}
              role="tab"
              type="button"
            >
              {item.title}
              {!seenFragments.has(item.id) ? (
                <span className="ms-dot">{t('gameCenter.mysteryScript.newFragment')}</span>
              ) : null}
            </button>
          ))}
        </div>
        {fragment ? (
          <article className="ms-book-page">
            <p className="ms-book-text">{fragment.text}</p>
            {fragment.advice ? (
              <div className="ms-guide">
                <strong>{t('gameCenter.mysteryScript.advice')}</strong>
                <p>{fragment.advice}</p>
              </div>
            ) : null}
            {fragment.holds.length ? (
              <div className="ms-guide ms-guide-hold">
                <strong>{t('gameCenter.mysteryScript.holds')}</strong>
                <ul>
                  {fragment.holds.map((hold) => (
                    <li key={hold}>{hold}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </article>
        ) : null}
      </aside>

      <main className="ms-stage">
        {stage.type === 'ending' ? (
          <div className="ms-ending">
            {stage.parts.map((part) => (
              <section key={part.id}>
                {part.title ? <h2>{part.title}</h2> : null}
                <p>{part.text}</p>
              </section>
            ))}
          </div>
        ) : (
          <ol className="ms-log" ref={logRef}>
            {visibleLines.map((line) => (
              <Line
                characters={characters}
                hostName={view.script.hostName}
                key={line.lineNo}
                line={line}
                seats={view.seats}
                userSeat={view.userSeat}
              />
            ))}
          </ol>
        )}
        {view.finished ? (
          <div className="ms-finished">
            <h2>{t('gameCenter.mysteryScript.finished')}</h2>
            <ReviewPanel services={services} view={view} />
            <button className="ms-primary" onClick={onExit} type="button">
              {t('gameCenter.mysteryScript.backHome')}
            </button>
          </div>
        ) : (
          <div className="ms-actions">{actions}</div>
        )}
      </main>

      <aside className="ms-clues" aria-label={t('gameCenter.mysteryScript.clues')}>
        <h2 className="ms-section">{t('gameCenter.mysteryScript.clues')}</h2>
        {view.clues.length === 0 ? (
          <p className="ms-muted">{t('gameCenter.mysteryScript.noClues')}</p>
        ) : null}
        <ul className="ms-clue-list">
          {[...view.clues].reverse().map((item) => (
            <li key={item.id}>
              <button
                aria-expanded={selectedClue === item.id}
                className="ms-clue"
                data-current={item.act === view.act.index || undefined}
                onClick={() => setSelectedClue(selectedClue === item.id ? null : item.id)}
                type="button"
              >
                {item.image ? <img alt="" draggable={false} src={item.image} /> : null}
                <span className="ms-clue-id">{item.id}</span>
                <span className="ms-clue-title">{item.title}</span>
              </button>
              {clue?.id === item.id ? <p className="ms-clue-text">{item.text}</p> : null}
            </li>
          ))}
        </ul>
      </aside>

      {match.error ? (
        <p className="ms-toast" role="alert">
          {errorText(t, match.error)}
        </p>
      ) : null}
      {view.status === 'paused' ? (
        <div className="ms-overlay" role="dialog" aria-label={t('gameCenter.mysteryScript.paused')}>
          <div className="ms-overlay-sheet">
            <h2>{t('gameCenter.mysteryScript.paused')}</h2>
            <p className="ms-muted">
              {view.unavailable
                ? t('gameCenter.mysteryScript.unavailable')
                : t('gameCenter.mysteryScript.pausedHint')}
            </p>
            <div className="ms-overlay-actions">
              <button
                className="ms-primary"
                onClick={() => void send({ op: 'resume', matchId: view.id })}
                type="button"
              >
                <Play aria-hidden="true" size={16} />
                {t('gameCenter.mysteryScript.resume')}
              </button>
              <button
                className="ms-ghost"
                onClick={() => void send({ op: 'abandon', matchId: view.id }).then(onExit)}
                type="button"
              >
                {t('gameCenter.mysteryScript.abandon')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ReportBox({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (text: string | null) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  return (
    <div className="ms-report">
      <p>{t('gameCenter.mysteryScript.reportYours')}</p>
      <textarea
        aria-label={t('gameCenter.mysteryScript.reportPlaceholder')}
        maxLength={300}
        onChange={(event) => setText(event.target.value)}
        placeholder={t('gameCenter.mysteryScript.reportPlaceholder')}
        rows={3}
        value={text}
      />
      <div className="ms-row">
        <button
          className="ms-primary ms-small"
          disabled={disabled || !text.trim()}
          onClick={() => onSubmit(text.trim())}
          type="button"
        >
          {t('gameCenter.mysteryScript.reportSend')}
        </button>
        <button
          className="ms-ghost ms-small"
          disabled={disabled}
          onClick={() => onSubmit(null)}
          type="button"
        >
          {t('gameCenter.mysteryScript.reportSkip')}
        </button>
      </div>
    </div>
  );
}

function ChoiceBox({
  stage,
  matchId,
  send,
  busy,
  total,
}: {
  stage: Extract<MysteryMatchView['stage'], { type: 'choice' }>;
  matchId: string;
  send: ReturnType<typeof useMysteryMatch>['send'];
  busy: boolean;
  total: number;
}) {
  const { t } = useTranslation();
  const [option, setOption] = useState<string>();
  const [note, setNote] = useState('');
  if (stage.mine)
    return (
      <p className="ms-thinking">
        {t('gameCenter.mysteryScript.submitted', { count: stage.submitted.length, total })}
      </p>
    );
  return (
    <div className="ms-choice">
      <h3>{t('gameCenter.mysteryScript.choicePrompt')}</h3>
      <p>{stage.prompt}</p>
      <div className="ms-choice-options" role="radiogroup">
        {stage.options.map((item) => (
          <button
            aria-checked={option === item.id}
            className="ms-choice-option"
            data-chosen={option === item.id || undefined}
            key={item.id}
            onClick={() => setOption(item.id)}
            role="radio"
            type="button"
          >
            <strong>{item.id}</strong>
            <span>{item.text}</span>
          </button>
        ))}
      </div>
      {stage.noteMaxChars > 0 ? (
        <input
          aria-label={t('gameCenter.mysteryScript.notePlaceholder', { count: stage.noteMaxChars })}
          maxLength={stage.noteMaxChars}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t('gameCenter.mysteryScript.notePlaceholder', { count: stage.noteMaxChars })}
          value={note}
        />
      ) : null}
      <button
        className="ms-primary"
        disabled={busy || !option}
        onClick={() =>
          void send({ op: 'choose', matchId, option: option!, note, clientActionId: actionId() })
        }
        type="button"
      >
        {t('gameCenter.mysteryScript.submit')}
      </button>
    </div>
  );
}
