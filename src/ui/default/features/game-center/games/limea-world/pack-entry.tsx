import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowLeft, FolderOpen, PackageOpen, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { worldPack } from '../../../../../../shared/games/limea-world/pack-lock';
import { supportedPacks } from '../../../../../../shared/games/limea-world/pack-versions';
import type { GamePageProps } from '../../game-registry';
import { PackDownload } from '../../pack-download';
import { activatePack, preparePack, releasePack } from './pack';
import { installedPack, removePack } from './pack-storage';
import { managePack, readClassicPack, importPack } from '../../pack-library';
import './world.css';
import './pack-entry.css';

const loadWorld = () => import('./index');
let loadingWorld: ReturnType<typeof loadWorld> | undefined;
const World = lazy(() => (loadingWorld ??= loadWorld()));
const packId = 'limea-world';
type Screen = 'checking' | 'empty' | 'repair' | 'play' | 'manage';

export default function PackEntry(props: GamePageProps) {
  const t = useTranslation('shell', { keyPrefix: 'gameCenter.world' }).t;
  const [screen, show] = useState<Screen>('checking');
  const [confirming, confirm] = useState(false);
  const [working, busy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [version, installedVersion] = useState<number>();
  const [error, report] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    const abort = new AbortController();
    async function restore() {
      const { status } = await managePack(props.services, packId);
      for (const item of status.installed) {
        if (!active) return;
        const content = await readClassicPack(props.services, packId, item, abort.signal)
          .then(preparePack)
          .catch(() => undefined);
        if (content && active) {
          activatePack(content);
          installedVersion(content.identity.version);
          show('play');
          return;
        }
      }
      const library = await installedPack();
      if (!library) {
        if (active) show(status.installed.length ? 'repair' : 'empty');
        return;
      }
      for (const item of [library.active, library.previous]) {
        if (!item || !active || !supportedPacks.some((pack) => pack.sha256 === item.hash)) continue;
        const content = await preparePack(item.data).catch(() => undefined);
        if (content && content.identity.sha256 === item.hash && active) {
          activatePack(content);
          installedVersion(content.identity.version);
          show('play');
          return;
        }
      }
      if (active) show('repair');
    }
    void restore().catch(() => {
      if (active) show('repair');
    });
    return () => {
      abort.abort();
      active = false;
      mounted.current = false;
      // 点击主屏幕时游戏代码可能尚在加载。让模块先读取已验证的图片，再释放包。
      releasePack(loadingWorld);
    };
  }, [props.services]);

  async function install(file: Blob, managed = false) {
    busy(true);
    report('');
    try {
      const pack = await preparePack(file);
      if (!mounted.current) return;
      try {
        if (!managed) await importPack(props.services, packId, pack.identity.sha256, pack.data);
      } catch {
        report(t('packStorageError'));
        return;
      }
      if (mounted.current) {
        activatePack(pack);
        installedVersion(pack.identity.version);
        show('play');
      }
    } catch {
      report(t('packInvalid', { version: worldPack.version }));
    } finally {
      busy(false);
    }
  }
  async function uninstall() {
    busy(true);
    report('');
    try {
      await removePack();
      await managePack(props.services, packId, 'remove');
      if (mounted.current) {
        releasePack();
        confirm(false);
        show('empty');
      }
    } catch {
      report(t('packRemoveError'));
    } finally {
      busy(false);
    }
  }

  const loading = (
    <div className="lw lw-pack" role="status">
      {t('packChecking')}
    </div>
  );
  if (screen === 'checking') return loading;
  if (screen === 'play')
    return (
      <Suspense fallback={loading}>
        <World
          {...props}
          managePack={() => {
            report('');
            show('manage');
          }}
        />
      </Suspense>
    );
  const installed = screen === 'manage';
  const update = installed && version !== worldPack.version;

  const back = () => {
    report('');
    if (confirming) confirm(false);
    else if (installed) show('play');
    else props.onExit();
  };
  return (
    <section className="lw lw-pack" data-pack={confirming ? 'confirm' : screen}>
      <div className="lw-glass lw-pack-sheet">
        <header>
          <span>
            <PackageOpen size={34} strokeWidth={1.7} />
          </span>
          <div>
            <small>
              LimeA World · {update && <>V{version} → </>}V{worldPack.version}
            </small>
            <h2>{t(confirming ? 'packRemoveQuestion' : installed ? 'packManage' : 'packTitle')}</h2>
          </div>
        </header>
        <p>
          {t(
            confirming
              ? 'packKeep'
              : update
                ? 'packUpgrade'
                : installed
                  ? 'packInstalled'
                  : screen === 'repair'
                    ? 'packRepair'
                    : 'packIntro',
          )}
        </p>
        <div className="lw-pack-facts">
          <span>{t('packSites', { n: worldPack.sites })}</span>
          <span>{t('packPosts', { n: worldPack.posts })}</span>
          <span>{(worldPack.bytes / 1048576).toFixed(2)} MiB</span>
        </div>
        {!confirming && (
          <small>
            {t('packFile', { file: 'LimeA-World-' + worldPack.version + '.limeaworld' })}
          </small>
        )}
        {error && <p role="alert">{error}</p>}
        {!working && !confirming && (
          <PackDownload
            pack="limea-world"
            services={props.services}
            action={update ? 'update' : installed || screen === 'repair' ? 'repair' : 'install'}
            onBusy={setDownloading}
            onStart={() => report('')}
            onInstalled={async () =>
              install(await readClassicPack(props.services, packId, worldPack), true)
            }
          />
        )}
        <footer>
          <button disabled={working} onClick={back}>
            <ArrowLeft size={16} />
            {t('goBack')}
          </button>
          {!confirming && (installed || screen === 'repair') && (
            <button
              disabled={working || downloading}
              data-action="remove-pack"
              onClick={() => {
                report('');
                confirm(true);
              }}
            >
              <Trash2 size={16} />
              {t('packRemove')}
            </button>
          )}
          {confirming ? (
            <button
              disabled={working}
              className="lw-pack-remove"
              data-action="confirm-remove"
              onClick={() => void uninstall()}
            >
              {t('packConfirm')}
            </button>
          ) : (
            <button
              disabled={working || downloading}
              className="lw-pack-import"
              onClick={() => picker.current?.click()}
            >
              <FolderOpen size={17} />
              {working ? t('packChecking') : installed ? t('packReplace') : t('packImport')}
            </button>
          )}
        </footer>
        <input
          hidden
          ref={picker}
          aria-label={t('packImport')}
          type="file"
          accept=".limeaworld"
          disabled={working || confirming || downloading}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) void install(file);
          }}
        />
      </div>
    </section>
  );
}
