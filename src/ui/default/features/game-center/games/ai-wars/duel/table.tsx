import type { CSSProperties, ReactNode } from 'react';
import { useId, useRef, useState } from 'react';
import { useGameAudio } from '../../../audio/audio-context';
import { Heart, Zap, Plus, Tickets, Mail, Sparkles, Bot, Clock3 } from 'lucide-react';
import { zoneCapacity } from '@/shared/games/ai-wars/qwen';
import { HERO, detail, type Device, type Seat } from '@/shared/games/ai-wars/engine';
import type { Frame, Side } from '@/shared/games/ai-wars/match';
import { keywordNotes } from '@/shared/games/ai-wars/keywords';
import { art, icon, Face, KeywordNotes, portrait, useText } from './art';
import { Idle, SkillClip, type Motion, type Services } from './motion';

const album = [
  'MiniMax',
  'Gemini',
  'Grok',
  'Kimi',
  'Qwen',
  'Doubao',
  'Claude',
  'GPT',
  'MiMo',
  'DeepSeek',
  'Muse',
  'GLM',
];
export function Photos() {
  const t = useText();
  const [slots, setSlots] = useState([0, 3, 6]);
  function flip(index: number) {
    setSlots((current) => {
      let next = current[index]!;
      do {
        next = (next + 1) % album.length;
      } while (current.includes(next));
      return current.map((n, i) => (i === index ? next : n));
    });
  }
  return (
    <div className="aw-photos">
      <img src={icon('cord')} alt="" />
      {slots.map((n, i) => {
        const name = album[n]!;
        return (
          <button
            key={i}
            type="button"
            onClick={() => flip(i)}
            title={name + t(' · 换张照片', ' · Change photo')}
          >
            <img key={name} src={icon(name.toLowerCase())} alt={name} />
          </button>
        );
      })}
    </div>
  );
}
interface Control {
  frame: Frame;
  submit: (picks: number[]) => void;
}
interface PlayerProps extends Control {
  seat: Seat;
  services: Services;
  motion: Motion;
  idle: boolean;
  paused: boolean;
  skill: boolean;
  finish: () => void;
  inspect: (unit: Device) => void;
  pile: () => void;
}

function Resource({ side: p, enemy }: { side: Side; enemy: Side }) {
  const resource = {
    DeepSeek: {
      value: p.stock,
      label: '饭票 ' + p.stock + '/6',
      glyph: <img src={icon('rice')} alt="" />,
    },
    GLM: {
      value: p.stock,
      label: '思考 ' + p.stock + '/6',
      glyph: <img src={icon('bulb')} alt="" />,
    },
    GPT: {
      value: p.quota,
      label: '额度 ' + p.quota + '/3 · ' + (p.fireUsed ? '本回合已触发余烬增伤' : '余烬增伤可用'),
      glyph: <Tickets fill="#ffb87a" />,
    },
    Claude: {
      value: Number(!enemy.guarded),
      label: enemy.guarded ? '本轮已因对方应对摸牌' : '本轮可因对方应对摸牌',
      glyph: <Mail fill="#ffb59e" />,
    },
    Qwen: {
      value: p.partners,
      label: '在线伙伴 ' + p.partners + '/' + zoneCapacity(p.hero),
      glyph: <Bot fill="#97dff5" />,
    },
    Gemini: {
      value: p.actions,
      label: '本回合主动牌 ' + p.actions + ' 张 · 点亮元素 ' + p.elements.length + '/6',
      glyph: <Sparkles fill="#ffc7f8" />,
    },
  }[p.hero];
  return (
    <span
      className="aw-stock"
      aria-label={resource.label}
      title={resource.label + ' · ' + HERO(p.hero).passive}
    >
      {resource.glyph}
      <b>{resource.value}</b>
    </span>
  );
}

function DeviceFace({ device }: { device: Device }) {
  return (
    <div className="aw-device-face" data-durability={device.hp}>
      <Face card={device.card} />
      {/* All 360 × 504 device faces print a 3 inside the battery. Keep its original outline. */}
      <svg viewBox="0 0 360 504" aria-hidden="true">
        <rect x="288" y="25" width="46" height="30" rx="7" />
        <text x="311" y="51" textAnchor="middle" fontSize="30" fontWeight="900">
          {device.hp}
        </text>
      </svg>
    </div>
  );
}

function DeviceSlot({
  device: d,
  index,
  target,
  onClick,
}: {
  device: Device;
  index: number;
  target: boolean;
  onClick: () => void;
}) {
  const status = detail(d);
  // A partner can gain guard after deployment. The printed card stays unchanged.
  const notes = keywordNotes(d.card.effect + (d.guard ? '【护主】' : ''));
  return (
    <>
      <button
        type="button"
        className="aw-slot"
        data-slot={index}
        data-durability={d.hp}
        data-drop={d.card.uid}
        data-target={target}
        data-offline={d.offline}
        data-guard={d.guard && !d.offline}
        aria-label={d.card.title + ' · 第' + (index + 1) + '格 · ' + status}
        aria-description={[
          d.card.effect,
          ...notes.map(({ label, text }) => label + '，' + text),
        ].join(' ')}
        onClick={onClick}
      >
        <img src={art(d.card.id + '-unit')} alt="" />
        <b>{d.hp}</b>
        {d.offline ? (
          <small>断电</small>
        ) : d.countdown !== undefined ? (
          <small>⌛ {d.countdown}</small>
        ) : d.card.id === 'GLM-09' ? (
          <small>{d.progress}/5</small>
        ) : d.guard ? (
          <small>护主</small>
        ) : d.left > 0 ? (
          <small>×{d.left}</small>
        ) : null}
      </button>
      <div className="aw-device-preview" aria-hidden="true">
        <DeviceFace device={d} />
        <div className="aw-device-info">
          <span>{status}</span>
          <KeywordNotes notes={notes} />
        </div>
      </div>
    </>
  );
}

export function Player({
  seat,
  frame,
  submit,
  services,
  motion,
  idle,
  skill,
  paused,
  finish,
  inspect,
  pile,
}: PlayerProps) {
  const t = useText();
  const { event: e } = frame;
  const p = frame.sides[seat],
    hero = p.hero,
    ds = hero === 'DeepSeek',
    meta = HERO(hero);
  const own = seat === 0;
  const main = own && frame.input && e.stage === 'main';
  const passiveId = useId();
  const skillId = useId();
  const target = (key: string) =>
    frame.input ? (e.items?.findIndex((item) => item.target === key) ?? -1) : -1;
  const face = own ? -1 : target('hero');
  const hit = e.stage === 'effect' && e.seat === seat && !e.device && !!e.delta;
  const cast = e.stage === 'skill' && e.seat === seat;
  const badges = [
    p.cache && '缓存 ' + p.cache,
    p.debt && '欠账 ' + p.debt,
    p.ember && '余烬 ×' + p.ember,
    p.due && '待还算力 ' + p.due,
    p.elements.length && p.elements.join(' · '),
    p.penalty + p.tax && '加费 +' + (p.penalty + p.tax),
    p.discount && '技巧 −' + p.discount,
    p.copy && '复算',
  ].filter(Boolean);
  function action(id: 'basic' | 'skill', body: ReactNode, title: string, used: boolean) {
    // Only the acting player owns the options and their reasons.
    const i = main ? (e.items?.findIndex((o) => o.action === id) ?? -1) : -1;
    const reason = i >= 0 ? e.items?.[i]?.reason : undefined;
    const skillAction = id === 'skill';
    return (
      <>
        <button
          type="button"
          data-action={id}
          className="aw-circle"
          aria-label={title}
          aria-describedby={skillAction ? skillId : undefined}
          disabled={i < 0 || !!reason}
          title={skillAction ? undefined : title + (reason ? ' · ' + reason : '')}
          onClick={() => submit([i])}
        >
          <span className={used ? 'aw-spent' : ''}>{body}</span>
          {skillAction && p.cool > 0 && <b>{p.cool}</b>}
        </button>
        {skillAction && (
          <aside id={skillId} className="aw-hero-tip aw-skill-tip" role="tooltip">
            <strong>{meta.power}</strong>
            <b>
              <Zap aria-hidden="true" />
              {meta.fee} 费
            </b>
            <p>{meta.skill}</p>
            <footer>
              <Clock3 aria-hidden="true" />
              冷却 {meta.cooldown} 回合
              <span data-blocked={!!p.cool || !!reason}>
                {p.cool > 0
                  ? '剩余 ' + p.cool + ' 回合'
                  : reason || (i < 0 ? '冷却就绪' : '可发动')}
              </span>
            </footer>
          </aside>
        )}
      </>
    );
  }
  return (
    <section className="aw-side" data-seat={seat} data-hero={hero}>
      <button
        className="aw-pile"
        type="button"
        onClick={pile}
        aria-label={t('剩余牌库', 'Draw pile') + ' ' + p.remaining}
        title={t('查看弃牌', 'View discard pile')}
      >
        <img alt="" src={art(t('back-zh', 'back-en'))} />
        <b>{p.remaining}</b>
      </button>
      <div className="aw-hand-count" title={t('手牌', 'Cards in hand')}>
        <img src={icon('handFan')} alt="" />
        {p.handSize}
      </div>
      <div className="aw-motif" aria-hidden="true">
        <img
          src={icon(ds ? 'whale' : hero === 'GLM' ? 'moon' : 'logo-' + hero.toLowerCase())}
          alt=""
        />
        {!ds && <img src={icon('shiny')} alt="" />}
      </div>
      <div className="aw-ground" />
      <button
        type="button"
        className="aw-avatar"
        data-drop={own ? undefined : 'hero'}
        data-hit={hit}
        data-cast-skill={cast}
        disabled={face < 0}
        onClick={() => submit([face])}
        aria-label={hero}
        aria-describedby={passiveId}
      >
        <Idle
          className="aw-idle"
          services={services}
          hero={hero}
          seat={seat}
          enabled={idle ? motion : undefined}
          fallback={portrait(hero)}
        />
        {cast && skill && motion && (
          <SkillClip
            hero={hero}
            seat={seat}
            pack={motion}
            services={services}
            finish={finish}
            paused={paused}
          />
        )}
      </button>
      {hit && (
        <b key={frame.serial} className="aw-float-hp" data-gain={e.delta! > 0}>
          {e.delta! > 0 ? '+' : ''}
          {e.delta}
        </b>
      )}
      {badges.length > 0 && (
        <div className="aw-badges">
          {badges.map((b) => (
            <span key={String(b)}>{b}</span>
          ))}
        </div>
      )}
      <div className="aw-tray">
        {Array.from({ length: zoneCapacity(hero) }, (_, i) => {
          const d = p.zone[i];
          if (!d)
            return (
              <div
                className="aw-slot"
                key={i}
                data-slot={i}
                data-drop={own ? 'slot-' + i : undefined}
              >
                <Plus />
              </div>
            );
          const k = target(d.card.uid);
          return (
            <DeviceSlot
              key={d.card.uid}
              device={d}
              index={i}
              target={k >= 0}
              onClick={() => (k >= 0 ? submit([k]) : inspect(d))}
            />
          );
        })}
      </div>
      <div className="aw-stats">
        <div>
          {action(
            'basic',
            <img alt="" src={icon('sword')} />,
            t('普攻 · 1 算力，造成 1 点伤害', 'Attack · 1 compute for 1 damage'),
            p.basic,
          )}
          <span className="aw-health">
            <img
              src={icon(hero.toLowerCase())}
              alt={meta.name}
              tabIndex={0}
              aria-describedby={passiveId}
            />
            <Heart fill="#ff8298" />
            {p.hp}
            <small>/20</small>
          </span>
          <aside id={passiveId} className="aw-hero-tip aw-passive-tip" role="tooltip">
            <strong>{meta.name} · 被动</strong>
            <p>{meta.passive}</p>
            {hero === 'Qwen' && (
              <footer>{p.partnerFetched ? '本局已补充伙伴' : '本局还可补充 1 次伙伴'}</footer>
            )}
          </aside>
          {action(
            'skill',
            <img alt="" src={icon('logo-' + hero.toLowerCase())} />,
            meta.power,
            p.cool > 0,
          )}
        </div>
        <div>
          <div
            className="aw-bolts"
            aria-label={t('算力', 'Compute') + ' ' + p.ap + ' / ' + frame.limit}
            title={t('普通算力', 'Compute') + ' ' + p.ap + ' / ' + frame.limit}
          >
            {Array.from({ length: frame.limit }, (_, j) => (
              <Zap key={j} data-on={j < p.ap} />
            ))}
            {p.bonus > 0 && (
              <b title={t('临时算力优先消耗', 'Temporary compute is spent first')}>+{p.bonus}</b>
            )}
          </div>
          <Resource side={p} enemy={frame.sides[own ? 1 : 0]} />
        </div>
      </div>
    </section>
  );
}

export function Hand({ frame, submit }: Control) {
  const t = useText();
  const audio = useGameAudio();
  const nextSound = useRef(0);
  const [returned, setReturned] = useState<{ serial: number; uid: string; at: number }>();
  const { hand, event: e } = frame;
  const main = frame.input && e.stage === 'main';
  const gap = Math.min(9.2, 37 / Math.max(1, hand.length - 1));
  const returnedUid = returned?.serial === frame.serial ? returned.uid : undefined;

  function returnCard(uid: string) {
    const now = performance.now();
    if (returnedUid === uid && returned && now - returned.at < 330) return;
    setReturned({ serial: frame.serial, uid, at: now });
    // The shared paper sound lasts about 0.73 s. Don't layer it on rapid clicks.
    if (now >= nextSound.current) {
      nextSound.current = now + 730;
      audio.play('deal');
    }
  }
  return (
    <div className="aw-hand" role="group" aria-label={t('我的手牌', 'My hand')}>
      {hand.map((card, i) => {
        const n = i - (hand.length - 1) / 2;
        const off = n * gap;
        const index = main ? e.items!.findIndex((o) => o.card?.uid === card.uid) : -1;
        const reason = index < 0 ? '' : e.items![index]!.reason;
        const legal = main && index >= 0 && !reason;
        const blocked = returnedUid === card.uid && !!reason;
        const label = card.title + ' · ' + card.price + ' 费 · ' + (reason || card.effect);
        const notes = keywordNotes(card.effect);
        return (
          <button
            type="button"
            key={card.uid}
            className="aw-held"
            data-card={card.id}
            data-uid={card.uid}
            data-returned={blocked || undefined}
            aria-disabled={!legal}
            aria-label={label}
            aria-description={
              notes.map(({ label, text }) => label + '，' + text).join(' ') || undefined
            }
            onPointerEnter={() => setReturned(undefined)}
            onFocus={() => setReturned(undefined)}
            onClick={() => {
              if (legal) submit([index]);
              else if (main && reason) returnCard(card.uid);
            }}
            style={
              {
                '--dx': off + 'cqw',
                '--exposed': (i === hand.length - 1 ? 12.6 : gap) + 'cqw',
                '--dy': off * off * 0.0046 + 'cqw',
                '--tilt': off * 0.38 + 'deg',
                '--fix': -off * 0.24 + 'cqw',
              } as CSSProperties
            }
          >
            <div className="aw-rest">
              <Face card={card} />
              {card.price !== card.cost && <b>{card.price}</b>}
            </div>
            {blocked && (
              <span key={returned?.at} className="aw-return-note" role="status">
                {reason}
              </span>
            )}
            <div
              className="aw-zoom"
              aria-hidden="true"
              data-notes-left={(frame.active === 1 && off > 0) || undefined}
            >
              <Face card={card} />
              <KeywordNotes notes={notes} />
              <span>
                {reason ||
                  (main ? t('打出', 'Play') : t('仅查看', 'Preview only')) +
                    ' · ' +
                    card.price +
                    ' ' +
                    t('费', 'compute')}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
export function DetailCard({ device }: { device: Device }) {
  return (
    <div className="aw-unit-card">
      <DeviceFace device={device} />
      <p>{device.card.detail || device.card.effect}</p>
    </div>
  );
}
