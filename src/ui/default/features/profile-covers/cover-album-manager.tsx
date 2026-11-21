import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ImagePlus, Images, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import {
  coverSrc,
  defaultCoverEntries,
  prepareCoverFile,
  refreshCoverAlbum,
  saveCoverAlbum,
  type CoverEntry,
  type useCoverAlbum,
} from './cover-album';
import './cover-album-manager.css';

const coverTitles: Record<string, 'soda' | 'train' | 'letter'> = {
  soda: 'soda',
  train: 'train',
  letter: 'letter',
};

export function CoverAlbumManager({
  album,
  onOpenChange,
}: {
  album: ReturnType<typeof useCoverAlbum>;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('shell', { keyPrefix: 'settings.profilePage.album' });
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Pick<typeof album, 'entries' | 'revision'> | null>(null);
  const [busy, setBusy] = useState<'import' | 'save' | 'reload' | null>(null);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const switchGroupId = useId();
  const session = useRef(0);
  useEffect(
    () => () => {
      session.current++;
    },
    [],
  );

  const { entries, revision } = draft ?? album;
  const available = album.status === 'ready';
  const stale = conflict || (draft !== null && available && draft.revision !== album.revision);
  const locked = busy !== null || !available || stale;
  const count = entries.filter((entry) => entry.enabled).length;

  function changeOpen(next: boolean) {
    session.current++;
    setDraft(null);
    setBusy(null);
    setError('');
    setConflict(false);
    setOpen(next);
    onOpenChange(next);
  }

  function edit(next: CoverEntry[]) {
    setDraft({ entries: next, revision });
    setError('');
  }

  function move(entry: CoverEntry, to: number) {
    const next = entries.filter((item) => item.id !== entry.id);
    next.splice(to, 0, entry);
    edit(next);
  }

  async function addFiles(files: File[]) {
    if (!files.length || locked) return;
    const token = session.current;
    const added: CoverEntry[] = [];
    setError('');
    setBusy('import');
    for (const file of files) {
      try {
        added.push(await prepareCoverFile(file));
      } catch (cause) {
        if (session.current === token) {
          setError(
            t(cause instanceof Error && cause.message === 'invalid' ? 'invalid' : 'importFailed', {
              name: file.name,
            }),
          );
          setBusy(null);
        }
        return;
      }
      if (session.current !== token) return;
    }
    edit([...entries, ...added]);
    setBusy(null);
  }

  async function reload() {
    const token = session.current;
    setBusy('reload');
    try {
      await refreshCoverAlbum();
      if (session.current === token) {
        setDraft(null);
        setConflict(false);
        setError('');
      }
    } catch {
      if (session.current === token) setError(t('readFailed'));
    } finally {
      if (session.current === token) setBusy(null);
    }
  }

  async function save() {
    if (!draft || !count || locked) return;
    const token = session.current;
    setBusy('save');
    setError('');
    try {
      await saveCoverAlbum(draft.revision, draft.entries);
      if (session.current === token) changeOpen(false);
    } catch (cause) {
      if (session.current !== token) return;
      if (cause instanceof Error && cause.message === 'conflict') setConflict(true);
      else setError(t('saveFailed'));
      setBusy(null);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy !== 'save') changeOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Images aria-hidden="true" />
          {t('manage')}
        </Button>
      </DialogTrigger>
      <DialogContent className="cover-album-dialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('manage')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        {(available || draft) && (
          <>
            <div className="cover-album-toolbar">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={locked}
                onClick={() => picker.current?.click()}
              >
                <ImagePlus aria-hidden="true" />
                {t(busy === 'import' ? 'adding' : 'add')}
              </Button>
              <span role="status">{count ? t('selected', { count }) : t('selectOne')}</span>
              <input
                ref={picker}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                hidden
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = '';
                  void addFiles(files);
                }}
              />
            </div>
            <ol className="cover-album-list">
              {entries.map((entry, index) => {
                const name = entry.name ?? t(coverTitles[entry.id] ?? 'legacy');
                const switchId = `${switchGroupId}-${entry.id}`;
                return (
                  <li key={entry.id}>
                    <Switch
                      id={switchId}
                      checked={entry.enabled}
                      disabled={locked}
                      onCheckedChange={(enabled) =>
                        edit(
                          entries.map((item) =>
                            item.id === entry.id ? { ...item, enabled } : item,
                          ),
                        )
                      }
                    />
                    <label htmlFor={switchId} className="cover-album-choice">
                      <img src={coverSrc(entry)} alt="" draggable={false} />
                      <span title={name}>{name}</span>
                    </label>
                    <div className="cover-album-row-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('up', { name })}
                        title={t('up', { name })}
                        disabled={locked || index === 0}
                        onClick={() => move(entry, index - 1)}
                      >
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('down', { name })}
                        title={t('down', { name })}
                        disabled={locked || index === entries.length - 1}
                        onClick={() => move(entry, index + 1)}
                      >
                        <ArrowDown aria-hidden="true" />
                      </Button>
                      {entry.image && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('remove', { name })}
                          title={t('remove', { name })}
                          disabled={locked}
                          onClick={() => edit(entries.filter((item) => item.id !== entry.id))}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        {album.status === 'loading' && !draft && <p role="status">{t('loading')}</p>}
        {(stale || album.status === 'error' || error) && (
          <div className="cover-album-feedback">
            <p role="alert">{error || t(stale ? 'conflict' : 'readFailed')}</p>
            {(stale || album.status === 'error') && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void reload()}
              >
                {t('reload')}
              </Button>
            )}
          </div>
        )}
        <DialogFooter className="cover-album-footer">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={locked}
            onClick={() =>
              edit([
                ...defaultCoverEntries(),
                ...entries
                  .filter((item) => item.image)
                  .map((item) => ({ ...item, enabled: false })),
              ])
            }
          >
            {t('reset')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy === 'save'}
            onClick={() => changeOpen(false)}
          >
            {t('cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={locked || !draft || count === 0}
            onClick={() => void save()}
          >
            {t('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
