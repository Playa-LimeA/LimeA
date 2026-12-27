import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, Search, Zap } from 'lucide-react';
import { book, bonusId, type Hero } from '@/shared/games/ai-wars/engine';
import { keywordNotes } from '@/shared/games/ai-wars/keywords';
import { Face, art, useText } from './duel/art';

export type Preview = { id: string; left: boolean };
type Controls = {
  counts: Map<string, number>;
  edit: (id: string, delta: 1 | -1) => void;
  show: (preview?: Preview) => void;
};
const costs = [0, 1, 2, 3, 4];
const byCost = (a: string, b: string) =>
  (book[a]?.cost ?? 99) - (book[b]?.cost ?? 99) || a.localeCompare(b);
const size = 12;

export function CardPreview({ preview: { id, left } }: { preview: Preview }) {
  const card = book[id]!;
  const notes = keywordNotes(card.effect);
  return (
    <aside className="awb-preview" data-left={left} aria-hidden="true">
      <Face card={card} />
      {!!notes.length && (
        <div>
          {notes.map((note) => (
            <section key={note.label}>
              <b>{note.label}</b>
              <p>{note.text}</p>
            </section>
          ))}
        </div>
      )}
    </aside>
  );
}

export function LibraryCards({ hero, counts, edit, show }: Controls & { hero: Hero }) {
  const t = useText();
  const [page, toPage] = useState(0);
  const [query, search] = useState('');
  const [owner, setOwner] = useState('');
  const [kind, setKind] = useState('');
  const [cost, setCost] = useState(-1);
  const [hover, setHover] = useState<Preview>();
  useEffect(() => {
    if (!hover) return;
    const timer = window.setTimeout(() => show(hover), 360);
    return () => window.clearTimeout(timer);
  }, [hover, show]);
  function stop() {
    setHover(undefined);
    show(undefined);
  }
  function jump(index = 0) {
    stop();
    toPage(index);
  }
  const collection = Object.keys(book).filter(
    (id) => id !== bonusId && [hero, 'Neutral'].includes(book[id]!.owner),
  );
  const kinds = [...new Set(collection.map((id) => book[id]!.kind))];
  const hits = collection
    .filter((id) => {
      const c = book[id]!;
      return (
        (!owner || c.owner === owner) &&
        (!kind || c.kind === kind) &&
        (cost < 0 || cost === c.cost) &&
        (c.title + ' ' + c.effect + ' ' + c.kind + ' ' + id)
          .toLowerCase()
          .includes(query.trim().toLowerCase())
      );
    })
    .sort(
      (a, b) =>
        Number(book[a]!.owner === 'Neutral') - Number(book[b]!.owner === 'Neutral') || byCost(a, b),
    );
  const pages = Math.max(1, Math.ceil(hits.length / size));
  const curve = costs.map((n) =>
    [...counts].reduce((sum, [id, num]) => sum + (book[id]?.cost === n ? num : 0), 0),
  );
  return (
    <section className="awb-library" aria-label={t('可选卡牌', 'Card library')}>
      <div className="awb-tools">
        <div className="awb-tabs">
          {[
            ['', t('全部', 'All')],
            [hero, t('专属', 'Class')],
            ['Neutral', t('通用', 'Neutral')],
          ].map(([id, label]) => (
            <button
              type="button"
              key={id}
              data-owner={id}
              aria-pressed={owner === id}
              onClick={() => {
                setOwner(id!);
                jump();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          aria-label={t('卡牌类型', 'Card type')}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            jump();
          }}
        >
          <option value="">{t('所有类型', 'All types')}</option>
          {kinds.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <label>
          <Search />
          <input
            type="search"
            placeholder={t('搜索卡名、效果或关键词', 'Name, effect or keyword')}
            aria-label={t('搜索卡牌', 'Find cards')}
            value={query}
            onChange={(e) => {
              search(e.target.value);
              jump();
            }}
          />
        </label>
      </div>
      <div className="awb-costs">
        <Zap fill="#ffda59" />
        {t('费用', 'Cost')}
        {[-1, ...costs].map((n) => (
          <button
            key={n}
            type="button"
            data-cost={n}
            aria-pressed={cost === n}
            onClick={() => {
              setCost(n === cost ? -1 : n);
              jump();
            }}
          >
            {n === -1 ? t('不限', 'Any') : n}
          </button>
        ))}
        <span>{t('共 ' + hits.length + ' 张', hits.length + ' cards')}</span>
      </div>
      <div className="awb-grid">
        {hits.slice(page * size, (page + 1) * size).map((id, i) => {
          const qty = counts.get(id) ?? 0;
          const card = book[id]!;
          return (
            <button
              key={id}
              type="button"
              data-add={id}
              data-count={qty}
              aria-label={t('加入 ', 'Add ') + card.title + ' · ' + qty + '/2'}
              onMouseEnter={() => setHover({ id, left: i % 6 >= 3 })}
              onMouseLeave={stop}
              onFocus={(e) => {
                if (e.currentTarget.matches(':focus-visible')) setHover({ id, left: i % 6 >= 3 });
              }}
              onBlur={stop}
              onClick={() => edit(id, 1)}
              onContextMenu={(e) => {
                e.preventDefault();
                edit(id, -1);
              }}
            >
              <Face card={card} />
              {!!qty && (
                <b>
                  {qty === 2 && <span>✓</span>} ×{qty}
                </b>
              )}
            </button>
          );
        })}
        {!hits.length && (
          <div className="awb-no-result">
            {t('没有符合条件的卡牌', 'No matching cards')}
            <button
              type="button"
              onClick={() => {
                setCost(-1);
                setKind('');
                setOwner('');
                search('');
                jump();
              }}
            >
              {t('清除筛选', 'Clear filters')}
            </button>
          </div>
        )}
      </div>
      <footer>
        <div className="awb-curve" aria-label={t('费用曲线', 'Mana curve')}>
          {curve.map((n, i) => (
            <div key={i} title={t(i + ' 费 · ' + n + ' 张', i + ' cost · ' + n + ' cards')}>
              <i style={{ height: Math.max(0.13, (n / Math.max(5, ...curve)) * 1.35) + 'cqw' }} />
              <b>{i}</b>
            </div>
          ))}
        </div>
        <small>
          {t(
            '左键加入 · 右键移除 · 悬停看大图',
            'Click to add · Right-click to remove · Hover to inspect',
          )}
        </small>
        <button
          type="button"
          title={t('上一页', 'Previous')}
          data-prev
          disabled={!page}
          onClick={() => jump(page - 1)}
        >
          <ChevronLeft />
        </button>
        <strong>
          {page + 1} / {pages}
        </strong>
        <button
          type="button"
          title={t('下一页', 'Next')}
          data-next
          disabled={page + 1 >= pages}
          onClick={() => jump(page + 1)}
        >
          <ChevronRight />
        </button>
      </footer>
    </section>
  );
}

export function DeckRows({ counts, edit, show }: Controls) {
  const t = useText();
  return (
    <div className="awb-rows" onScroll={() => show(undefined)}>
      {[...counts.keys()].sort(byCost).map((id) => {
        const card = book[id];
        const label = card?.title ?? id;
        return (
          <div className="awb-row" key={id} data-row={id} onMouseLeave={() => show(undefined)}>
            <b>{card?.cost ?? '?'}</b>
            <span className="awb-mini">{card && <img src={art(id)} alt="" />}</span>
            <span
              onMouseEnter={() => {
                if (card) show({ id, left: false });
              }}
            >
              {label}
            </span>
            <button
              type="button"
              aria-label={t('移除 ', 'Remove ') + label}
              onClick={() => edit(id, -1)}
              onMouseEnter={() => show(undefined)}
            >
              <Minus />
            </button>
            <strong>×{counts.get(id)}</strong>
            <button
              type="button"
              aria-label={t('再加一张 ', 'Add another ') + label}
              onClick={() => edit(id, 1)}
              disabled={!card || counts.get(id) === 2}
              onMouseEnter={() => show(undefined)}
            >
              <Plus />
            </button>
          </div>
        );
      })}
    </div>
  );
}
