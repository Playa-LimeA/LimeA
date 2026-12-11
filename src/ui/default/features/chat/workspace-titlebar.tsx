import type { DesktopApi } from '../../../../shared/contracts/app';
import limeaLightLogo from '../../assets/limea-logo-light.png?url';
import limeaLogo from '../../assets/limea-logo.png?url';
import { WindowControls } from '../../components/window-controls';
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
  const colorScheme = useColorScheme();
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
      <WindowControls services={services} />
    </header>
  );
}
