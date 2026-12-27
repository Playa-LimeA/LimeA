import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FolderOpen, PackageCheck } from 'lucide-react';
import { releases, type Motion } from '@/shared/games/ai-wars/motion';
import { importPack, managePack } from '../../pack-library';
import type { GamePageProps } from '../../game-registry';

// Both entry points belong to the same game session. Changing pages keeps imports alive.
export function useMotionPack(services: GamePageProps['services']) {
  const [release, setRelease] = useState<Motion>();
  const [status, setStatus] = useState<'ready' | 'busy' | 'error'>('ready');
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    let live = true;
    void managePack(services, 'ai-wars')
      .then(({ status }) => {
        if (live)
          setRelease((current) =>
            releases.find(
              (v) => v === current || status.installed.some((item) => item.sha256 === v.sha256),
            ),
          );
      })
      .catch(() => {
        /* Unavailable optional media must not block local play. */
      });
    return () => {
      live = false;
      active.current?.abort();
    };
  }, [services]);

  async function install(file: File) {
    if (active.current) return;
    const job = new AbortController();
    active.current = job;
    setStatus('busy');
    try {
      const pack = releases.find((v) => v.bytes === file.size);
      if (!pack) throw Error('Invalid pack size');
      await importPack(services, 'ai-wars', pack.sha256, file, job.signal);
      if (!job.signal.aborted) {
        setRelease((current) => releases.find((v) => v === current || v === pack));
        setStatus('ready');
      }
    } catch {
      if (!job.signal.aborted) setStatus('error');
    } finally {
      active.current = null;
    }
  }
  return { release, status, install };
}

export type MotionPack = ReturnType<typeof useMotionPack>;

export function PackButton({ pack }: { pack: MotionPack }) {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.aiWars' });
  const picker = useRef<HTMLInputElement>(null);
  const { release, status, install } = pack;
  const busy = status === 'busy';
  const action = busy ? t('packBusy') : release ? t('packUpdate') : t('packImport');
  return (
    <div className="aw-pack-button" data-version={release?.label ?? 'none'}>
      <input
        ref={picker}
        hidden
        type="file"
        accept=".limeaaw"
        aria-label={t('packChoose')}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) void install(file);
        }}
      />
      <button
        type="button"
        disabled={busy}
        aria-busy={busy}
        title={t('packHint', { file: releases[0].file })}
        onClick={() => picker.current?.click()}
      >
        <span>
          {release ? <PackageCheck /> : <FolderOpen />}
          {release?.label}
        </span>
        {action}
      </button>
      {status === 'error' && <small role="alert">{t('packError')}</small>}
    </div>
  );
}
