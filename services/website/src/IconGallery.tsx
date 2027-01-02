import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { IconMeta } from 'scrapbook-icons';
import './icon-gallery.css';

type Catalog = typeof import('scrapbook-icons');

// Keep the SVG's own styles and identifiers isolated, including repeated clip paths in avatars.
function imageUrl(svg: string) {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function IconPreview({ icon, svg, close }: { icon: IconMeta; svg: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const src = imageUrl(svg);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      className="icon-preview shop-card"
      ref={dialog}
      aria-labelledby="icon-preview-name"
      onClose={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div>
        <header>
          <h2 id="icon-preview-name">{icon.name}</h2>
          <button type="button" aria-label="关闭预览" onClick={() => dialog.current?.close()}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M6 18 18 6" />
            </svg>
          </button>
        </header>
        <img src={src} alt={icon.name} />
        <p>
          {icon.group} · <code>{icon.id}</code>
        </p>
        <a href={src} download={icon.id + '.svg'}>
          下载 SVG
        </a>
      </div>
    </dialog>
  );
}

function IconCollection({ catalog }: { catalog: Catalog }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [selected, setSelected] = useState<IconMeta | null>(null);
  const start = useRef<HTMLDivElement>(null);
  const results = catalog.searchIcons(query, group);

  function filter(text: string, category: string) {
    setQuery(text);
    setGroup(category);
    // A filter changed deep in the list should show its first match, without moving the hero.
    const gallery = start.current;
    if (
      gallery &&
      gallery.getBoundingClientRect().top < parseFloat(getComputedStyle(gallery).scrollMarginTop)
    ) {
      gallery.scrollIntoView({ behavior: 'instant' });
    }
  }

  return (
    <div className="icon-collection" ref={start}>
      <div className="icon-toolbar">
        <h2>
          图标一览 <span role="status">{results.length} 枚</span>
        </h2>
        <label>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="7" />
            <path d="m16 16 5 5" />
          </svg>
          <input
            type="search"
            aria-label="搜索图标"
            placeholder="搜索图标"
            value={query}
            onChange={(event) => filter(event.target.value, group)}
          />
        </label>
        <select
          aria-label="图标分类"
          value={group}
          onChange={(event) => filter(query, event.target.value)}
        >
          <option value="">全部分类</option>
          {catalog.iconGroups.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </div>

      {catalog.iconGroups.map((name) => {
        const icons = results.filter((icon) => icon.group === name);
        if (!icons.length) return null;
        return (
          <section className="icon-group" key={name}>
            <h3>
              {name}
              <span>{icons.length}</span>
            </h3>
            <div className="icon-grid">
              {icons.map((icon) => (
                <button
                  type="button"
                  key={icon.id}
                  title={icon.id}
                  aria-haspopup="dialog"
                  onClick={() => setSelected(icon)}
                >
                  <img src={imageUrl(catalog.svgById[icon.id])} loading="lazy" alt="" />
                  {icon.name}
                </button>
              ))}
            </div>
          </section>
        );
      })}
      {results.length === 0 && (
        <div className="icon-message">
          <p>没有找到匹配的图标</p>
          <button type="button" onClick={() => filter('', '')}>
            查看全部图标
          </button>
        </div>
      )}
      {selected && (
        <IconPreview
          icon={selected}
          svg={catalog.svgById[selected.id]}
          close={() => setSelected(null)}
        />
      )}
    </div>
  );
}

export function IconGallery({ id }: { id: string }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    import('scrapbook-icons').then(
      (icons) => {
        if (active) setCatalog(icons);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="product-guide icon-gallery" id={id} tabIndex={-1} aria-label="图标一览">
      {catalog ? (
        <IconCollection catalog={catalog} />
      ) : failed ? (
        <div className="icon-message" role="alert">
          <p>图标暂时没加载出来</p>
          <button type="button" onClick={() => window.location.reload()}>
            刷新重试
          </button>
        </div>
      ) : (
        <p className="icon-message" role="status">
          正在加载图标…
        </p>
      )}
    </section>
  );
}
