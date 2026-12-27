import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, Pencil, Plus, RefreshCcw, Swords, Trash2 } from 'lucide-react';
import type { GamePageProps } from '../../game-registry';
import type { useDecks } from './use-decks';
import { duelists } from '@/shared/games/ai-wars/roster';
import { book, HERO, type Hero } from '@/shared/games/ai-wars/engine';
import { ids, buildsFor, validateList } from '@/shared/games/ai-wars/catalog';
import type { DeckContent, SavedDeck } from '@/shared/games/ai-wars/decks';
import { Face, icon, useText } from './duel/art';
import { LibraryCards, DeckRows, CardPreview, type Preview } from './library-cards';
import './decks.css';

type Props = GamePageProps & {
  initialHero: Hero;
  library: ReturnType<typeof useDecks>;
  onMenu: () => void;
  onPlay: (deck: SavedDeck) => void;
};
type Question = { message: string; accept: string; run: () => void };

function Confirm({ item, close }: { item: Question; close: () => void }) {
  const t = useText();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="aw-deck-confirm"
      aria-labelledby="aw-deck-question"
      onCancel={close}
    >
      <p id="aw-deck-question">{item.message}</p>
      <button type="button" onClick={close}>
        {t('取消', 'Cancel')}
      </button>
      <button
        type="button"
        data-accept
        onClick={() => {
          close();
          item.run();
        }}
      >
        {item.accept}
      </button>
    </dialog>
  );
}

export default function DeckPage(props: Props) {
  const t = useText();
  const { onMenu } = props;
  const { decks, failed, retry } = props.library;
  useEffect(() => {
    if (decks) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onMenu();
      }
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [decks, onMenu]);
  return (
    <div className="aw-menu">
      <div className="aw-scene aw-builder">
        {decks ? (
          <Editor {...props} decks={decks} />
        ) : (
          <div className="aw-deck-empty">
            <button type="button" onClick={props.onMenu}>
              <ArrowLeft />
              {t('主菜单', 'Menu')}
            </button>
            {failed ? (
              <>
                <span>{t('暂时无法读取牌组', 'Could not load decks')}</span>
                <button type="button" onClick={retry}>
                  {t('重试', 'Retry')}
                </button>
              </>
            ) : (
              t('正在翻开牌组…', 'Opening decks…')
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Editor({
  initialHero,
  library,
  decks,
  services,
  onMenu,
  onExit,
  onPlay,
}: Props & { decks: SavedDeck[] }) {
  const t = useText();
  const heroName = (h: Hero) => t(HERO(h).name, h);
  function blank(h: Hero): DeckContent {
    let n = 1;
    while (decks.some((d) => d.hero === h && d.name === heroName(h) + ' · ' + n)) n++;
    return { hero: h, name: heroName(h) + ' · ' + n, cards: [] };
  }
  const [origin, setOrigin] = useState<DeckContent | SavedDeck>(
    () => decks.find((d) => d.hero === initialHero) ?? blank(initialHero),
  );
  const [name, setName] = useState(origin.name);
  const [cards, setCards] = useState(origin.cards);
  const { hero } = origin;
  const saved = 'id' in origin ? origin : undefined;
  const dirty =
    name !== origin.name || cards.join() !== origin.cards.join() || (!saved && cards.length > 0);
  const [question, ask] = useState<Question>();
  const [busy, setBusy] = useState(false);
  const [note, notify] = useState('');
  const [error, setError] = useState('');
  const [preview, show] = useState<Preview>();
  const available = decks.filter((d) => d.hero === hero);
  const own = cards.filter((id) => book[id]?.owner === hero).length;
  const ready = !validateList(hero, cards, book);
  const counts = new Map<string, number>();
  for (const id of cards) counts.set(id, (counts.get(id) ?? 0) + 1);
  const savedCounts = new Map<Hero, number>();
  for (const d of decks) savedCounts.set(d.hero, (savedCounts.get(d.hero) ?? 0) + 1);
  function open(deck: DeckContent | SavedDeck) {
    setOrigin(deck);
    setName(deck.name);
    setCards(deck.cards);
    setError('');
    notify('');
    show(undefined);
  }
  function leave(run: () => void) {
    if (busy || question) return;
    if (dirty)
      ask({
        message: t('当前牌组有未保存的修改，确定放弃吗？', 'Discard unsaved changes?'),
        accept: t('放弃修改', 'Discard'),
        run,
      });
    else run();
  }
  useEffect(() => {
    const home = (event: Event) => {
      event.preventDefault();
      leave(onExit);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      if (event.repeat) return;
      if (question) ask(undefined);
      else if (preview) show(undefined);
      else leave(onMenu);
    };
    window.addEventListener('game-center:before-home', home);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('game-center:before-home', home);
      window.removeEventListener('keydown', escape, true);
    };
  });
  function edit(id: string, delta: 1 | -1) {
    if (busy) return;
    notify('');
    if (delta < 0) {
      const index = cards.lastIndexOf(id);
      if (index >= 0) setCards(cards.filter((_, i) => i !== index));
      return;
    }
    if (counts.get(id) === 2) return notify(t('同名牌最多 2 张', 'Two copies per card'));
    if (cards.length >= 30) return notify(t('牌组已满 30 张', 'Deck is full (30 cards)'));
    setCards([...cards, id]);
  }
  async function persist(action: 'save' | 'play' | 'delete') {
    if (action === 'delete' && !saved) return;
    if (busy || (action === 'play' && !ready)) return;
    if (action !== 'delete' && !name.trim())
      return setError(t('请填写牌组名称', 'Name your deck first'));
    if (action === 'play' && saved && !dirty) return onPlay(saved);
    setBusy(true);
    setError('');
    notify('');
    show(undefined);
    const previous = saved && { id: saved.id, revision: saved.revision };
    try {
      const reply = await services.gameCenterRequest({
        op: 'ai-wars-decks',
        input:
          action === 'delete' && previous
            ? { action: 'delete', ...previous }
            : { action: 'save', hero, name: name.trim(), cards, ...(previous && { previous }) },
      });
      if (reply.op === 'ai-wars-conflict') {
        setError(
          t(
            '牌组已在别处改变。可复制当前内容另存。',
            'Deck changed elsewhere. Save a copy instead.',
          ),
        );
      } else if (reply.op === 'ai-wars-saved') {
        const deck = reply.deck;
        library.setDecks([deck, ...decks.filter((d) => d.id !== deck.id)]);
        open(deck);
        if (action === 'play') onPlay(deck);
        else notify(ready ? t('已保存', 'Saved') : t('草稿已保存', 'Draft saved'));
      } else if (reply.op === 'ai-wars-deleted' && saved) {
        library.setDecks(decks.filter((d) => d.id !== saved.id));
        open(available.find((d) => d.id !== saved.id) ?? blank(hero));
        notify(t('牌组已删除', 'Deck deleted'));
      } else throw Error('Unexpected deck response');
    } catch {
      setError(
        t(
          '未能写入数据库，修改仍在，请重试。',
          'Write failed. Your changes are still here. Please retry.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  const status =
    error || note || (dirty ? t('未保存', 'Unsaved') : saved ? t('已保存', 'Saved') : '');
  return (
    <>
      <div className="aw-workbook" inert={busy || !!question}>
        <header className="awb-head">
          <button type="button" data-deck-back onClick={() => leave(onMenu)}>
            <ArrowLeft />
            {t('我的牌组', 'My decks')}
          </button>
          <nav aria-label={t('构筑角色', 'Deck hero')}>
            {duelists.map((h) => (
              <button
                type="button"
                key={h}
                data-deck-hero={h}
                aria-pressed={hero === h}
                onClick={() => {
                  if (hero !== h) leave(() => open(decks.find((d) => d.hero === h) ?? blank(h)));
                }}
              >
                <img alt="" src={icon(h.toLowerCase())} />
                {heroName(h)}
                {savedCounts.has(h) && (
                  <small title={t('已保存的牌组和草稿', 'Saved decks and drafts')}>
                    {savedCounts.get(h)}
                  </small>
                )}
              </button>
            ))}
          </nav>
        </header>
        <LibraryCards key={hero} hero={hero} counts={counts} edit={edit} show={show} />
        <section className="awb-page">
          <div className="awb-folder">
            <select
              aria-label={t('我的牌组', 'My decks')}
              data-library
              value={saved?.id ?? ''}
              onChange={(e) => {
                const d = available.find((v) => v.id === e.target.value);
                if (d) leave(() => open(d));
              }}
            >
              {!saved && <option value="">{t('未存档', 'New deck')}</option>}
              {available.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ·{' '}
                  {validateList(hero, d.cards, book) ? t('草稿', 'Draft') : t('可出战', 'Ready')}
                </option>
              ))}
            </select>
            <button type="button" data-new onClick={() => leave(() => open(blank(hero)))}>
              <Plus />
              {t('新建', 'New')}
            </button>
          </div>
          <div className="awb-name">
            <label>
              <Pencil />
              <input
                value={name}
                aria-label={t('牌组名称', 'Deck name')}
                placeholder={t('牌组名称', 'Deck name')}
                maxLength={24}
                onChange={(e) => {
                  setName(e.target.value);
                  notify('');
                  setError('');
                }}
              />
            </label>
            <button
              type="button"
              data-copy
              title={t('复制为新牌组', 'Duplicate deck')}
              disabled={!cards.length && !saved}
              onClick={() =>
                open({ hero, cards, name: name.trim().slice(0, 17) + t(' · 副本', ' · Copy') })
              }
            >
              <Copy />
            </button>
            <button
              type="button"
              data-remove-deck
              title={t('删除牌组', 'Delete deck')}
              disabled={!saved}
              onClick={() =>
                ask({
                  message: t(
                    '确定删除「' + saved!.name + '」及当前修改吗？',
                    'Delete “' + saved!.name + '” and its changes?',
                  ),
                  accept: t('删除', 'Delete'),
                  run: () => void persist('delete'),
                })
              }
            >
              <Trash2 />
            </button>
          </div>
          <div className="awb-summary">
            <span>
              {t('专属', 'Class')} <b>{own}</b>
            </span>
            <span>
              {t('通用', 'Neutral')} <b>{cards.length - own}</b>
            </span>
            <strong data-ready={ready}>
              {ready && <Check />}
              {cards.length}/30
            </strong>
          </div>
          <div className="awb-progress">
            <i style={{ width: (own / 30) * 100 + '%' }} />
            <i style={{ width: ((cards.length - own) / 30) * 100 + '%' }} />
          </div>
          {cards.length ? (
            <DeckRows counts={counts} edit={edit} show={show} />
          ) : (
            <div className="awb-starters">
              <h3>{t('从预组复制', 'Copy a preset')}</h3>
              {buildsFor(hero).map((b, i) => (
                <button
                  type="button"
                  key={b.name}
                  data-template={i}
                  onClick={() => {
                    setCards(ids(b));
                    if (!saved && name === origin.name) setName(b.name + t(' · 改', ' · Edit'));
                    notify('');
                  }}
                >
                  <span>
                    {b.core.map((id) => (
                      <Face key={id} card={book[id]!} />
                    ))}
                  </span>
                  <span>
                    <b>{b.name}</b>
                    <small>{b.style}</small>
                  </span>
                  <Plus />
                </button>
              ))}
            </div>
          )}
          <div role="status" className="awb-status" data-error={!!error}>
            {busy
              ? t('保存中…', 'Saving…')
              : status || t('同名牌最多带 2 张', 'Up to 2 copies per card')}
          </div>
          <div className="awb-actions">
            <button
              type="button"
              data-save-deck
              disabled={(!dirty && !!saved) || !name.trim()}
              onClick={() => void persist('save')}
            >
              {ready ? t('保存牌组', 'Save deck') : t('存为草稿', 'Save draft')}
            </button>
            <button
              type="button"
              data-play-deck
              disabled={!ready || !name.trim()}
              onClick={() => void persist('play')}
            >
              <Swords />
              {dirty ? t('保存并对战', 'Save & play') : t('去对战', 'Play')}
            </button>
          </div>
        </section>
        {preview && !question && <CardPreview preview={preview} />}
      </div>
      {question && <Confirm item={question} close={() => ask(undefined)} />}
      {error && (
        <button className="awb-reload" type="button" onClick={() => leave(library.retry)}>
          <RefreshCcw />
          {t('重新读取', 'Reload')}
        </button>
      )}
    </>
  );
}
