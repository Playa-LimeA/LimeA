import { useLayoutEffect, useRef, useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { optionalPacks, type OptionalPack } from '../../../../shared/games/optional-packs';
import type { CharacterMarketSource } from '../../../../shared/contracts/character-market';
import type { GamePageProps } from './game-registry';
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

export function PackDownload({ pack, services, action, onStart, onBusy, install }: Props) {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.downloadPack' });
  const [preference, setPreference] = useState<CharacterMarketSource>();
  const [transferSource, setTransferSource] = useState<CharacterMarketSource>();
  const [offset, setOffset] = useState<number>();
  const [failed, setFailed] = useState(false);
  const active = useRef<string | undefined>(undefined);
  const target = optionalPacks[pack];
  const version = 'label' in target ? target.label : 'V' + target.version;
  const running = offset !== undefined;
  const source = running ? transferSource : preference;

  useLayoutEffect(() => {
    let acceptInitial = true;
    const unsubscribe = services.onGameCenterEvent((event) => {
      if (event.type !== 'game-pack-source') return;
      acceptInitial = false;
      setPreference(event.source);
    });
    void services
      .gameCenterRequest({ op: 'game-pack-source' })
      .then((reply) => {
        if (acceptInitial && reply.op === 'game-pack-source') setPreference(reply.source);
      })
      .catch(() => {});
    return () => {
      acceptInitial = false;
      unsubscribe();
      const requestId = active.current;
      if (requestId) {
        active.current = undefined;
        onBusy(false);
        void services.gameCenterRequest({ op: 'game-pack-cancel', requestId }).catch(() => {});
      }
    };
  }, [onBusy, services]);

  function cancel() {
    const requestId = active.current;
    if (!requestId) return;
    active.current = undefined;
    setOffset(undefined);
    onBusy(false);
    void services.gameCenterRequest({ op: 'game-pack-cancel', requestId }).catch(() => {});
  }

  async function download() {
    if (active.current) return;
    const requestId = crypto.randomUUID();
    active.current = requestId;
    onStart();
    onBusy(true);
    setTransferSource(preference);
    setOffset(0);
    setFailed(false);
    const parts: ArrayBuffer[] = [];
    let size = 0;
    let file: File;
    try {
      while (true) {
        const reply = await services.gameCenterRequest({
          op: 'game-pack-read',
          pack,
          requestId,
          offset: size,
        });
        if (active.current !== requestId) return;
        if (reply.op !== 'game-pack-read' || !reply.bytes.byteLength)
          throw Error('Missing pack data');
        size += reply.bytes.byteLength;
        if (size > target.bytes || reply.done !== (size === target.bytes))
          throw Error('Unexpected pack length');
        parts.push(reply.bytes);
        setTransferSource(reply.source);
        setOffset(size);
        if (reply.done) break;
      }
      file = new File(parts, target.file);
    } catch {
      if (active.current === requestId) {
        cancel();
        setFailed(true);
      }
      return;
    }
    active.current = undefined;
    onBusy(false);
    setOffset(undefined);
    await install(file);
  }
  return (
    <>
      <section className="gc-pack-download" aria-label={t('source')}>
        <div title={t('settings')}>
          <strong>
            {t('source')}
            {source && ' · ' + (source === 'github' ? 'GitHub' : 'GitCode')}
          </strong>
          <small>
            {running
              ? offset === 0
                ? t('connecting')
                : mib(offset) + ' / ' + mib(target.bytes) + ' MiB'
              : action === 'update'
                ? version + ' · ' + mib(target.bytes) + ' MiB'
                : t('settings')}
          </small>
          {running && <progress aria-label={t(action)} value={offset} max={target.bytes} />}
        </div>
        {running ? (
          <button type="button" data-action="cancel-download" onClick={cancel}>
            <X size={16} />
            {t('cancel')}
          </button>
        ) : (
          <button type="button" data-action="download-pack" onClick={() => void download()}>
            {failed ? <RefreshCw size={17} /> : <Download size={17} />}
            {failed ? t('retry') : t(action)}
          </button>
        )}
      </section>
      {failed && <p role="alert">{t('failed')}</p>}
    </>
  );
}
