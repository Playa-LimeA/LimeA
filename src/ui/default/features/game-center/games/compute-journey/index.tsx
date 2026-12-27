import { useCallback, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, FolderOpen, Package, Trash2 } from 'lucide-react';
import type { GamePageProps } from '../../game-registry';
import { PackDownload } from '../../pack-download';
import { installed, removeLegacy, release } from './storage';
import { managePack, readClassicPack, importPack } from '../../pack-library';
import { readPack, type Valley } from './pack';
import { Launcher } from './launcher';
import type { JourneyRecord } from './journey-save.js';
import { useJourneyAudio, type JourneyAudio } from './journey-audio';
import './install.css';
import './journal-frame.css';

const packId = 'compute-journey';

function MapView({
  content,
  manage,
  failed,
  trip,
  services,
  home,
  audio,
}: {
  audio: JourneyAudio;
  content: Valley;
  manage: () => void;
  failed: () => void;
  services: GamePageProps['services'];
  trip: JourneyRecord | undefined;
  home: (setup?: boolean) => void;
}) {
  const { play, soundEnabled } = audio;
  const host = useRef<HTMLDivElement>(null);
  const { t } = useTranslation('shell');
  useLayoutEffect(() => {
    const cancel = new AbortController();
    const current = host.current!;
    void import('./play.js')
      .then(({ mount }) => {
        if (!cancel.signal.aborted)
          return mount(
            current,
            content,
            cancel.signal,
            manage,
            failed,
            trip,
            home,
            play,
            soundEnabled,
            services.gameCenterRequest,
          );
      })
      .catch((error) => {
        if (!cancel.signal.aborted) {
          console.error(error);
          failed();
        }
      });
    return () => cancel.abort();
  }, [content, manage, failed, trip, home, play, soundEnabled, services]);
  return (
    <div className="cj-map" ref={host}>
      <span role="status">{t('gameCenter.journey.loading')}</span>
    </div>
  );
}
type Issue = 'invalid' | 'storage' | 'graphics' | 'damaged';
export default function Journey({ onExit, services }: GamePageProps) {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.journey' });
  const [game, setGame] = useState<Awaited<ReturnType<typeof readPack>>['game']>();
  const content = game?.content;
  const edition = game?.edition ?? release;
  const audio = useJourneyAudio(Boolean(content), game?.music);
  const [present, setPresent] = useState(false);
  const [busy, setBusy] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [issue, setIssue] = useState<Issue>();
  const [confirm, setConfirm] = useState(false);
  const [manage, setManage] = useState(false);
  const [trip, setTrip] = useState<JourneyRecord>();
  const [setup, setSetup] = useState(false);
  const home = useCallback((again = false) => {
    setSetup(again);
    setTrip(undefined);
  }, []);
  const picker = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | null>(null);
  const openManager = useCallback(() => setManage(true), []);
  const unavailable = useCallback(() => {
    home();
    setGame(undefined);
    setIssue('graphics');
    setManage(true);
  }, [home]);
  useEffect(() => {
    const job = new AbortController();
    task.current = job;
    const { signal } = job;
    void (async () => {
      try {
        const { status } = await managePack(services, packId);
        signal.throwIfAborted();
        if (status.installed.length) setPresent(true);
        for (const version of status.installed) {
          try {
            const file = await readClassicPack(services, packId, version, signal);
            const result = await readPack(file, signal);
            if (!signal.aborted) setGame(result.game);
            return;
          } catch {
            signal.throwIfAborted();
          }
        }
        const file = await installed();
        if (!file && status.installed.length) throw Error('No valid installed release');
        if (signal.aborted || !file) return;
        setPresent(true);
        const pack = await readPack(file, signal);
        if (!signal.aborted) setGame(pack.game);
      } catch {
        if (!signal.aborted) setIssue('damaged');
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    })();
    return () => job.abort();
  }, [services]);
  useEffect(() => {
    if (!confirm && !(content && manage)) return;
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!busy) {
        if (confirm) setConfirm(false);
        else {
          setManage(false);
          setIssue(undefined);
        }
      }
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [confirm, content, manage, busy]);
  async function change(file?: Blob, managed = false) {
    const signal = task.current!.signal;
    if (busy || signal.aborted) return;
    setBusy(true);
    setIssue(undefined);
    let writing = false;
    try {
      const result = file ? await readPack(file, signal) : undefined;
      signal.throwIfAborted();
      writing = true;
      if (result) {
        if (!managed) await importPack(services, packId, result.hash, result.data, signal);
      } else {
        await removeLegacy();
        await managePack(services, packId, 'remove');
      }
      if (signal.aborted) return;
      home();
      setGame(result?.game);
      setPresent(Boolean(result));
      setConfirm(false);
      setManage(false);
    } catch {
      if (!signal.aborted) setIssue(writing ? 'storage' : 'invalid');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  const panel = !content || manage;
  const container = useRef<HTMLElement>(null);
  const journal = content?.images.wordmark;
  useLayoutEffect(() => {
    const center = container.current?.closest<HTMLElement>('.game-center');
    if (!center || !content || !journal) return;
    for (const name of ['wordmark', 'book-home'])
      center.style.setProperty('--cj-' + name, 'url("' + content.images[name] + '")');
    return () => {
      center.style.removeProperty('--cj-wordmark');
      center.style.removeProperty('--cj-book-home');
    };
  }, [content, journal]);
  return (
    <section className="cj-root" data-journal={journal ? 'active' : undefined} ref={container}>
      {content && (
        <div className="cj-viewport" inert={panel} data-covered={panel}>
          {content.match && !trip ? (
            <Launcher
              audio={audio}
              services={services}
              content={content}
              manage={openManager}
              setup={setup}
              launch={setTrip}
            />
          ) : (
            <MapView
              audio={audio}
              services={services}
              content={content}
              manage={openManager}
              failed={unavailable}
              trip={trip}
              home={home}
            />
          )}
        </div>
      )}
      {panel && (
        <div className="cj-install">
          <div className="cj-sheet">
            <header>
              <span>{edition.label}</span>
              {t('trial')}
              <b>{t('location')}</b>
            </header>
            <h1>{t('title')}</h1>
            <p>{t(edition.mode)}</p>
            <section className="cj-file">
              {content ? (
                <img width={46} height={46} src={content.images.home} alt="" />
              ) : (
                <Package size={36} strokeWidth={1.6} />
              )}
              <div>
                <strong>{t('region')}</strong>
                <small>.limeajourney · {(edition.bytes / 1048576).toFixed(2)} MiB</small>
              </div>
              <b>
                {busy
                  ? t('checking')
                  : content
                    ? t('installed')
                    : present
                      ? t('attention')
                      : t('optional')}
              </b>
            </section>
            {issue && <p role="alert">{t(issue)}</p>}
            {!busy && !confirm && (
              <PackDownload
                pack="compute-journey"
                services={services}
                action={!present ? 'install' : content && edition !== release ? 'update' : 'repair'}
                onBusy={setDownloading}
                onStart={() => setIssue(undefined)}
                onInstalled={async () =>
                  change(
                    await readClassicPack(services, packId, release, task.current?.signal),
                    true,
                  )
                }
              />
            )}
            <input
              ref={picker}
              type="file"
              hidden
              disabled={busy || downloading || confirm}
              accept=".limeajourney"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void change(file);
              }}
            />
            <div className="cj-actions">
              {confirm ? (
                <>
                  <button disabled={busy} onClick={() => setConfirm(false)}>
                    {t('cancel')}
                  </button>
                  <button className="cj-danger" disabled={busy} onClick={() => void change()}>
                    {t('removeYes')}
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="cj-primary"
                    disabled={busy || downloading}
                    onClick={() => picker.current?.click()}
                  >
                    <FolderOpen size={18} />
                    {busy ? t('checking') : present ? t('replace') : t('import')}
                  </button>
                  {present && (
                    <button disabled={busy || downloading} onClick={() => setConfirm(true)}>
                      <Trash2 size={16} />
                      {t('remove')}
                    </button>
                  )}
                </>
              )}
            </div>
            <small>{confirm ? t('warning') : t('offline')}</small>
            <button
              className="cj-back"
              disabled={busy}
              onClick={() => {
                if (content) {
                  setManage(false);
                  setConfirm(false);
                  setIssue(undefined);
                } else onExit();
              }}
            >
              <ArrowLeft size={15} />
              {content ? t('resume') : t('back')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
