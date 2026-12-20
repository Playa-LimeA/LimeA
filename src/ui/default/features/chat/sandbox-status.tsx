import { useEffect, useId, useState } from 'react';
import { ChevronDown, LoaderCircle, RotateCw, ShieldAlert } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { StartupState } from '../../../../shared/contracts/app';
import type { SandboxState } from '../../../../shared/contracts/workspaces';
import { Button } from '../../components/ui/button';

export function SandboxStatus({
  services,
  active = true,
}: {
  services: DesktopApi;
  active?: boolean;
}) {
  const { t } = useTranslation('shell');
  const [state, setState] = useState<SandboxState | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    let disposed = false;
    let startup: StartupState | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (disposed || startup?.phase !== 'shell-ready') return;
      try {
        const next = await services.getSandboxState();
        if (disposed || startup?.phase !== 'shell-ready') return;
        setState(next);
        if (next.status === 'checking' || next.status === 'installing')
          timer = setTimeout(() => void poll(), 1000);
      } catch {
        if (!disposed && startup?.phase === 'shell-ready')
          timer = setTimeout(() => void poll(), 2000);
      }
    };
    const acceptStartup = (next: StartupState) => {
      if (disposed || (startup && next.revision < startup.revision)) return;
      const wasReady = startup?.phase === 'shell-ready';
      startup = next;
      if (next.phase === 'shell-ready') {
        if (!wasReady) void poll();
      } else {
        clearTimeout(timer);
        setState(null);
        setOpen(false);
      }
    };
    const unsubscribe = services.onStartupStateChanged(acceptStartup);
    void services
      .getStartupState()
      .then(acceptStartup)
      .catch(() => {});
    return () => {
      disposed = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [services, retrying]);
  if (!state || state.status === 'ready') return null;
  const deployerIntegrityFailed =
    state.status === 'unavailable' && state.errorCode === 'sandbox-deployer-untrusted';
  const executorBusy =
    state.status === 'unavailable' && state.errorCode === 'sandbox-executor-busy';
  return (
    <div className="sandbox-status" data-status={state.status}>
      <Popover.Root open={active && open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <Button
            className="sandbox-status-trigger"
            variant="ghost"
            size="sm"
            aria-label={t('chat.sandboxSetup')}
          >
            {state.status === 'unavailable' ? (
              <ShieldAlert aria-hidden="true" className="sandbox-status-icon size-icon-sm" />
            ) : (
              <LoaderCircle aria-hidden="true" className="animate-spin size-icon-sm" />
            )}
            <span role="status">{t(`chat.sandboxShort_${state.status}`)}</span>
            <ChevronDown aria-hidden="true" className="size-icon-xs" />
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="sandbox-status-popover"
            side="bottom"
            align="center"
            sideOffset={10}
            collisionPadding={12}
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
          >
            <h2 id={titleId}>{t('chat.sandboxSetup')}</h2>
            <p id={descriptionId} role="status">
              {deployerIntegrityFailed
                ? t('chat.sandboxDeployerIntegrityFailed')
                : executorBusy
                  ? t('chat.sandboxExecutorBusy')
                  : t(`chat.sandbox_${state.status}`)}
            </p>
            {state.status === 'unavailable' && !deployerIntegrityFailed && (
              <Button
                variant="secondary"
                size="sm"
                disabled={retrying}
                onClick={() => {
                  setRetrying(true);
                  void services
                    .retrySandboxSetup()
                    .then(setState)
                    .catch(() =>
                      setState({
                        ...state,
                        status: 'unavailable',
                        errorCode: 'sandbox-setup-failed',
                      }),
                    )
                    .finally(() => setRetrying(false));
                }}
              >
                <RotateCw aria-hidden="true" className="size-icon-sm" />
                {t('chat.sandboxRetry')}
              </Button>
            )}
            <Popover.Arrow className="sandbox-status-arrow" />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
