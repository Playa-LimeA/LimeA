// Adapted from Cyrene-Agent's SidebarToggle. Copyright (c) 2026 Playa.
// MIT License; see LICENSES/Cyrene-LICENSE.txt.
import { useTranslation } from 'react-i18next';

interface SidebarToggleProps {
  collapsed: boolean;
  onToggle: () => void;
  side?: 'left' | 'right';
  controls?: string;
}

export function SidebarToggle({
  collapsed,
  onToggle,
  side = 'left',
  controls,
}: SidebarToggleProps) {
  const { t } = useTranslation('shell');
  const label =
    side === 'left'
      ? t(collapsed ? 'chat.expandSidebar' : 'chat.collapseSidebar')
      : t(collapsed ? 'chat.expandDetails' : 'chat.collapseDetails');

  return (
    <button
      aria-controls={controls ?? (side === 'left' ? 'sidebar' : 'details')}
      aria-expanded={!collapsed}
      aria-label={label}
      className="cy-sidebar-toggle"
      data-collapsed={collapsed}
      data-side={side}
      onClick={onToggle}
      title={label}
      type="button"
    >
      <svg aria-hidden="true" focusable="false" viewBox="0 0 48 48" fill="none">
        <rect
          x="6"
          y="6"
          width="36"
          height="36"
          rx="3"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinejoin="round"
        />
        <path
          className="cy-sidebar-line"
          d="M24 6V42"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M11 6H36"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M11 42H36"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          className="cy-sidebar-chevron"
          d="M32 20L28 24L32 28"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}
