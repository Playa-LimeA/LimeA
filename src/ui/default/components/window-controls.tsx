import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../shared/contracts/app';
import { Button } from './ui/button';

/** 无边框窗口右上角的最小化、最大化与关闭按钮，按发送方窗口执行。 */
export function WindowControls({ services }: { services: DesktopApi }) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = services.onWindowStateChanged((state) => setIsMaximized(state.isMaximized));
    void services
      .getWindowState()
      .then((state) => {
        if (mounted) setIsMaximized(state.isMaximized);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [services]);

  const toggleMaximize = (): void => {
    void services
      .toggleMaximizeWindow()
      .then((state) => setIsMaximized(state.isMaximized))
      .catch(() => undefined);
  };

  return (
    <WindowControlButtons
      isMaximized={isMaximized}
      onMinimize={() => void services.minimizeWindow().catch(() => undefined)}
      onToggleMaximize={toggleMaximize}
      onClose={() => void services.closeWindow().catch(() => undefined)}
    />
  );
}

export function WindowControlButtons({
  isMaximized,
  onMinimize,
  onToggleMaximize,
  onClose,
}: {
  isMaximized: boolean;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <div aria-label={t('windowControls.label')} className="app-titlebar-controls" role="group">
      <Button
        aria-label={t('windowControls.minimize')}
        className="app-window-control"
        onClick={onMinimize}
        title={t('windowControls.minimize')}
        variant="ghost"
      >
        <Minus aria-hidden="true" className="size-icon-md" strokeWidth={1.6} />
      </Button>
      <Button
        aria-label={t(isMaximized ? 'windowControls.restore' : 'windowControls.maximize')}
        aria-pressed={isMaximized}
        className="app-window-control"
        onClick={onToggleMaximize}
        title={t(isMaximized ? 'windowControls.restore' : 'windowControls.maximize')}
        variant="ghost"
      >
        {isMaximized ? (
          <Copy aria-hidden="true" className="size-icon-sm" strokeWidth={1.6} />
        ) : (
          <Square aria-hidden="true" className="size-icon-sm" strokeWidth={1.6} />
        )}
      </Button>
      <Button
        aria-label={t('windowControls.close')}
        className="app-window-control app-window-control-close"
        onClick={onClose}
        title={t('windowControls.close')}
        variant="ghost"
      >
        <X aria-hidden="true" className="size-icon-md" strokeWidth={1.6} />
      </Button>
    </div>
  );
}
