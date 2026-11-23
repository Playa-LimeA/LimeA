import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import limeaLightLogo from '../../assets/limea-logo-light.png?url';
import limeaLogo from '../../assets/limea-logo.png?url';
import { Button } from '../../components/ui/button';
import { useColorScheme } from '../../theme/use-theme';
import { ModeSwitch, type ConversationMode } from './mode-switch';
import { SidebarToggle } from './sidebar-toggle';

interface WorkspaceTitlebarProps {
  services: DesktopApi;
  mode: ConversationMode;
  onModeChange: (mode: ConversationMode) => void;
  showModes: boolean;
  sidebarCollapsed: boolean;
  sidebarId?: string;
  showSidebarToggle?: boolean;
  onToggleSidebar: () => void;
}

export function WorkspaceTitlebar({
  services,
  mode,
  onModeChange,
  showModes,
  sidebarCollapsed,
  sidebarId = 'sidebar',
  showSidebarToggle = true,
  onToggleSidebar,
}: WorkspaceTitlebarProps) {
  const { t } = useTranslation('shell');
  const colorScheme = useColorScheme();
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
    <header className="app-titlebar">
      <div className="app-titlebar-brand">
        {showSidebarToggle && (
          <SidebarToggle
            collapsed={sidebarCollapsed}
            controls={sidebarId}
            onToggle={onToggleSidebar}
          />
        )}
        <img
          alt="LimeA"
          className="app-titlebar-logo"
          src={colorScheme === 'light' ? limeaLightLogo : limeaLogo}
        />
      </div>
      <div className="app-titlebar-mode">
        {showModes && <ModeSwitch onChange={onModeChange} value={mode} />}
      </div>
      <div aria-label={t('windowControls.label')} className="app-titlebar-controls" role="group">
        <Button
          aria-label={t('windowControls.minimize')}
          className="app-window-control"
          onClick={() => {
            void services.minimizeWindow().catch(() => undefined);
          }}
          title={t('windowControls.minimize')}
          variant="ghost"
        >
          <Minus aria-hidden="true" className="size-icon-md" strokeWidth={1.6} />
        </Button>
        <Button
          aria-label={t(isMaximized ? 'windowControls.restore' : 'windowControls.maximize')}
          aria-pressed={isMaximized}
          className="app-window-control"
          onClick={toggleMaximize}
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
          onClick={() => {
            void services.closeWindow().catch(() => undefined);
          }}
          title={t('windowControls.close')}
          variant="ghost"
        >
          <X aria-hidden="true" className="size-icon-md" strokeWidth={1.6} />
        </Button>
      </div>
    </header>
  );
}
