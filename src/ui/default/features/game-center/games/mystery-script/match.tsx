import { AtSign, BookOpen, ChevronRight, Pause, Play, Send } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react';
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
import bookProp from '../../../../assets/game-center/mystery-script/props/book.webp';
import dossierProp from '../../../../assets/game-center/mystery-script/props/dossier.webp';
import magnifierProp from '../../../../assets/game-center/mystery-script/props/magnifier.webp';
import { ScriptBook } from './book';
import { actionId, errorText, request, useMysteryMatch } from './match-client';
import { CluesModal, RolesModal } from './panels';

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

/** 角落里的道具按钮：一张渲染好的 3D 道具图，鼠标在上面移动时跟着倾斜。 */
function Prop({
  image,
  label,
  badge,
  className,
  onClick,
}: {
  image: string;
  label: string;
  badge?: number;
  className?: string;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const tilt = (event: React.PointerEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width - 0.5;
    const y = (event.clientY - box.top) / box.height - 0.5;
    event.currentTarget.style.setProperty('--tilt-x', `${(-y * 18).toFixed(1)}deg`);
    event.currentTarget.style.setProperty('--tilt-y', `${(x * 22).toFixed(1)}deg`);
  };
  const reset = () => {
    ref.current?.style.removeProperty('--tilt-x');
    ref.current?.style.removeProperty('--tilt-y');
  };
  return (
    <button
      className={`ms-prop ${className ?? ''}`}
      data-new={badge ? true : undefined}
      onClick={onClick}
      onPointerLeave={reset}
      onPointerMove={tilt}
      ref={ref}
      type="button"
    >
      <span className="ms-prop-art">
        <img alt="" draggable={false} src={image} />
      </span>
      <span className="ms-prop-label">{label}</span>
      {badge ? <span className="ms-corner-badge">{badge}</span> : null}
    </button>
  );
}

/** 左侧成员栏的一行：立绘、人物名、谁在扮演，右边是当前状态。点一下可以点名。 */
function MemberRow({
  seat,
  characters,
  mine,
  state,
  away,
  mentioned,
  onMention,
}: {
  seat: MysterySeatView;
  characters: GameCharacterOption[];
  mine: boolean;
  state: string | undefined;
  away: boolean;
  mentioned: boolean;
  onMention: (() => void) | null;
}) {
  const { t } = useTranslation();
  const character = characters.find((item) => item.characterId === seat.characterId);
  const image = seat.portrait ?? character?.avatar ?? null;
  const stateText =
    state === 'thinking'
      ? t('gameCenter.mysteryScript.memberThinking')
      : state === 'turn'
        ? t('gameCenter.mysteryScript.memberTurn')
        : state === 'addressed'
          ? t('gameCenter.mysteryScript.memberAddressed')
          : state === 'speaking'
            ? t('gameCenter.mysteryScript.memberSpeaking')
            : away
              ? t('gameCenter.mysteryScript.memberAway')
              : null;
  const body = (
    <>
      <span className="ms-member-portrait">
        {image ? <img alt="" draggable={false} src={image} /> : [...seat.roleName][0]}
      </span>
      <span className="ms-member-text">
        <span className="ms-member-role">{seat.roleName}</span>
        <span className="ms-member-player">
          {mine ? t('gameCenter.mysteryScript.seatYou') : seat.name}
        </span>
      </span>
      {stateText ? <span className="ms-member-state">{stateText}</span> : null}
    </>
  );
  return (
    <li
      className="ms-member"
      data-away={away || undefined}
      data-mentioned={mentioned || undefined}
      data-state={state}
      style={{ '--seat': seat.color } as CSSProperties}
    >
      {onMention ? (
        <button
          className="ms-member-button"
          onClick={onMention}
          title={t('gameCenter.mysteryScript.mentionHint', { name: seat.roleName })}
          type="button"
        >
          {body}
        </button>
      ) : (
        <div className="ms-member-button">{body}</div>
      )}
    </li>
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
  to,
  onTo,
  onSay,
  onPass,
}: {
  seats: MysterySeatView[];
  userSeat: string;
  scope: MysteryScopeView;
  disabled: boolean;
  /** 点名的人物编号；成员栏点人也会改它。 */
  to: string | null;
  onTo: (role: string | null) => void;
  onSay: (text: string, to: string | null) => Promise<boolean>;
  onPass: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const members = seats.filter((seat) => scope.members.includes(seat.id) && seat.id !== userSeat);
  const asking = scope.addressee === userSeat;
  const myTurn = scope.mode === 'round' && scope.turn === userSeat;
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const value = text.trim();
    if (!value || disabled) return;
    if (await onSay(value, to)) {
      setText('');
      onTo(null);
    }
  };
  if (scope.done)
    return (
      <p className="ms-composer ms-composer-closed">
        {t(
          scope.mode === 'round'
            ? 'gameCenter.mysteryScript.roundDone'
            : 'gameCenter.mysteryScript.limitReached',
        )}
      </p>
    );
  return (
    <form className="ms-composer" onSubmit={(event) => void submit(event)}>
      <label className="ms-mention" data-active={to ? true : undefined}>
        <AtSign aria-hidden="true" size={15} />
        <span className="ms-visually-hidden">{t('gameCenter.mysteryScript.mention')}</span>
        <select onChange={(event) => onTo(event.target.value || null)} value={to ?? ''}>
          <option value="">{t('gameCenter.mysteryScript.nobody')}</option>
          {members.map((seat) => (
            <option key={seat.id} value={seat.role}>
              {seat.roleName}
            </option>
          ))}
        </select>
      </label>
      <textarea
        aria-label={t('gameCenter.mysteryScript.inputPlaceholder')}
        maxLength={300}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={t('gameCenter.mysteryScript.inputPlaceholder')}
        rows={1}
        value={text}
      />
      {asking || myTurn ? (
        <button className="ms-ghost ms-small" disabled={disabled} onClick={onPass} type="button">
          {t(myTurn ? 'gameCenter.mysteryScript.skipTurn' : 'gameCenter.mysteryScript.pass')}
        </button>
      ) : null}
      <button
        aria-label={t('gameCenter.mysteryScript.send')}
        className="ms-send"
        disabled={disabled || !text.trim()}
        type="submit"
      >
        <Send aria-hidden="true" size={17} />
      </button>
    </form>
  );
}

/** 输入栏上方的状态行：进度、被点名或轮到谁、下一位，右边是结束讨论或继续。 */
function ScopeStatus({
  scope,
  userSeat,
  seatName,
  askedBy,
  onNext,
  end,
  note,
}: {
  scope: MysteryScopeView;
  userSeat: string;
  seatName: (id: string | null) => string;
  /** 点名问你的人；主持人点名时为空字符串。 */
  askedBy: string | null;
  onNext: () => void;
  end: ReactNode;
  note?: ReactNode;
}) {
  const { t } = useTranslation();
  let status: ReactNode = null;
  if (scope.awaiting && !scope.done)
    status = (
      <button className="ms-primary ms-small ms-next" onClick={onNext} type="button">
        {t('gameCenter.mysteryScript.nextSpeaker')}
        <ChevronRight aria-hidden="true" size={15} />
      </button>
    );
  else if (scope.mode === 'round' && scope.turn)
    status = (
      <span className="ms-asking">
        {scope.turn === userSeat
          ? t('gameCenter.mysteryScript.roundYou')
          : t('gameCenter.mysteryScript.roundTurn', { name: seatName(scope.turn) })}
      </span>
    );
  else if (scope.addressee === userSeat)
    status = (
      <span className="ms-asking">
        {t('gameCenter.mysteryScript.addressedYou', {
          name: askedBy || t('gameCenter.mysteryScript.host'),
        })}
      </span>
    );
  return (
    <div className="ms-status-row">
      <span className="ms-progress">
        {t('gameCenter.mysteryScript.lineProgress', { lines: scope.lines, max: scope.maxLines })}
      </span>
      {note}
      {status}
      <span className="ms-status-end">{end}</span>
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
  // 打开过的片段不再标“新”；开局第一幕的片段算新的。
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const markSeen = useCallback(
    (id: string) => setSeen((current) => (current.has(id) ? current : new Set([...current, id]))),
    [],
  );
  const [panel, setPanel] = useState<'book' | 'clues' | 'roles' | null>(null);
  const [seenClues, setSeenClues] = useState(() => initial.clues.length);
  const [mention, setMention] = useState<string | null>(null);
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

  // 读本环节一开始自动打开角色本。
  const openedFor = useRef<string | null>(null);
  useEffect(() => {
    if (view.status !== 'active' || view.stage.type !== 'read') return;
    if (openedFor.current === view.step.id) return;
    openedFor.current = view.step.id;
    setPanel('book');
  }, [view.stage.type, view.status, view.step.id]);
  const freshFragments = useMemo(
    () => new Set(view.book.filter((item) => !seen.has(item.id)).map((item) => item.id)),
    [seen, view.book],
  );
  const firstFresh = view.book.findIndex((item) => !seen.has(item.id));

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
  const say = (text: string, to: string | null) =>
    send({ op: 'say', matchId: view.id, text, to, clientActionId: actionId() });
  const askedBy =
    ownScope?.addressee === view.userSeat
      ? seatName(
          [...visibleLines].reverse().find((line) => line.addressee === view.userSeat)?.seatId,
        )
      : null;

  let actions: React.ReactNode = null;
  if (view.status === 'active' && !view.finished) {
    switch (stage.type) {
      case 'read':
        actions = (
          <div className="ms-row">
            <button className="ms-ghost" onClick={() => setPanel('book')} type="button">
              <BookOpen aria-hidden="true" size={16} />
              {t('gameCenter.mysteryScript.openBook')}
            </button>
            <button className="ms-primary" disabled={busy} onClick={advance} type="button">
              {t('gameCenter.mysteryScript.readDone')}
            </button>
          </div>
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
              askedBy={askedBy}
              end={
                <button
                  className={stage.scope.done ? 'ms-primary ms-small' : 'ms-ghost ms-small'}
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
              }
              onNext={() => stage.scope.awaiting && acknowledge(stage.scope.awaiting)}
              scope={stage.scope}
              seatName={seatName}
              userSeat={view.userSeat}
            />
            <Composer
              disabled={busy}
              onPass={() => void send({ op: 'pass', matchId: view.id, clientActionId: actionId() })}
              onSay={say}
              onTo={setMention}
              scope={stage.scope}
              seats={view.seats}
              to={mention}
              userSeat={view.userSeat}
            />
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
              <ScopeStatus
                askedBy={askedBy}
                end={
                  !ownScope.done ? (
                    <button
                      className="ms-ghost ms-small"
                      disabled={busy}
                      onClick={advance}
                      type="button"
                    >
                      {t('gameCenter.mysteryScript.endDiscussion')}
                    </button>
                  ) : null
                }
                note={
                  <span className="ms-muted">
                    {t('gameCenter.mysteryScript.groupName', {
                      index: Number(ownScope.scope.split(':')[1]) + 1,
                    })}
                    {' · '}
                    {t('gameCenter.mysteryScript.groupAway', {
                      count: away.reduce((sum, scope) => sum + scope.lines, 0),
                    })}
                  </span>
                }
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
                onSay={say}
                onTo={setMention}
                scope={ownScope}
                seats={view.seats}
                to={mention}
                userSeat={view.userSeat}
              />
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

  // 座位上的状态：谁在想、谁刚说完（等你看完的那句）、谁被点名、轮到谁。
  const lastSpeaker = [...visibleLines].reverse().find((line) => line.seatId)?.seatId ?? null;
  const awaitingSeat = ownScope?.awaiting
    ? (view.lines.find((line) => line.lineNo === ownScope.awaiting)?.seatId ?? null)
    : null;
  const seatState = (id: string): string | undefined => {
    if (ownScope?.thinking === id) return 'thinking';
    if (stage.type === 'groups' && stage.phase === 'report' && stage.reporter === id)
      return stage.reportThinking ? 'thinking' : 'turn';
    if (ownScope?.mode === 'round' && ownScope.turn === id) return 'turn';
    if (ownScope?.addressee === id) return 'addressed';
    if ((awaitingSeat ?? lastSpeaker) === id) return 'speaking';
    return undefined;
  };
  const away = (id: string) =>
    stage.type === 'groups' && stage.phase === 'talk' && ownScope
      ? !ownScope.members.includes(id)
      : false;
  const others = view.seats.filter((seat) => seat.id !== view.userSeat);
  const me = view.seats.find((seat) => seat.id === view.userSeat);
  const canMention = (id: string) =>
    Boolean(ownScope && !ownScope.done && ownScope.members.includes(id) && id !== view.userSeat);
  const thinkingSeat =
    ownScope?.thinking ?? (stage.type === 'groups' && stage.reportThinking ? stage.reporter : null);
  // 换环节或范围结束时清掉点名。
  const scopeKey = `${view.step.id}:${ownScope?.scope ?? ''}:${ownScope?.done ? 1 : 0}`;
  useEffect(() => setMention(null), [scopeKey]);
  const newClues = Math.max(0, view.clues.length - seenClues);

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

      <aside className="ms-members" aria-label={t('gameCenter.mysteryScript.seats')}>
        <h2 className="ms-section">
          {t('gameCenter.mysteryScript.membersTitle', { count: view.seats.length })}
        </h2>
        <ul>
          {[...(me ? [me] : []), ...others].map((seat) => (
            <MemberRow
              away={away(seat.id)}
              characters={characters}
              key={seat.id}
              mentioned={mention === seat.role}
              mine={seat.id === view.userSeat}
              onMention={
                canMention(seat.id)
                  ? () => setMention(mention === seat.role ? null : seat.role)
                  : null
              }
              seat={seat}
              state={seatState(seat.id)}
            />
          ))}
        </ul>
        <div className="ms-host-card">
          <span className="ms-member-portrait">
            {view.script.hostPortrait ? (
              <img alt="" draggable={false} src={view.script.hostPortrait} />
            ) : null}
          </span>
          <span className="ms-member-text">
            <span className="ms-member-role">{view.script.hostName}</span>
            <span className="ms-member-player">{t('gameCenter.mysteryScript.host')}</span>
          </span>
        </div>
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
        ) : stage.type === 'read' && visibleLines.length === 0 ? (
          <div className="ms-read-hint">
            <img alt="" draggable={false} src={bookProp} />
            <h2>{t('gameCenter.mysteryScript.readHintTitle')}</h2>
            <p className="ms-muted">{t('gameCenter.mysteryScript.readHintBody')}</p>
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
            {thinkingSeat && thinkingSeat !== view.userSeat ? (
              <li className="ms-line ms-typing" aria-live="polite">
                <Avatar
                  characters={characters}
                  seat={view.seats.find((seat) => seat.id === thinkingSeat)}
                />
                <div className="ms-line-body">
                  <span className="ms-line-who">
                    {t('gameCenter.mysteryScript.thinking', { name: seatName(thinkingSeat) })}
                  </span>
                  <span className="ms-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                </div>
              </li>
            ) : null}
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
        ) : null}
      </main>

      <footer className="ms-dock">
        <Prop
          badge={freshFragments.size}
          className="ms-prop-book"
          image={bookProp}
          label={t('gameCenter.mysteryScript.myBook')}
          onClick={() => setPanel('book')}
        />
        <div className="ms-dock-center">{view.finished ? null : actions}</div>
        <div className="ms-prop-group">
          <Prop
            image={dossierProp}
            label={t('gameCenter.mysteryScript.keyRoles')}
            onClick={() => setPanel('roles')}
          />
          <Prop
            badge={newClues}
            image={magnifierProp}
            label={t('gameCenter.mysteryScript.clues')}
            onClick={() => {
              setSeenClues(view.clues.length);
              setPanel('clues');
            }}
          />
        </div>
      </footer>

      {panel === 'book' ? (
        <ScriptBook
          footer={
            stage.type === 'read' && view.status === 'active' ? (
              <button
                className="ms-primary"
                disabled={busy}
                onClick={() => {
                  setPanel(null);
                  advance();
                }}
                type="button"
              >
                {t('gameCenter.mysteryScript.readDone')}
              </button>
            ) : null
          }
          fragments={view.book}
          fresh={freshFragments}
          initialSection={firstFresh >= 0 ? firstFresh : Math.max(0, view.book.length - 1)}
          onClose={() => setPanel(null)}
          onSeen={markSeen}
        />
      ) : null}
      {panel === 'clues' ? <CluesModal onClose={() => setPanel(null)} view={view} /> : null}
      {panel === 'roles' ? (
        <RolesModal characters={characters} onClose={() => setPanel(null)} view={view} />
      ) : null}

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
