import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FolderOpen, Pause, Play, RefreshCw, ShieldCheck, X } from 'lucide-react';
import {
  optionalPacks,
  type OptionalPack,
  type PackStatus,
} from '../../../../shared/games/optional-packs';
import type { CharacterMarketSource } from '../../../../shared/contracts/character-market';
import type { GamePageProps } from './game-registry';
import { managePack, readClassicPack } from './pack-library';
import './pack-download.css';

interface Props {
  pack: OptionalPack;
  services: GamePageProps['services'];
  action: 'install' | 'update' | 'repair';
  onStart(): void;
  onBusy(busy: boolean): void;
  install(file: File): Promise<void>;
}
const mib = (bytes: number) => (bytes / 1048576).toFixed(2);
type Activity = 'download' | 'verify' | 'choose' | 'discard' | 'stopping' | 'opening';
type Notice = 'failed' | 'space' | 'verified' | 'damaged' | 'storage';
export function PackDownload({ pack, services, action, onStart, onBusy, install }: Props) {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.downloadPack' });
  const [preference, setPreference] = useState<CharacterMarketSource>();
  const [status, setStatus] = useState<PackStatus>();
  const [progress, setProgress] = useState<{
    received: number;
    checking: boolean;
    source?: CharacterMarketSource;
  }>();
  const [activity, setActivity] = useState<Activity>();
  const [notice, setNotice] = useState<Notice>();
  const active = useRef<string | undefined>(undefined);
  const alive = useRef(false);
  const target = optionalPacks[pack];
  const version = 'label' in target ? target.label : 'V' + target.version;
  const source = progress?.source ?? preference;

  useLayoutEffect(() => {
    let mounted = true;
    alive.current = true;
    const unsubscribe = services.onGameCenterEvent((e) => {
      if (e.type === 'game-pack-source') setPreference(e.source);
      if (e.type === 'game-pack-progress' && e.requestId === active.current) setProgress(e);
    });
    void services
      .gameCenterRequest({ op: 'game-pack-source' })
      .then((e) => {
        if (mounted && e.op === 'game-pack-source') setPreference(e.source);
      })
      .catch(() => {});
    void managePack(services, pack)
      .then((e) => {
        if (mounted) setStatus(e.status);
      })
      .catch(() => {
        if (mounted) setNotice('storage');
      });
    return () => {
      mounted = false;
      alive.current = false;
      unsubscribe();
      const requestId = active.current;
      active.current = undefined;
      onBusy(false);
      if (requestId)
        void services
          .gameCenterRequest({ op: 'game-pack-cancel', requestId, keep: true })
          .catch(() => {});
    };
  }, [services, pack, onBusy]);

  function begin(next: Activity) {
    setActivity(next);
    setNotice(undefined);
    onBusy(true);
    onStart();
  }
  function finish() {
    if (!alive.current) return;
    onBusy(false);
    setActivity(undefined);
    setProgress(undefined);
  }
  async function manage(next: 'discard' | 'choose' | 'verify') {
    begin(next);
    try {
      const reply = await managePack(services, pack, next);
      if (alive.current) {
        setStatus(reply.status);
        if (next === 'verify') setNotice(reply.valid ? 'verified' : 'damaged');
      }
    } catch {
      if (alive.current) setNotice('storage');
    } finally {
      finish();
    }
  }
  function stop(keep: boolean) {
    const requestId = active.current;
    if (!requestId) return;
    setActivity('stopping');
    void services.gameCenterRequest({ op: 'game-pack-cancel', requestId, keep }).catch(() => {
      if (active.current === requestId) {
        setActivity('download');
        setNotice('failed');
      }
    });
  }
  async function download() {
    if (active.current || activity) return;
    const requestId = crypto.randomUUID();
    active.current = requestId;
    begin('download');
    setProgress({ received: status?.partial ?? 0, checking: false });
    try {
      const reply = await services.gameCenterRequest({ op: 'game-pack-download', pack, requestId });
      if (active.current !== requestId) return;
      if (reply.op !== 'game-pack-download') throw Error('Invalid download response');
      const updated = await managePack(services, pack);
      if (active.current !== requestId) return;
      setStatus(updated.status);
      if (reply.result === 'installed') {
        setActivity('opening');
        const data = await readClassicPack(services, pack, target);
        await install(new File([data], target.file));
      } else if (reply.result === 'failed' || reply.result === 'space') setNotice(reply.result);
    } catch {
      if (active.current === requestId) setNotice('failed');
    } finally {
      if (active.current === requestId) {
        active.current = undefined;
        finish();
      }
    }
  }
  const size = progress?.received ?? status?.partial ?? 0;
  const resumable = !!status?.partial;
  const installed = !!status?.installed.length;
  const pending = activity === 'opening' || activity === 'verify' || progress?.checking;
  const message = pending
    ? t('checking')
    : activity === 'stopping'
      ? t('stopping')
      : progress && !size
        ? t('connecting')
        : progress || resumable
          ? mib(size) + ' / ' + mib(target.bytes) + ' MiB'
          : version + ' · ' + mib(target.bytes) + ' MiB';
  return (
    <>
      <section className="gc-pack-download" aria-label={t('source')}>
        <div className="gc-pack-main">
          <div title={t('settings')}>
            <strong>
              {t('source')}
              {source && ' · ' + (source === 'github' ? 'GitHub' : 'GitCode')}
            </strong>
            <small>
              {!progress && resumable && t('paused') + ' · '}
              {message}
            </small>
          </div>
          {progress ? (
            <>
              <button
                type="button"
                data-action="pause-download"
                disabled={!!pending || activity === 'stopping'}
                onClick={() => stop(true)}
              >
                <Pause size={15} />
                {t('pause')}
              </button>
              <button
                type="button"
                className="gc-pack-quiet"
                data-action="cancel-download"
                disabled={!!pending || activity === 'stopping'}
                aria-label={t('cancel')}
                title={t('cancel')}
                onClick={() => stop(false)}
              >
                <X size={18} />
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!!activity}
              data-action="download-pack"
              onClick={() => void download()}
            >
              {resumable ? (
                <Play size={16} />
              ) : notice === 'failed' ? (
                <RefreshCw size={16} />
              ) : (
                <Download size={16} />
              )}
              {resumable ? t('resume') : notice === 'failed' ? t('retry') : t(action)}
            </button>
          )}
        </div>
        {(progress || resumable) && (
          <progress aria-label={t(action)} value={size} max={target.bytes} />
        )}
        {status && (
          <div className="gc-pack-tools">
            <small title={status.directory} dir="auto">
              {status.directory}
            </small>
            {!progress &&
              (resumable ? (
                <button
                  type="button"
                  className="gc-pack-quiet"
                  data-action="discard-download"
                  disabled={!!activity}
                  onClick={() => void manage('discard')}
                >
                  <X size={14} />
                  {t('discard')}
                </button>
              ) : installed ? (
                <button
                  type="button"
                  className="gc-pack-quiet"
                  data-action="verify-pack"
                  disabled={!!activity}
                  onClick={() => void manage('verify')}
                >
                  <ShieldCheck size={15} />
                  {t('verify')}
                </button>
              ) : (
                <button
                  type="button"
                  className="gc-pack-quiet"
                  data-action="choose-pack-folder"
                  disabled={!!activity}
                  onClick={() => void manage('choose')}
                >
                  <FolderOpen size={15} />
                  {t('choose')}
                </button>
              ))}
          </div>
        )}
      </section>
      {notice && <p role={notice === 'verified' ? 'status' : 'alert'}>{t(notice)}</p>}
    </>
  );
}
