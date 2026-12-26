import type { DesktopApi } from '../../../../shared/contracts/app';
import { WindowControls } from '../../components/window-controls';
import { appIconUrl } from '../../theme/app-icon';
import { useAppearanceSettings } from '../../theme/appearance-settings-context';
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
  const icon = useAppearanceSettings().settings?.appIcon;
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
        {icon && icon !== 'default' && (
          <img
            alt=""
            className="size-7"
            data-app-icon={icon}
            draggable={false}
            src={appIconUrl(icon)}
          />
        )}
        <span className="limea-wordmark">LimeA</span>
      </div>
      <div className="app-titlebar-mode">
        {showModes && <ModeSwitch onChange={onModeChange} value={mode} />}
      </div>
      <WindowControls services={services} />
    </header>
  );
}
