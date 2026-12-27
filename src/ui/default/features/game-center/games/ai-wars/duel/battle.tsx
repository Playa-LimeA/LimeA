import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ArrowLeft,
  ScrollText,
  FastForward,
  X,
  Trophy,
  RotateCcw,
  SkipForward,
} from 'lucide-react';
import { buildsFor } from '@/shared/games/ai-wars/catalog';
import { LocalMatch, type Frame, type MatchSetup } from '@/shared/games/ai-wars/match';
import { detail, type Device, type Seat } from '@/shared/games/ai-wars/engine';
import { ExplainedFace, Face, icon, useText } from './art';
import { Hand, Player, DetailCard, Photos } from './table';
import { rangesFor, type Motion, type Services } from './motion';
import { Choices, promptFor } from './choices';
import { useCardDrag } from './use-card-drag';

type Props = {
  setup: MatchSetup;
  services: Services;
  motion: Motion;
  idle: boolean;
  fast: boolean;
  onFast: () => void;
  onMenu: () => void;
  onHome: () => void;
  onChange: () => void;
  onReplay: () => void;
};
type Overlay = 'leave' | 'home' | 'log' | Device | Seat;

function eventDuration({ active, event: e }: Frame, fast: boolean, fullSkill: boolean) {
  if (fullSkill) return 18000; // Playback normally ends via SkillClip.
  if (fast) return 110;
  if (e.stage === 'turn') return 720;
  if (e.stage === 'skill') return active === 1 ? 2400 : 1050;
  if (e.stage === 'effect') return active === 1 ? 1100 : 600;
  if (e.stage !== 'action') return 320;
  if (e.seat === 0) return 590;
  if (active === 0) return 1120;
  if (!e.card) return 1500;
  const text = e.card.effect.replace(/\s/g, '');
  const notes = text.match(/【/g)?.length ?? 0;
  return Math.min(3600, 2400 + Math.max(0, text.length - 12) * 35 + notes * 220);
}

function eventCaption({ active, event: e, sides }: Frame, t: ReturnType<typeof useText>) {
  if (active === 0) return e.title;
  if (e.stage === 'action' && e.seat === 1) {
    if (e.device) {
      for (const seat of [0, 1] as const) {
        const slot = sides[seat].zone.findIndex((d) => d.card.uid === e.device);
        if (slot < 0) continue;
        const side = seat === 0 ? t('我方', 'Your') : t('对方', 'CPU');
        return e.title + ' → ' + side + t('第 ' + (slot + 1) + ' 格', ' slot ' + (slot + 1));
      }
    } else if (!e.card || e.card.kind === '攻击') {
      return e.title + t(' → 我方角色', ' → You');
    }
  }
  if (e.stage === 'effect' && e.delta) {
    const side = e.seat === 0 ? t('我方', 'You') : t('对方', 'CPU');
    if (e.device || e.delta > 0) return side + ' ' + e.title;
    return e.title + ' · ' + side + t('生命 ', ' HP ') + e.delta;
  }
  return e.title;
}

// A card can appear under a stationary pointer. Only deliberate movement pauses it.
function scheduleEvent(delay: number, finish: () => void, card: HTMLDivElement | null) {
  let remaining = delay;
  let start = performance.now();
  let timer = window.setTimeout(finish, remaining);
  if (!card) return () => window.clearTimeout(timer);
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  function resume() {
    if (!card?.hasAttribute('data-reading')) return;
    delete card.dataset.reading;
    start = performance.now();
    timer = window.setTimeout(finish, remaining);
  }
  card.addEventListener(
    'pointermove',
    (ev) => {
      if (
        ev.pointerType !== 'mouse' ||
        !(ev.movementX || ev.movementY) ||
        card.hasAttribute('data-reading')
      )
        return;
      window.clearTimeout(timer);
      remaining = Math.max(0, remaining - (performance.now() - start));
      card.dataset.reading = '';
    },
    options,
  );
  card.addEventListener('pointerleave', resume, options);
  card.addEventListener('pointercancel', resume, options);
  window.addEventListener('blur', resume, options);
  return () => {
    listeners.abort();
    window.clearTimeout(timer);
    delete card.dataset.reading;
  };
}

function keepChoiceFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Tab') return;
  const layer = event.currentTarget;
  const buttons = layer.querySelectorAll<HTMLButtonElement>('button:enabled:not([inert] *)');
  const first = buttons[0];
  const last = buttons[buttons.length - 1];
  if (!first || !last) return;
  if (event.target === layer || event.target === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
  }
}

export function Battle({
  setup,
  services,
  motion,
  idle,
  fast,
  onFast,
  onMenu,
  onHome,
  onChange,
  onReplay,
}: Props) {
  const t = useText();
  const [match] = useState(() => new LocalMatch(setup));
  const [frame, show] = useState(match.frame);
  const [overlay, pause] = useState<Overlay>();
  const [fault, fail] = useState(false);
  const { event: e, active, input, serial, sides } = frame;
  const done = e.stage === 'result';
  const prompt = promptFor(frame);
  const decision = prompt?.decision ?? false;
  const decisionLayer = useRef<HTMLDivElement>(null);
  const eventBox = useRef<HTMLDivElement>(null);
  const readable = !fast && active === 1 && e.stage === 'action' && e.seat === 1 && !!e.card;
  const fullSkill = e.stage === 'skill' && !fast && !!rangesFor(motion, sides[e.seat].hero, e.seat);
  const waiting = overlay !== undefined || fault;
  useEffect(() => {
    if (decision && !waiting) decisionLayer.current?.focus({ preventScroll: true });
  }, [decision, serial, waiting]);
  const submit = useCallback(
    (ids?: number[]) => {
      try {
        show(match.step(frame, ids));
      } catch (error) {
        console.error('AI Wars: duel step failed', error);
        fail(true);
      }
    },
    [frame, match],
  );
  const finish = useCallback(() => submit(), [submit]);
  const {
    layer,
    press,
    guardClick,
    cancel: cancelDrag,
  } = useCardDrag(frame, waiting || done, (uid, target) => {
    try {
      show(match.drop(frame, uid, target));
    } catch (error) {
      console.error('AI Wars: drop failed', error);
      fail(true);
    }
  });
  useEffect(() => {
    if (done || input || waiting) return;
    return scheduleEvent(
      eventDuration(frame, fast, fullSkill),
      finish,
      readable ? eventBox.current : null,
    );
  }, [done, input, waiting, fullSkill, fast, frame, finish, readable]);
  useEffect(() => {
    function ask(event: Event) {
      if (done || fault) return;
      event.preventDefault();
      pause('home');
    }
    function key(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      if (event.repeat) return;
      if (cancelDrag.current) {
        cancelDrag.current();
        return;
      }
      if (overlay !== undefined) {
        pause(undefined);
        return;
      }
      if (done || fault) {
        onMenu();
        return;
      }
      const cancel = e.items?.findIndex((o) => o.target === 'cancel') ?? -1;
      if (cancel >= 0) submit([cancel]);
      else pause('leave');
    }
    window.addEventListener('game-center:before-home', ask);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('game-center:before-home', ask);
      window.removeEventListener('keydown', key, true);
    };
  }, [overlay, done, e, onMenu, submit, fault, cancelDrag]);
  const end = e.items?.findIndex((o) => o.action === 'end') ?? -1;
  const build = setup.custom
    ? {
        name: setup.custom.name,
        mulligan: t(
          '建议保留能在前两回合打出的低费牌。',
          'Keep inexpensive cards for the first two rounds.',
        ),
      }
    : buildsFor(setup.hero)[setup.deck]!;
  const close = () => pause(undefined);
  const leaving = overlay === 'leave' || overlay === 'home';
  return (
    <div
      className="aw-battle"
      onPointerDownCapture={press}
      onClickCapture={guardClick}
      data-active={active}
      data-stage={e.stage}
      data-serial={serial}
      data-seat={e.seat}
      data-input={input}
    >
      <div inert={waiting || done || decision}>
        <Photos />
        <div className="aw-table-controls">
          <button type="button" title={t('返回菜单', 'Leave')} onClick={() => pause('leave')}>
            <ArrowLeft />
          </button>
          <button
            type="button"
            title={t('对战日志', 'Battle log')}
            data-log
            onClick={() => pause('log')}
          >
            <ScrollText />
          </button>
          <button
            type="button"
            title={t('快速结算 · 跳过技能演出', 'Fast play · skip animations')}
            data-fast
            aria-pressed={fast}
            onClick={onFast}
          >
            <FastForward />
            {fast ? t('快进', 'Fast') : t('常速', 'Normal')}
          </button>
        </div>
        <button
          type="button"
          className="aw-clock"
          data-end
          disabled={end < 0}
          onClick={() => submit([end])}
        >
          <img src={icon('clock')} alt="" />
          <span>{active === 0 ? t('结束回合', 'End turn') : t('对方回合', 'CPU turn')}</span>
        </button>
        {([0, 1] as const).map((seat) => (
          <Player
            key={seat}
            seat={seat}
            frame={frame}
            submit={submit}
            services={services}
            motion={motion}
            idle={idle}
            paused={waiting}
            skill={fullSkill}
            finish={finish}
            inspect={pause}
            pile={() => pause(seat)}
          />
        ))}
        {!input && !done && (
          <div className="aw-event" ref={eventBox} key={serial} role="status">
            {e.card && (active === 1 ? <ExplainedFace card={e.card} /> : <Face card={e.card} />)}
            <strong>{eventCaption(frame, t)}</strong>
            {readable && (
              <small className="aw-reading">
                {t('已暂停 · 移开继续', 'Paused · Move away to continue')}
              </small>
            )}
            {e.stage === 'skill' && (
              <>
                <span>{e.info}</span>
                {fullSkill && (
                  <button type="button" className="aw-paper-button" data-skip onClick={finish}>
                    <SkipForward />
                    {t('跳过演出', 'Skip')}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
      <div
        ref={decisionLayer}
        className={decision ? 'aw-choice-layer' : undefined}
        role={decision ? 'dialog' : undefined}
        aria-modal={decision || undefined}
        aria-label={decision ? e.title : undefined}
        tabIndex={decision ? -1 : undefined}
        onKeyDown={decision ? keepChoiceFocus : undefined}
        inert={waiting || done}
      >
        {prompt && (
          <Choices
            key={serial}
            frame={frame}
            prompt={prompt}
            submit={submit}
            tip={build.mulligan}
          />
        )}
        <div inert={prompt?.full || (decision && active === 0)}>
          <Hand frame={frame} submit={submit} />
        </div>
      </div>
      <div ref={layer} className="aw-drag-fx">
        <div className="aw-drop-field" data-drop="field" />
        <span role="status" />
      </div>
      {overlay !== undefined && (
        <div className="aw-veil" onClick={close}>
          <section
            className="aw-popup"
            role="dialog"
            aria-modal="true"
            onClick={(ev) => ev.stopPropagation()}
          >
            <button
              className="aw-close"
              aria-label={t('关闭', 'Close')}
              type="button"
              onClick={close}
            >
              <X />
            </button>
            {leaving ? (
              <>
                <h2>{t('离开对局？', 'Leave this duel?')}</h2>
                <p>{t('本局进度不会保存。', 'This match will not be saved.')}</p>
                <div className="aw-row">
                  <button
                    type="button"
                    data-leave
                    className="aw-paper-button"
                    onClick={overlay === 'home' ? onHome : onMenu}
                  >
                    {t('离开', 'Leave')}
                  </button>
                  <button
                    type="button"
                    data-resume
                    className="aw-paper-button aw-gold"
                    onClick={close}
                  >
                    {t('继续对战', 'Resume')}
                  </button>
                </div>
              </>
            ) : overlay === 'log' ? (
              <>
                <h2>
                  {t('对战日志', 'Battle log')} · {frame.round}
                </h2>
                <ol className="aw-log">
                  {frame.logs.map((l, i) => (
                    <li key={i} data-side={l.seat}>
                      <b>
                        {l.round} · {sides[l.seat].hero}
                      </b>
                      {l.msg}
                    </li>
                  ))}
                </ol>
              </>
            ) : typeof overlay === 'number' ? (
              <>
                <h2>
                  {sides[overlay].hero} · {t('弃牌堆', 'Discard pile')}
                </h2>
                {!sides[overlay].discard.length ? (
                  <p>{t('暂无弃牌', 'No discards')}</p>
                ) : (
                  <div className="aw-discard">
                    {[...sides[overlay].discard].reverse().map((card, i) => (
                      <Face card={card} key={i} />
                    ))}
                  </div>
                )}
              </>
            ) : (
              <>
                <h2>{overlay.card.title}</h2>
                <strong>{detail(overlay)}</strong>
                <DetailCard device={overlay} />
              </>
            )}
          </section>
        </div>
      )}
      {(done || fault) && overlay === undefined && (
        <div className="aw-veil">
          <section className="aw-popup aw-result" role="dialog" aria-modal="true">
            <Trophy fill={e.seat === 0 ? '#ffd35f' : '#c0b2ee'} />
            <h2>
              {fault
                ? t('对局中断', 'Match interrupted')
                : e.seat === 0
                  ? t('胜利', 'Victory')
                  : t('落败', 'Defeat')}
            </h2>
            <p>
              {build.name} · {frame.round} {t('轮', 'rounds')}
            </p>
            <strong>
              {sides[0].hero} {sides[0].hp} ∶ {sides[1].hp} {sides[1].hero}
            </strong>
            <div className="aw-row">
              <button type="button" className="aw-paper-button" data-menu-exit onClick={onMenu}>
                {t('主菜单', 'Menu')}
              </button>
              <button type="button" className="aw-paper-button" data-reselect onClick={onChange}>
                {t('重选牌组', 'Change decks')}
              </button>
              <button
                type="button"
                className="aw-paper-button aw-gold"
                data-replay
                onClick={onReplay}
              >
                <RotateCcw />
                {t('再来一局', 'Rematch')}
              </button>
            </div>
            <button type="button" onClick={() => pause('log')}>
              <ScrollText />
              {t('查看日志', 'View log')}
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
