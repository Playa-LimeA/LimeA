import { Lock } from 'lucide-react';
import { motion, useReducedMotion, type MotionStyle } from 'motion/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { FlipCard, FACE_TINT, PlayingCard } from './cards';
import {
  FACE_NAMES,
  HAND_SIZE,
  MAX_PLAY,
  type Card,
  type TableModel,
  type TableSeat,
} from './table-model';
import {
  DEAL_FLIGHT,
  DEAL_STAGGER,
  FLIP_STAGGER,
  type Beat,
  type Bubble,
  type RevealStep,
} from './use-table';

const TURN_LIMIT = 30;

type Side = 'bottom' | 'left' | 'top' | 'right';

interface Anchor {
  x: number;
  y: number;
  side: Side;
}

/** 座位锚点（相对牌桌舞台的比例）：用户在下方，角色按顺时针坐在左、上、右。 */
function anchorsFor(count: number): Anchor[] {
  const user: Anchor = { x: 0.5, y: 0.9, side: 'bottom' };
  if (count <= 2) return [user, { x: 0.5, y: 0.2, side: 'top' }];
  if (count === 3) return [user, { x: 0.3, y: 0.2, side: 'top' }, { x: 0.7, y: 0.2, side: 'top' }];
  return [
    user,
    { x: 0.11, y: 0.44, side: 'left' },
    { x: 0.5, y: 0.2, side: 'top' },
    { x: 0.89, y: 0.44, side: 'right' },
  ];
}

const PILE = { x: 0.5, y: 0.5 };

/** 由牌的编号得到稳定的散落位置，同一张牌重绘时不跳动。 */
function scatter(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  const unit = (shift: number) => (((hash >> shift) & 255) / 255) * 2 - 1;
  return { dx: unit(0) * 34, dy: unit(8) * 18, rotate: unit(16) * 24 };
}

function useStageSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 760 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}

function useCountdown(deadline: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [deadline]);
  if (deadline === null) return null;
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

function Avatar({ seat, size }: { seat: TableSeat; size: number }) {
  return (
    <span
      aria-hidden="true"
      className="bt-avatar"
      style={{ '--seat': seat.color, '--size': `${size}px` } as CSSProperties}
    >
      {seat.avatar ? <img alt="" draggable={false} src={seat.avatar} /> : [...seat.name][0]}
    </span>
  );
}

function Stamps({ count }: { count: number }) {
  const { t } = useTranslation();
  return (
    <span className="bt-stamps" aria-label={t('gameCenter.bluffTavern.stampCount', { count })}>
      {Array.from({ length: count }, (_, index) => (
        <span className="bt-stamp-mark" key={index}>
          {t('gameCenter.bluffTavern.stampWord')}
        </span>
      ))}
      {count === 0 ? (
        <span className="bt-stamp-clean">{t('gameCenter.bluffTavern.clean')}</span>
      ) : null}
    </span>
  );
}

function SpeechBubble({ bubble, side }: { bubble: Bubble | undefined; side: Side }) {
  if (!bubble) return null;
  return (
    <span className="bt-bubble" data-side={side} key={bubble.id}>
      {bubble.text}
    </span>
  );
}

/** 对手的座位：立绘或头像、名字、嫌疑章、手里的牌背。 */
function OpponentSeat({
  seat,
  anchor,
  state,
  active,
  thinking,
  bubble,
  hidden,
}: {
  seat: TableSeat;
  anchor: Anchor;
  state: TableModel;
  active: boolean;
  thinking: boolean;
  bubble: Bubble | undefined;
  hidden: boolean;
}) {
  const { t } = useTranslation();
  const jailed = state.jailed.includes(seat.id);
  const count = hidden ? 0 : (state.hands[seat.id]?.length ?? 0);
  return (
    <div
      className="bt-seat"
      data-active={active ? '' : undefined}
      data-jailed={jailed ? '' : undefined}
      data-side={anchor.side}
      style={
        {
          left: `${anchor.x * 100}%`,
          top: `${anchor.y * 100}%`,
          '--seat': seat.color,
        } as CSSProperties
      }
    >
      <div className="bt-seat-figure">
        {seat.portrait ? (
          <img alt="" className="bt-seat-portrait" draggable={false} src={seat.portrait} />
        ) : (
          <span className="bt-seat-portrait bt-seat-initial">{[...seat.name][0]}</span>
        )}
        {jailed ? (
          <span className="bt-bars" aria-hidden="true">
            <Lock size={18} strokeWidth={2.4} />
          </span>
        ) : null}
        {jailed ? (
          <span className="bt-jail-stamp">{t('gameCenter.bluffTavern.jailWord')}</span>
        ) : null}
      </div>
      <div className="bt-seat-info">
        <span className="bt-seat-name">{seat.name}</span>
        <Stamps count={state.stamps[seat.id] ?? 0} />
      </div>
      <div className="bt-seat-hand" aria-label={t('gameCenter.bluffTavern.cardsLeft', { count })}>
        {Array.from({ length: count }, (_, index) => (
          <PlayingCard
            displayWidth={28}
            face={null}
            key={index}
            style={{ '--i': index - (count - 1) / 2 } as CSSProperties}
          />
        ))}
        {!hidden && count === 0 && !jailed ? (
          <span className="bt-seat-empty">{t('gameCenter.bluffTavern.emptyHand')}</span>
        ) : null}
      </div>
      {thinking ? (
        <span className="bt-bubble bt-bubble-thinking" data-side={anchor.side}>
          <span />
          <span />
          <span />
        </span>
      ) : (
        <SpeechBubble bubble={bubble} side={anchor.side} />
      )}
    </div>
  );
}

/** 左上角告示：第几轮、这轮出什么、本局的万用牌。 */
function Placard({ state }: { state: TableModel }) {
  const { t } = useTranslation();
  return (
    <aside className="bt-placard" aria-live="polite">
      <span className="bt-placard-round">
        {t('gameCenter.bluffTavern.round', { round: state.round })}
      </span>
      <div
        className="bt-placard-target"
        style={{ '--tint': FACE_TINT[state.target] } as CSSProperties}
      >
        <PlayingCard displayWidth={52} face={state.target} key={`${state.round}-${state.target}`} />
        <div>
          <span className="bt-placard-label">{t('gameCenter.bluffTavern.target')}</span>
          <strong>{FACE_NAMES[state.target]}</strong>
        </div>
      </div>
      <div className="bt-placard-wild" style={{ '--tint': FACE_TINT[state.wild] } as CSSProperties}>
        <PlayingCard displayWidth={38} face={state.wild} wild />
        <div>
          <span className="bt-placard-label">{t('gameCenter.bluffTavern.wild')}</span>
          <strong>{FACE_NAMES[state.wild]}</strong>
          <small>{t('gameCenter.bluffTavern.wildHint')}</small>
        </div>
      </div>
    </aside>
  );
}

/** 发牌：牌从桌心依次飞向各个座位。 */
function DealFlight({
  state,
  anchors,
  size,
}: {
  state: TableModel;
  anchors: Anchor[];
  size: { width: number; height: number };
}) {
  const holders = state.seats
    .map((seat, index) => ({ seat, anchor: anchors[index]! }))
    .filter(({ seat }) => (state.hands[seat.id]?.length ?? 0) > 0);
  const flights = Array.from({ length: holders.length * HAND_SIZE }, (_, index) => {
    const { anchor } = holders[index % holders.length]!;
    const lap = Math.floor(index / holders.length);
    return {
      index,
      dx: (anchor.x - PILE.x) * size.width + (lap - 2) * 10,
      dy: (anchor.y - PILE.y) * size.height,
      user: anchor.side === 'bottom',
    };
  });
  return (
    <div className="bt-flight" aria-hidden="true">
      {flights.map((flight) => (
        <motion.span
          animate={{
            x: flight.dx,
            y: flight.dy,
            rotate: flight.user ? 0 : 180 + (flight.index % 3) * 6,
            scale: flight.user ? 1.25 : 0.7,
            opacity: [1, 1, 0],
          }}
          className="bt-flight-card"
          initial={{ x: 0, y: 0, rotate: 0, scale: 0.9, opacity: 1 }}
          key={flight.index}
          transition={{
            delay: (flight.index * DEAL_STAGGER) / 1000,
            duration: DEAL_FLIGHT / 1000,
            ease: [0.2, 0.7, 0.3, 1],
            opacity: {
              times: [0, 0.85, 1],
              duration: DEAL_FLIGHT / 1000,
              delay: (flight.index * DEAL_STAGGER) / 1000,
            },
          }}
        >
          <PlayingCard displayWidth={90} face={null} />
        </motion.span>
      ))}
    </div>
  );
}

/** 桌心的出牌堆：每手牌从出牌人座位滑过来，扣着散落。 */
function Pile({
  state,
  anchors,
  size,
  hideLast,
}: {
  state: TableModel;
  anchors: Anchor[];
  size: { width: number; height: number };
  hideLast: boolean;
}) {
  const { t } = useTranslation();
  const plays = hideLast ? state.pile.slice(0, -1) : state.pile;
  const last = state.pile[state.pile.length - 1];
  const lastSeat = last ? state.seats.find((seat) => seat.id === last.seat) : undefined;
  return (
    <div className="bt-pile" style={{ left: `${PILE.x * 100}%`, top: `${PILE.y * 100}%` }}>
      {plays.flatMap((entry) => {
        const index = state.seats.findIndex((seat) => seat.id === entry.seat);
        const from = anchors[index] ?? anchors[0]!;
        return entry.cards.map((card, order) => {
          const spot = scatter(card.id);
          return (
            <motion.span
              animate={{ x: spot.dx + order * 8, y: spot.dy, rotate: spot.rotate, opacity: 1 }}
              className="bt-pile-card"
              initial={{
                x: (from.x - PILE.x) * size.width,
                y: (from.y - PILE.y) * size.height,
                rotate: spot.rotate - 40,
                opacity: 0.4,
              }}
              key={card.id}
              transition={{ duration: 0.5, delay: order * 0.08, ease: [0.2, 0.8, 0.3, 1] }}
            >
              <PlayingCard displayWidth={68} face={null} />
            </motion.span>
          );
        });
      })}
      {state.pile.length === 0 ? (
        <span className="bt-pile-empty">{t('gameCenter.bluffTavern.pileEmpty')}</span>
      ) : null}
      {last && lastSeat && !hideLast ? (
        <span className="bt-claim" key={`${state.pile.length}`}>
          {t('gameCenter.bluffTavern.claim', {
            name: lastSeat.name,
            count: last.cards.length,
            face: FACE_NAMES[state.target],
          })}
        </span>
      ) : null}
    </div>
  );
}

const STEP_ORDER: RevealStep[] = ['slam', 'flip', 'verdict', 'officer', 'result'];

function reached(current: RevealStep, step: RevealStep) {
  return STEP_ORDER.indexOf(current) >= STEP_ORDER.indexOf(step);
}

/** 拍桌后的揭晓：拍桌 → 逐张翻牌 → 判定 → 警官带着印章来 → 盖章或收押。 */
function RevealStage({
  state,
  step,
  userId,
  bubbles,
}: {
  state: TableModel;
  step: RevealStep;
  userId: string | undefined;
  bubbles: Record<string, Bubble>;
}) {
  const { t } = useTranslation();
  const reveal = state.reveal!;
  const nameOf = (id: string) =>
    id === userId ? t('gameCenter.bluffTavern.you') : state.seats.find((s) => s.id === id)?.name;
  const loser = state.seats.find((seat) => seat.id === reveal.loser)!;
  const limit = state.limits[reveal.loser] ?? 0;
  // 拍桌那一刻的台词；之后的反应台词会覆盖气泡，所以挂载时记下来。
  const [callLine] = useState(() =>
    reveal.challenger === userId ? undefined : bubbles[reveal.challenger]?.text,
  );
  return (
    <div className="bt-reveal" data-step={step} role="status">
      <p className="bt-reveal-call">
        <strong>{nameOf(reveal.challenger)}</strong>
        <span>{callLine ?? t('gameCenter.bluffTavern.callOut')}</span>
      </p>
      <div className="bt-reveal-cards">
        {reveal.cards.map((card, index) => (
          <FlipCard
            face={card.face}
            flipped={reached(step, 'flip')}
            key={card.id}
            style={{ transitionDelay: `${index * FLIP_STAGGER}ms` }}
            verdict={
              reached(step, 'verdict') ? (reveal.truths[index] ? 'true' : 'false') : undefined
            }
          />
        ))}
      </div>
      <p className="bt-reveal-verdict" data-lie={reveal.lie ? '' : undefined}>
        {reached(step, 'verdict') ? (
          <>
            <strong>
              {reveal.lie
                ? t('gameCenter.bluffTavern.lie', { name: nameOf(reveal.accused) })
                : t('gameCenter.bluffTavern.truth', { name: nameOf(reveal.accused) })}
            </strong>
            <span>{t('gameCenter.bluffTavern.loser', { name: nameOf(reveal.loser) })}</span>
          </>
        ) : null}
      </p>
      <div className="bt-booking" data-shown={reached(step, 'officer') ? '' : undefined}>
        {reached(step, 'officer') ? (
          <>
            <motion.div
              animate={{ x: 0, opacity: 1, rotate: -4 }}
              className="bt-officer"
              initial={{ x: -140, opacity: 0, rotate: -14 }}
              transition={{ type: 'spring', stiffness: 160, damping: 18 }}
            >
              <PlayingCard displayWidth={116} face={null} />
            </motion.div>
            <div className="bt-file" style={{ '--seat': loser.color } as CSSProperties}>
              <span className="bt-file-tab">{t('gameCenter.bluffTavern.file')}</span>
              <div className="bt-file-body">
                {loser.portrait ? (
                  <img alt="" className="bt-file-photo" src={loser.portrait} />
                ) : (
                  <Avatar seat={loser} size={64} />
                )}
                <div>
                  <strong>{nameOf(loser.id)}</strong>
                  <Stamps count={reached(step, 'result') ? reveal.stamps : reveal.stamps - 1} />
                </div>
              </div>
              {reached(step, 'result') ? (
                <span className="bt-file-stamp" data-jailed={reveal.jailed ? '' : undefined}>
                  {reveal.jailed
                    ? t('gameCenter.bluffTavern.jailWord')
                    : t('gameCenter.bluffTavern.stampWord')}
                </span>
              ) : (
                <span className="bt-file-wait">{t('gameCenter.bluffTavern.officerComing')}</span>
              )}
            </div>
          </>
        ) : null}
      </div>
      <p className="bt-reveal-result" data-jailed={reveal.jailed ? '' : undefined}>
        {reached(step, 'result')
          ? reveal.jailed
            ? t('gameCenter.bluffTavern.jailed', { name: nameOf(reveal.loser), limit })
            : t('gameCenter.bluffTavern.spared')
          : null}
      </p>
    </div>
  );
}

/** 用户的手牌：底部扇形排开，点选 1 到 3 张。 */
function Hand({
  cards,
  dealt,
  selectable,
  selected,
  onToggle,
}: {
  cards: Card[];
  dealt: boolean;
  selectable: boolean;
  selected: string[];
  onToggle: (id: string) => void;
}) {
  const { t } = useTranslation();
  const reduce = useReducedMotion();
  return (
    <div className="bt-hand" role="group" aria-label={t('gameCenter.bluffTavern.hand')}>
      {dealt
        ? cards.map((card, index) => {
            const offset = index - (cards.length - 1) / 2;
            const chosen = selected.includes(card.id);
            return (
              <motion.button
                animate={{ y: 0, opacity: 1 }}
                aria-pressed={chosen}
                className="bt-hand-card"
                data-chosen={chosen ? '' : undefined}
                disabled={!selectable}
                initial={reduce ? false : { y: 60, opacity: 0 }}
                key={card.id}
                onClick={() => onToggle(card.id)}
                style={{ '--offset': offset } as MotionStyle}
                transition={{ delay: reduce ? 0 : index * 0.06, duration: 0.3 }}
                type="button"
              >
                <PlayingCard displayWidth={124} face={card.face} />
              </motion.button>
            );
          })
        : null}
    </div>
  );
}

export interface TableProps {
  state: TableModel;
  beat: Beat;
  bubbles: Record<string, Bubble>;
  userId: string | undefined;
  userTurn: boolean;
  deadline: number | null;
  options: { canPlay: boolean; canChallenge: boolean };
  onPlay: (ids: string[]) => void;
  onChallenge: () => void;
  /** 一局结束后开下一局。 */
  onNext: () => void;
  onLobby: () => void;
}

export function Table({
  state,
  beat,
  bubbles,
  userId,
  userTurn,
  deadline,
  onPlay,
  onChallenge,
  options,
  onNext,
  onLobby,
}: TableProps) {
  const { t } = useTranslation();
  const { ref, size } = useStageSize();
  const anchors = useMemo(() => anchorsFor(state.seats.length), [state.seats.length]);
  const [selected, setSelected] = useState<string[]>([]);
  const remaining = useCountdown(deadline);
  const user = state.seats.find((seat) => seat.id === userId);
  const hand = (userId && state.hands[userId]) || [];
  const dealing = beat.kind === 'deal';
  const revealing = beat.kind === 'reveal';
  const turnSeat = state.seats.find((seat) => seat.id === state.turn);

  const handKey = hand.map((card) => card.id).join(',');
  useEffect(() => {
    const ids = handKey.split(',');
    setSelected((current) =>
      current.every((id) => ids.includes(id)) ? current : current.filter((id) => ids.includes(id)),
    );
  }, [handKey]);

  useEffect(() => {
    if (!userTurn) setSelected([]);
  }, [userTurn]);

  const toggle = (id: string) =>
    setSelected((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : current.length >= MAX_PLAY
          ? current
          : [...current, id],
    );

  const status = (() => {
    if (dealing) return t('gameCenter.bluffTavern.dealing');
    if (user && state.jailed.includes(user.id) && beat.kind !== 'over')
      return t('gameCenter.bluffTavern.spectating');
    if (userTurn) {
      if (!options.canPlay) return t('gameCenter.bluffTavern.mustChallenge');
      if (!options.canChallenge) return t('gameCenter.bluffTavern.firstPlay');
      return t('gameCenter.bluffTavern.yourTurn');
    }
    if (beat.kind === 'thinking' && turnSeat)
      return t('gameCenter.bluffTavern.thinking', { name: turnSeat.name });
    if (user && (state.hands[user.id]?.length ?? 0) === 0 && state.phase === 'turn')
      return t('gameCenter.bluffTavern.handDone');
    return '';
  })();

  const winner = state.seats.find((seat) => seat.id === state.winner);

  return (
    <div className="bt-room" ref={ref}>
      <div className="bt-lamp" aria-hidden="true" />
      <div className="bt-table" aria-hidden="true">
        <div className="bt-felt" data-shake={revealing && beat.step === 'slam' ? '' : undefined} />
      </div>
      <Placard state={state} />
      <button className="bt-leave" onClick={onLobby} type="button">
        {t('gameCenter.bluffTavern.leave')}
      </button>

      <Pile anchors={anchors} hideLast={revealing} size={size} state={state} />

      {state.seats.map((seat, index) =>
        seat.user ? null : (
          <OpponentSeat
            active={state.phase === 'turn' && state.turn === seat.id && !dealing}
            anchor={anchors[index]!}
            bubble={bubbles[seat.id]}
            hidden={dealing}
            key={seat.id}
            seat={seat}
            state={state}
            thinking={beat.kind === 'thinking' && beat.seat === seat.id}
          />
        ),
      )}

      {dealing ? (
        <DealFlight anchors={anchors} key={`deal-${state.round}`} size={size} state={state} />
      ) : null}

      {user ? (
        <div
          className="bt-me"
          data-active={userTurn ? '' : undefined}
          data-jailed={state.jailed.includes(user.id) ? '' : undefined}
        >
          <div className="bt-me-card" style={{ '--seat': user.color } as CSSProperties}>
            <Avatar seat={user} size={44} />
            <div>
              <strong>{t('gameCenter.bluffTavern.you')}</strong>
              <Stamps count={state.stamps[user.id] ?? 0} />
            </div>
          </div>
          <Hand
            cards={hand}
            dealt={!dealing}
            onToggle={toggle}
            selectable={userTurn && options.canPlay}
            selected={selected}
          />
          <div className="bt-actions">
            <p className="bt-status" aria-live="polite">
              {status}
              {remaining !== null ? (
                <span className="bt-timer" data-urgent={remaining <= 5 ? '' : undefined}>
                  {t('gameCenter.bluffTavern.seconds', { seconds: remaining })}
                </span>
              ) : null}
            </p>
            <div className="bt-action-row">
              <button
                className="bt-play"
                disabled={!userTurn || !options.canPlay || selected.length === 0}
                onClick={() => onPlay(selected)}
                type="button"
              >
                {selected.length > 0
                  ? t('gameCenter.bluffTavern.play', {
                      count: selected.length,
                      face: FACE_NAMES[state.target],
                    })
                  : t('gameCenter.bluffTavern.pickCards', { max: MAX_PLAY })}
              </button>
              <button
                className="bt-challenge"
                disabled={!userTurn || !options.canChallenge}
                onClick={onChallenge}
                type="button"
              >
                {t('gameCenter.bluffTavern.challenge')}
              </button>
            </div>
          </div>
          {userTurn && remaining !== null ? (
            <span
              aria-hidden="true"
              className="bt-turn-bar"
              style={{ '--left': remaining / TURN_LIMIT } as CSSProperties}
            />
          ) : null}
        </div>
      ) : null}

      {revealing && state.reveal ? (
        <RevealStage bubbles={bubbles} state={state} step={beat.step} userId={userId} />
      ) : null}

      {beat.kind === 'over' ? (
        <div className="bt-over" role="dialog" aria-modal="true">
          <div className="bt-over-sheet">
            <p className="bt-over-eyebrow">
              {state.gameCount > 1
                ? t('gameCenter.bluffTavern.gameOfCount', {
                    index: state.gameIndex + 1,
                    count: state.gameCount,
                  })
                : t('gameCenter.bluffTavern.gameOver')}
            </p>
            <h2>
              {winner?.id === userId
                ? t('gameCenter.bluffTavern.youWin')
                : t('gameCenter.bluffTavern.winner', { name: winner?.name ?? '' })}
            </h2>
            <ul className="bt-over-list">
              {state.seats.map((seat) => (
                <li data-winner={seat.id === state.winner ? '' : undefined} key={seat.id}>
                  <Avatar seat={seat} size={36} />
                  <span>{seat.id === userId ? t('gameCenter.bluffTavern.you') : seat.name}</span>
                  <Stamps count={state.stamps[seat.id] ?? 0} />
                  <small>
                    {t('gameCenter.bluffTavern.limitReveal', { limit: state.limits[seat.id] })}
                    {state.gameCount > 1
                      ? ` · ${t('gameCenter.bluffTavern.wins', { count: state.totals[seat.id]?.wins ?? 0 })}`
                      : ''}
                  </small>
                </li>
              ))}
            </ul>
            <div className="bt-over-actions">
              {state.final ? null : (
                <button className="bt-play" onClick={onNext} type="button">
                  {t('gameCenter.bluffTavern.nextGame')}
                </button>
              )}
              <button
                className={state.final ? 'bt-play' : 'bt-ghost'}
                onClick={onLobby}
                type="button"
              >
                {t('gameCenter.bluffTavern.backToLobby')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
