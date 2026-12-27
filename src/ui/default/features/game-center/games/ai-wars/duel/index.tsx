import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Swords,
  X,
  Layers3,
} from 'lucide-react';
import type { GamePageProps } from '../../../game-registry';
import { buildsFor, ids, validateList } from '@/shared/games/ai-wars/catalog';
import type { useDecks } from '../use-decks';
import { HERO, book } from '@/shared/games/ai-wars/engine';
import { opponent, type Duelist, type MatchSetup } from '@/shared/games/ai-wars/match';
import { duelists } from '@/shared/games/ai-wars/roster';
import { Face, portrait, icon, useText } from './art';
import { PackButton, type MotionPack } from '../motion-pack';
import { Battle } from './battle';
import './scene.css';
import './battle.css';

type Props = GamePageProps & {
  initialHero: Duelist;
  initialDeck: string | undefined;
  library: ReturnType<typeof useDecks>;
  onMenu: () => void;
  idle: boolean;
  pack: MotionPack;
};
type First = 'random' | 'player' | 'cpu';
function roll() {
  return Math.floor(Math.random() * 0x100000000);
}

export default function DuelPage({
  initialHero,
  initialDeck,
  library,
  services,
  idle,
  onMenu,
  onExit,
  pack,
}: Props) {
  const t = useText();
  const [[hero, rival], setPair] = useState<[Duelist, Duelist]>([
    initialHero,
    opponent(initialHero),
  ]);
  const [indexes, setIndexes] = useState({
    DeepSeek: 0,
    GLM: 0,
    GPT: 0,
    Claude: 0,
    Qwen: 0,
    Gemini: 0,
  });
  const [first, setFirst] = useState<First>('random');
  const [setup, start] = useState<MatchSetup>();
  const [inspect, inspectDeck] = useState<Duelist>();
  const [fast, setFast] = useState(false);
  const [choices, choose] = useState<Partial<Record<Duelist, string>>>(
    initialDeck ? { [initialHero]: initialDeck } : {},
  );
  const playable = (library.decks ?? []).filter(
    (d) => d.hero === hero && !validateList(hero, d.cards, book),
  );
  const custom = playable.find((d) => d.id === choices[hero]);
  const customLabel = t('自建牌组', 'Custom deck');
  function selection(who: Duelist) {
    if (who === hero && custom) {
      const { cards, name } = custom;
      const own = cards.filter((id) => book[id]!.owner === who).length;
      const neutral = cards.length - own;
      const low = cards.filter((id) => book[id]!.cost <= 1).length;
      const attacks = cards.filter((id) => book[id]!.kind === '攻击').length;
      return {
        name,
        cards,
        style: customLabel,
        core: [...new Set(cards)].slice(0, 3),
        plan: t(
          `专属 ${own} 张 · 通用 ${neutral} 张。包含 ${low} 张 0～1 费牌，${attacks} 张攻击牌。`,
          `${own} class, ${neutral} neutral. ${low} low-cost cards (0–1), ${attacks} attacks.`,
        ),
      };
    }
    const preset = buildsFor(who)[indexes[who]]!;
    return { ...preset, cards: ids(preset) };
  }
  const build = selection(hero);
  const detail = inspect && selection(inspect);
  useEffect(() => {
    if (setup) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (inspect) inspectDeck(undefined);
      else onMenu();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [inspect, onMenu, setup]);
  function begin() {
    start({
      hero,
      rival,
      deck: indexes[hero],
      ...(custom && { custom: { name: custom.name, hero, cards: [...custom.cards] } }),
      rivalDeck: indexes[rival],
      lead: first === 'random' ? (Math.random() < 0.5 ? 0 : 1) : first === 'player' ? 0 : 1,
      seed: roll(),
    });
  }
  function side(who: Duelist) {
    const own = who === hero;
    const label = own ? t('我方', 'You') : t('电脑', 'CPU');
    const all = buildsFor(who);
    const selected = selection(who);
    const total = all.length + (own ? playable.length : 0);
    const position = own && custom ? all.length + playable.indexOf(custom) : indexes[who];
    function pick(index: number) {
      if (own) choose((prev) => ({ ...prev, [hero]: playable[index - all.length]?.id ?? '' }));
      if (index < all.length) setIndexes((prev) => ({ ...prev, [who]: index }));
    }
    const change = (delta: number) => pick((position + delta + total) % total);
    return (
      <section
        className="aw-team"
        key={who}
        data-side={who === hero ? 'player' : 'cpu'}
        data-hero={who}
      >
        <h2>
          <span>{label}</span>
          {t(HERO(who).name, who)}
        </h2>
        <img src={portrait(who)} alt={who} />
        <div role="group" aria-label={label + t('角色', ' character')} className="aw-pick-hero">
          {duelists.map((id) => {
            const swap = id === (own ? rival : hero);
            const name = t(HERO(id).name, id);
            return (
              <button
                type="button"
                key={id}
                data-pick={id}
                aria-pressed={id === who}
                aria-label={name}
                title={name + (swap ? t(' · 交换角色', ' · Switch sides') : '')}
                onClick={() => setPair(swap ? [rival, hero] : own ? [id, rival] : [hero, id])}
              >
                <img src={icon(id.toLowerCase())} alt="" />
              </button>
            );
          })}
        </div>
        <div className="aw-deck-picker">
          <button
            type="button"
            aria-label={t('上一套牌组', 'Previous deck')}
            onClick={() => change(-1)}
          >
            <ChevronLeft />
          </button>
          <button
            type="button"
            onClick={() => inspectDeck(who)}
            title={t('查看牌组', 'Inspect deck')}
          >
            <strong title={selected.name}>{selected.name}</strong>
            <span>
              <Layers3 />
              {selected.style} · {position + 1}/{total}
            </span>
          </button>
          <button type="button" aria-label={t('下一套牌组', 'Next deck')} onClick={() => change(1)}>
            <ChevronRight />
          </button>
        </div>
        {own && playable.length > 0 && (
          <select
            className="aw-load-deck"
            aria-label={t('选择牌组', 'Select deck')}
            value=""
            onChange={(e) => pick(Number(e.target.value))}
          >
            <option value="" disabled hidden>
              {t(
                `切换牌组 · 自建 ${playable.length} 套`,
                `Switch deck · ${playable.length} custom`,
              )}
            </option>
            <optgroup label={customLabel}>
              {playable.map((d, i) => (
                <option key={d.id} value={all.length + i}>
                  {d.name}
                </option>
              ))}
            </optgroup>
            <optgroup label={t('预组', 'Presets')}>
              {all.map((d, i) => (
                <option key={d.name} value={i}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          </select>
        )}
        {own && library.failed && (
          <button type="button" onClick={library.retry}>
            {t('重新读取我的牌组', 'Reload my decks')}
          </button>
        )}
      </section>
    );
  }
  return (
    <div className="aw-menu aw-game" data-motion={idle}>
      <div className="aw-scene aw-desk">
        {setup ? (
          <Battle
            key={setup.seed}
            setup={setup}
            services={services}
            motion={pack.release}
            idle={idle}
            fast={fast}
            onFast={() => setFast((v) => !v)}
            onMenu={onMenu}
            onHome={onExit}
            onChange={() => start(undefined)}
            onReplay={begin}
          />
        ) : (
          <div className="aw-setup">
            <button className="aw-paper-button aw-to-menu" type="button" onClick={onMenu}>
              <ArrowLeft />
              {t('主菜单', 'Main menu')}
            </button>
            <PackButton pack={pack} />
            {side(hero)}
            {side(rival)}
            <section className="aw-pairing">
              <h1>
                <Swords />
                {t('1V1 人机对战', '1 vs 1 · CPU')}
              </h1>
              <button
                className="aw-flip"
                data-flip
                type="button"
                onClick={() => setPair([rival, hero])}
              >
                <ArrowLeftRight />
                {t('交换角色', 'Switch sides')}
              </button>
              <div className="aw-playbook">
                <h3>
                  {t(HERO(hero).name, hero)} · {build.style}
                </h3>
                <p>{build.plan}</p>
                <div>
                  {build.core.map((id) => (
                    <Face key={id} card={book[id]!} />
                  ))}
                </div>
              </div>
              <div className="aw-initiative" aria-label={t('先手设置', 'Turn order')} role="group">
                {(['random', 'player', 'cpu'] as const).map((mode, i) => (
                  <button
                    type="button"
                    data-lead={mode}
                    aria-pressed={first === mode}
                    key={mode}
                    onClick={() => setFirst(mode)}
                  >
                    {[t('随机', 'Random'), t('我先手', 'I start'), t('我后手', 'CPU starts')][i]}
                  </button>
                ))}
              </div>
              <button
                type="button"
                data-start
                disabled={pack.status === 'busy'}
                className="aw-paper-button aw-gold"
                onClick={begin}
              >
                {t('开始对战', 'Start battle')} <ChevronRight />
              </button>
            </section>
            {detail && inspect && (
              <div className="aw-veil" onClick={() => inspectDeck(undefined)}>
                <section
                  className="aw-popup aw-roster"
                  role="dialog"
                  aria-modal="true"
                  aria-label={detail.name}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="aw-close"
                    onClick={() => inspectDeck(undefined)}
                    aria-label={t('关闭', 'Close')}
                  >
                    <X />
                  </button>
                  <h2>
                    {t(HERO(inspect).name, inspect)} · {detail.name}
                  </h2>
                  <p>
                    {HERO(inspect).passive} {HERO(inspect).power}（{HERO(inspect).fee} 费）
                    {HERO(inspect).skill}
                  </p>
                  <div>
                    {Array.from(new Set(detail.cards)).map((id) => {
                      const c = book[id]!;
                      return (
                        <div key={id} title={c.detail}>
                          <b>{c.cost}</b>
                          <strong>
                            {c.title} × {detail.cards.filter((k) => k === id).length}
                          </strong>
                          <span>{c.effect}</span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
