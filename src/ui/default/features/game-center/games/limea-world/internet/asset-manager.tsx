import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  ChevronRight,
  FolderPlus,
  ImageOff,
  Monitor,
  PenLine,
  Search,
  Send,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { useWords } from '../panels';
import libraryIcon from '../icons/asset-library.png?url';
import photosIcon from '../icons/asset-photos.png?url';
import starterIcon from '../icons/asset-starter.png?url';
import generatedIcon from '../icons/asset-generated.png?url';
import type { AssetItem, AssetLibrary } from './asset-library';
import { AssetImage } from './asset-image';
import './asset-manager.css';

type Source = AssetItem['source'];
type Props = {
  library: AssetLibrary;
  children: ReactNode;
  close: () => void;
  use: (item: AssetItem) => void;
  canUse: boolean;
};

const folders = {
  mine: { label: 'assetMine', icon: photosIcon },
  starter: { label: 'assetStarter', icon: starterIcon },
  generated: { label: 'assetGenerated', icon: generatedIcon },
  trash: { label: 'assetTrash', icon: null },
} as const;

function errorKey(error: unknown) {
  switch (error instanceof Error && error.message) {
    case 'invalid':
      return 'assetInvalid';
    case 'limit':
      return 'assetLimit';
    case 'duplicate':
      return 'assetDuplicate';
    case 'name':
      return 'assetBadName';
    default:
      return 'assetStorage';
  }
}

export function AssetManager({ library, children, close, use: onUse, canUse }: Props) {
  const t = useWords();
  const root = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [source, setSource] = useState<Source>('mine');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<ReturnType<typeof errorKey>>();
  const { busy, loading, failed, items } = library;
  const blocked = busy || loading || failed;
  const current = items.find((item) => item.source === source && item.id === selected);

  function navigate(next: Source, id?: string) {
    if (next !== source || !id) setQuery('');
    setSource(next);
    setSelected(id);
    setDraft(undefined);
    setError(undefined);
  }

  function closePreview() {
    lastTile.current =
      root.current?.querySelector<HTMLButtonElement>('[data-asset-item][aria-pressed="true"]') ??
      null;
    setSelected(undefined);
    setDraft(undefined);
    setError(undefined);
  }

  function back() {
    setError(undefined);
    if (draft !== undefined) setDraft(undefined);
    else if (current) closePreview();
    else close();
  }

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (query && !current) setQuery('');
      else back();
    }
    if (event.key === 'F2' && current?.source === 'mine' && !blocked && draft === undefined) {
      event.preventDefault();
      setDraft(current.name);
    }
  });
  useEffect(() => {
    const popup = root.current?.ownerDocument.defaultView;
    popup?.addEventListener('keydown', onKey);
    return () => popup?.removeEventListener('keydown', onKey);
  }, []);

  const preview = useRef<HTMLElement>(null);
  const lastTile = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (selected) preview.current?.focus();
    else lastTile.current?.focus();
    lastTile.current = null;
  }, [selected]);

  async function run(operation: () => Promise<void>) {
    if (blocked) return;
    setError(undefined);
    try {
      await operation();
    } catch (cause) {
      setError(errorKey(cause));
    }
  }

  function act(action: Action) {
    if (!current || blocked) return;
    if (action === 'use') return onUse(current);
    if (action === 'rename') return setDraft(current.name);
    void run(async () => {
      if (action === 'trash') {
        await library.trash(current.id);
        navigate('mine');
      } else if (action === 'restore') {
        await library.restore(current.id);
        navigate('mine', current.id);
      } else {
        const copy = await library.save(current);
        navigate('mine', copy.id);
      }
    });
  }

  function upload(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files);
    void run(async () => {
      await library.upload(list);
      navigate('mine');
    });
  }

  return (
    <div
      className="wn-window wa-manager"
      data-net="assets"
      ref={root}
      onDragEnter={(event) => {
        if (event.dataTransfer.types.includes('Files') && ++dragDepth.current === 1)
          setDragging(true);
      }}
      onDragLeave={() => {
        if (dragDepth.current > 0 && --dragDepth.current === 0) setDragging(false);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        dragDepth.current = 0;
        upload(event.dataTransfer.files);
      }}
    >
      <header className="app-titlebar wn-titlebar">
        <nav className="wn-path" aria-label={t('assets')}>
          <button
            data-asset-action="back"
            aria-label={t('netBack')}
            title={t('netBack')}
            onClick={back}
          >
            <ArrowLeft size={17} />
          </button>
          <button data-asset-action="desktop" onClick={close}>
            <Monitor size={16} />
            {t('fileDesktop')}
          </button>
          <ChevronRight size={14} />
          <button disabled={!current} onClick={closePreview}>
            <img src={libraryIcon} width={22} height={22} alt="" draggable={false} />
            {t('assets')}
          </button>
          {current && (
            <>
              <ChevronRight size={14} />
              <strong>{current.name}</strong>
            </>
          )}
        </nav>
        {children}
      </header>
      <div className="wa-body">
        <nav className="wa-folders" aria-label={t('assets')}>
          {(Object.keys(folders) as Source[]).map((key) => {
            const { label, icon } = folders[key];
            return (
              <button
                key={key}
                data-asset-source={key}
                aria-current={key === source}
                title={t(label)}
                aria-label={t(label)}
                onClick={() => navigate(key)}
              >
                {icon ? <img src={icon} alt="" draggable={false} /> : <Trash2 size={19} />}
                <span>{t(label)}</span>
                <small>{items.filter((item) => item.source === key).length}</small>
              </button>
            );
          })}
          <small>{t('assetLocal')}</small>
        </nav>
        <div className="wa-content">
          <div className="wa-toolbar">
            <h3>{t(folders[source].label)}</h3>
            <label>
              <Search size={15} />
              <input
                type="search"
                data-asset-search=""
                value={query}
                aria-label={t('assetSearch')}
                placeholder={t('assetSearch')}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelected(undefined);
                  setDraft(undefined);
                  setError(undefined);
                }}
              />
            </label>
            <input
              hidden
              type="file"
              multiple
              data-asset-upload=""
              ref={picker}
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => {
                upload(event.target.files);
                event.target.value = '';
              }}
            />
            <button
              className="wa-primary"
              data-asset-action="upload"
              disabled={blocked}
              title={t('assetFormats')}
              onClick={() => picker.current?.click()}
            >
              <Upload size={15} />
              {busy ? t('busy') : t('assetUpload')}
            </button>
          </div>
          {(error || failed) && (
            <div role="alert" className="wa-error" data-asset-error="">
              {t(error ?? 'assetStorage')}
              {failed && <button onClick={library.reload}>{t('try')}</button>}
            </div>
          )}
          <div className="wa-split">
            <div key={source} className="wa-browser">
              {loading ? (
                <p role="status">{t('assetLoading')}</p>
              ) : (
                !failed && (
                  <AssetGrid
                    source={source}
                    items={items}
                    query={query}
                    selected={selected}
                    navigate={navigate}
                    pick={blocked ? undefined : () => picker.current?.click()}
                  />
                )
              )}
            </div>
            {current && (
              <aside
                className="wa-preview"
                data-asset-preview={current.id}
                tabIndex={-1}
                ref={preview}
                aria-label={t('assetPreview')}
              >
                <div className="wa-heading">
                  <strong>{t('assetPreview')}</strong>
                  <button aria-label={t('netBack')} onClick={closePreview}>
                    <X size={17} />
                  </button>
                </div>
                <AssetImage key={current.id} item={current} alt={current.name} />
                {draft !== undefined ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(async () => {
                        await library.rename(current.id, draft);
                        setQuery('');
                        setDraft(undefined);
                      });
                    }}
                  >
                    <input
                      autoFocus
                      data-asset-rename=""
                      aria-label={t('assetName')}
                      value={draft}
                      maxLength={48}
                      onFocus={(event) => event.target.select()}
                      onChange={(event) => setDraft(event.target.value)}
                    />
                    <button data-asset-action="cancel" type="button" disabled={busy} onClick={back}>
                      {t('cancel')}
                    </button>
                    <button data-asset-action="confirm" className="wa-primary" disabled={blocked}>
                      {t('assetConfirm')}
                    </button>
                  </form>
                ) : (
                  <>
                    <h3>{current.name}</h3>
                    <div className="wa-actions">
                      <AssetActions source={source} canUse={canUse} blocked={blocked} act={act} />
                    </div>
                  </>
                )}
                {current.prompt && (
                  <div>
                    <small>{t('assetPrompt')}</small>
                    <p>{current.prompt}</p>
                  </div>
                )}
              </aside>
            )}
          </div>
        </div>
      </div>
      {dragging && !blocked && (
        <div className="wa-overlay">
          <Upload size={30} />
          {t('assetDropActive')}
        </div>
      )}
    </div>
  );
}

function AssetGrid({
  source,
  items,
  query,
  selected,
  navigate,
  pick,
}: {
  source: Source;
  items: AssetItem[];
  query: string;
  selected: string | undefined;
  navigate: (source: Source, id?: string) => void;
  pick: (() => void) | undefined;
}) {
  const t = useWords();
  const folder = items.filter((item) => item.source === source);
  const term = query.trim().toLowerCase();
  const results = folder.filter((item) =>
    [item.name, item.prompt].some((value) => value?.toLowerCase().includes(term)),
  );
  const suggest = source === 'mine' && !folder.length && !term;
  const tiles = suggest ? items.filter((item) => item.source === 'starter').slice(0, 5) : results;

  return (
    <>
      {suggest && (
        <>
          <button className="wa-drop" disabled={!pick} onClick={pick}>
            <img src={libraryIcon} alt="" width={64} height={64} draggable={false} />
            <strong>{t('assetDrop')}</strong>
            <small>{t('assetFormats')}</small>
          </button>
          <div className="wa-suggestions">
            <strong>{t('assetStarter')}</strong>
            <button onClick={() => navigate('starter')}>
              {t('assetAll')}
              <ChevronRight size={15} />
            </button>
          </div>
        </>
      )}
      {tiles.length ? (
        <div className="wa-grid" data-originals={!suggest && source !== 'starter'}>
          {tiles.map((item) => (
            <button
              data-asset-item={item.id}
              key={item.id}
              aria-pressed={item.id === selected}
              title={item.name}
              onClick={() => navigate(item.source, item.id)}
            >
              <AssetImage item={item} lazy />
              <span>{item.name}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="wa-empty">
          <ImageOff size={28} strokeWidth={1.5} />
          <p>
            {t(
              term
                ? 'assetEmptySearch'
                : source === 'trash'
                  ? 'assetEmptyTrash'
                  : 'assetEmptyGenerated',
            )}
          </p>
        </div>
      )}
    </>
  );
}

type Action = 'use' | 'rename' | 'trash' | 'restore' | 'save';

function AssetActions({
  source,
  canUse,
  blocked,
  act,
}: {
  source: Source;
  canUse: boolean;
  blocked: boolean;
  act: (action: Action) => void;
}) {
  const t = useWords();
  if (source === 'trash')
    return (
      <button
        className="wa-primary"
        data-asset-action="restore"
        disabled={blocked}
        onClick={() => act('restore')}
      >
        <Undo2 size={15} />
        {t('assetRestore')}
      </button>
    );
  if (source !== 'mine')
    return (
      <button
        className="wa-primary"
        data-asset-action="save"
        disabled={blocked}
        onClick={() => act('save')}
      >
        <FolderPlus size={15} />
        {t('assetSave')}
      </button>
    );
  return (
    <>
      <button
        className="wa-primary"
        data-asset-action="use"
        disabled={!canUse || blocked}
        title={canUse ? undefined : t('assetCannotUse')}
        onClick={() => act('use')}
      >
        <Send size={15} />
        {t('assetUse')}
      </button>
      <button data-asset-action="rename" disabled={blocked} onClick={() => act('rename')}>
        <PenLine size={15} />
        {t('assetRename')}
      </button>
      <button data-asset-action="trash" disabled={blocked} onClick={() => act('trash')}>
        <Trash2 size={15} />
        {t('assetRemove')}
      </button>
    </>
  );
}
