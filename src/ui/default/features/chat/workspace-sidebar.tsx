import { createPortal } from 'react-dom';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ContextMenu as ContextMenuPrimitive,
  DropdownMenu as DropdownMenuPrimitive,
} from 'radix-ui';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { DragCancelEvent, DragEndEvent, DragStartEvent, Modifier } from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  ClockPlus,
  Folder,
  FolderOpen,
  Globe,
  Languages,
  LoaderCircle,
  List,
  LogOut,
  MessageCircle,
  MessageCirclePlus,
  Megaphone,
  MoreHorizontal,
  Package,
  Palette,
  Pin,
  PinOff,
  Pencil,
  Plus,
  Search,
  Settings,
  SquareUserRound,
  TreePalm,
  UserRound,
  X,
} from 'lucide-react';
import packageJson from '../../../../../package.json';
import type { ChatSession } from '../../../../shared/contracts/chat';
import type { CharacterAvatar as CharacterAvatarData } from '../../../../shared/contracts/characters';
import {
  BLANK_CHARACTER_ID,
  characterAvatarKey,
  type CharacterSummary,
} from '../../../../shared/contracts/character-library';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import type { Workspace } from '../../../../shared/contracts/workspaces';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { useColorScheme } from '../../theme/use-theme';
import { useAppearanceSettings } from '../../theme/appearance-settings-context';
import {
  ALL_SESSION_CHARACTERS,
  SessionCharacterFilter,
  sessionCharacterId,
} from './session-character-filter';

type SessionPatch = { pinned?: boolean; title?: string; archived?: boolean; unread?: boolean };
type SessionAction = 'pin' | 'rename' | 'archive' | 'unread';
type SidebarView = 'all' | 'projects' | 'sessions';
type TimeGroup = 'today' | 'yesterday' | 'last7Days' | 'last30Days' | 'older';

interface MenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  separator?: boolean;
  onSelect?: () => void;
}

const COLLAPSED_PROJECTS_KEY = 'limea:sidebar-collapsed-projects:v1';
const PROJECT_SECTION_COLLAPSED_KEY = 'limea:sidebar-project-section-collapsed:v1';
const SESSION_SECTION_COLLAPSED_KEY = 'limea:sidebar-session-section-collapsed:v1';

function readCollapsedProjects(): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(COLLAPSED_PROJECTS_KEY) ?? '[]');
    return Array.isArray(stored)
      ? new Set(stored.filter((value): value is string => typeof value === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

function readProjectSectionCollapsed(): boolean {
  try {
    return localStorage.getItem(PROJECT_SECTION_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

function readSessionSectionCollapsed(): boolean {
  try {
    return localStorage.getItem(SESSION_SECTION_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

const restrictProjectDragToVerticalAxis: Modifier = ({ transform }) => ({
  ...transform,
  x: 0,
});

interface SortableProjectEntryProps {
  workspace: Workspace;
  name: string;
  lastSessionAt: number | null;
  lastSessionLabel: string | null;
  hasRunningSession: boolean;
  archiveMode: boolean;
  expanded: boolean;
  toggleLabel: string;
  onToggleExpanded: () => void;
  onSelect: () => void;
  menu: ReactNode;
  children: ReactNode;
}

function SortableProjectEntry({
  workspace,
  name,
  lastSessionAt,
  lastSessionLabel,
  hasRunningSession,
  archiveMode,
  expanded,
  toggleLabel,
  onToggleExpanded,
  onSelect,
  menu,
  children,
}: SortableProjectEntryProps) {
  const { t } = useTranslation('shell');
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: workspace.workspaceId,
    disabled: archiveMode,
  });
  const style: CSSProperties = {
    transform: transform ? CSS.Transform.toString({ ...transform, x: 0 }) : undefined,
    transition,
  };

  return (
    <div
      className="sidebar-project-entry"
      data-dragging={isDragging}
      ref={setNodeRef}
      style={style}
    >
      <div className="sidebar-project-row">
        <button
          aria-expanded={expanded}
          aria-label={`${toggleLabel}: ${name}`}
          className="sidebar-project-folder-toggle"
          onClick={onToggleExpanded}
          title={name}
          type="button"
        >
          {expanded ? (
            <FolderOpen aria-hidden="true" className="size-icon-sm" />
          ) : (
            <Folder aria-hidden="true" className="size-icon-sm" />
          )}
        </button>
        <button
          aria-expanded={expanded}
          className="sidebar-project-open"
          onClick={onSelect}
          title={workspace.root}
          type="button"
          {...attributes}
          {...listeners}
        >
          <span className="sidebar-project-name">{name}</span>
          {hasRunningSession ? (
            <RunningIndicator label={t('chat.sessionRunning')} />
          ) : lastSessionAt !== null && lastSessionLabel !== null ? (
            <time
              className="sidebar-project-last-activity"
              dateTime={new Date(lastSessionAt).toISOString()}
              title={new Date(lastSessionAt).toLocaleString()}
            >
              {lastSessionLabel}
            </time>
          ) : null}
        </button>
        {menu}
      </div>
      {expanded ? children : null}
    </div>
  );
}

function RunningIndicator({ label }: { label: string }) {
  return (
    <span aria-label={label} className="sidebar-session-running" role="img" title={label}>
      <LoaderCircle aria-hidden="true" className="animate-spin size-icon-xs" />
    </span>
  );
}

function ProjectDragPreview({
  name,
  expanded,
  width,
}: {
  name: string;
  expanded: boolean;
  width: number | null;
}) {
  return (
    <div className="sidebar-project-drag-preview" style={width ? { width } : undefined}>
      {expanded ? (
        <FolderOpen aria-hidden="true" className="size-icon-sm" />
      ) : (
        <Folder aria-hidden="true" className="size-icon-sm" />
      )}
      <span className="sidebar-project-name">{name}</span>
    </div>
  );
}

interface WorkspaceSidebarProps {
  active?: boolean;
  showProjects?: boolean;
  showAutomations?: boolean;
  showCharacterFilter?: boolean;
  characters?: CharacterSummary[];
  workspaces: Workspace[];
  archivedWorkspaces: Workspace[];
  onSelectWorkspace: (id: string) => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace: (id: string) => void;
  onSetWorkspaceArchived: (id: string, archived: boolean) => void;
  onSetWorkspaceOrder: (ids: string[]) => void;
  sessions: ChatSession[];
  archivedSessions: ChatSession[];
  sessionCharacterAvatars: ReadonlyMap<string, CharacterAvatarData | null>;
  activeSessionId: string | null;
  runningBySession: Readonly<Record<string, string>>;
  isLoading: boolean;
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onUpdateSession: (input: SessionPatch & { sessionId: string }) => Promise<ChatSession>;
  onOpenSettings: () => void;
  onOpenAutomations: () => void;
  onOpenAssistant?: (() => void) | undefined;
  assistantActive: boolean;
  onOpenMoments: () => void;
  momentsActive: boolean;
  onOpenProfile: () => void;
  onQuit: () => void;
  nickname: string;
  avatarUrl: string | null;
}

function SidebarDropdown({
  menuKey,
  label,
  openMenuKey,
  setOpenMenuKey,
  items,
}: {
  menuKey: string;
  label: string;
  openMenuKey: string | null;
  setOpenMenuKey: (key: string | null) => void;
  items: MenuItem[];
}) {
  const open = openMenuKey === menuKey;
  return (
    <DropdownMenuPrimitive.Root
      open={open}
      onOpenChange={(nextOpen) => setOpenMenuKey(nextOpen ? menuKey : null)}
    >
      <DropdownMenuPrimitive.Trigger asChild>
        <button
          aria-expanded={open}
          aria-label={label}
          className="sidebar-menu-trigger"
          title={label}
          type="button"
        >
          <MoreHorizontal aria-hidden="true" className="size-icon-sm" />
        </button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align="start"
          className="sidebar-menu-content"
          collisionPadding={8}
          side="right"
          sideOffset={5}
        >
          <DropdownMenuPrimitive.Arrow className="sidebar-menu-arrow" />
          {items.map((item) =>
            item.separator ? (
              <DropdownMenuPrimitive.Separator className="sidebar-menu-separator" key={item.key} />
            ) : (
              <DropdownMenuPrimitive.Item
                className="sidebar-menu-item"
                key={item.key}
                {...(item.disabled === undefined ? {} : { disabled: item.disabled })}
                {...(item.onSelect ? { onSelect: item.onSelect } : {})}
              >
                {item.icon}
                <span>{item.label}</span>
              </DropdownMenuPrimitive.Item>
            ),
          )}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}

const SessionRow = memo(function SessionRow({
  session,
  avatar,
  selected,
  isRunning,
  compact,
  formatSessionTime,
  onSelectSession,
  onAction,
}: {
  session: ChatSession;
  avatar: CharacterAvatarData | null;
  selected: boolean;
  isRunning: boolean;
  compact?: boolean;
  formatSessionTime: (updatedAt: number) => string;
  onSelectSession: (sessionId: string) => void;
  onAction: (session: ChatSession, action: SessionAction) => void;
}) {
  const { t } = useTranslation('shell');
  const archived = session.archivedAt != null;
  const avatarSrc =
    session.characterId === BLANK_CHARACTER_ID
      ? null
      : characterAvatarUrl({ mode: 'custom', avatar });
  const items: MenuItem[] = [
    {
      key: 'pin',
      label: session.pinnedAt == null ? t('chat.pinSession') : t('chat.unpinSession'),
      icon: session.pinnedAt == null ? <Pin aria-hidden="true" /> : <PinOff aria-hidden="true" />,
      onSelect: () => onAction(session, 'pin'),
    },
    {
      key: 'rename',
      label: t('chat.renameSession'),
      icon: <Pencil aria-hidden="true" />,
      onSelect: () => onAction(session, 'rename'),
    },
    {
      key: 'archive',
      label: archived ? t('chat.restoreSession') : t('chat.archiveSession'),
      icon: archived ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />,
      onSelect: () => onAction(session, 'archive'),
    },
    {
      key: 'unread',
      label: session.isUnread ? t('chat.markRead') : t('chat.markUnread'),
      icon: <MessageCircle aria-hidden="true" />,
      onSelect: () => onAction(session, 'unread'),
    },
  ];
  return (
    <ContextMenuPrimitive.Root>
      <div className="sidebar-session-item" data-selected={selected}>
        <ContextMenuPrimitive.Trigger asChild>
          <button
            aria-current={selected ? 'page' : undefined}
            className={`sidebar-session${compact ? ' sidebar-project-session' : ''}`}
            data-selected={selected}
            data-session-id={session.sessionId}
            onClick={() => onSelectSession(session.sessionId)}
            title={session.title}
            type="button"
          >
            {avatarSrc ? (
              <CharacterAvatar
                src={avatarSrc}
                className="sidebar-session-avatar"
                fallback={<MessageCircle className="size-icon-sm" />}
              />
            ) : (
              <MessageCircle aria-hidden="true" className="sidebar-session-icon size-icon-sm" />
            )}
            <span className="sidebar-session-copy">
              <span className="sidebar-session-title">
                {session.isUnread && (
                  <span aria-label={t('chat.unreadConversation')} className="sidebar-unread-dot" />
                )}
                <span className="sidebar-session-title-text">{session.title}</span>
                {isRunning ? (
                  <RunningIndicator label={t('chat.sessionRunning')} />
                ) : (
                  <time
                    className="sidebar-session-time"
                    dateTime={
                      Number.isFinite(session.updatedAt)
                        ? new Date(session.updatedAt).toISOString()
                        : undefined
                    }
                    title={
                      Number.isFinite(session.updatedAt)
                        ? new Date(session.updatedAt).toLocaleString()
                        : undefined
                    }
                  >
                    {formatSessionTime(session.updatedAt)}
                  </time>
                )}
              </span>
              {!compact && (
                <span className="sidebar-session-preview">{session.preview || ' '}</span>
              )}
            </span>
          </button>
        </ContextMenuPrimitive.Trigger>
        <ContextMenuPrimitive.Portal>
          <ContextMenuPrimitive.Content className="sidebar-menu-content" collisionPadding={8}>
            {items.map((item) =>
              item.separator ? (
                <ContextMenuPrimitive.Separator className="sidebar-menu-separator" key={item.key} />
              ) : (
                <ContextMenuPrimitive.Item
                  className="sidebar-menu-item"
                  key={item.key}
                  {...(item.disabled === undefined ? {} : { disabled: item.disabled })}
                  {...(item.onSelect ? { onSelect: item.onSelect } : {})}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </ContextMenuPrimitive.Item>
              ),
            )}
          </ContextMenuPrimitive.Content>
        </ContextMenuPrimitive.Portal>
      </div>
    </ContextMenuPrimitive.Root>
  );
});

function timeGroup(updatedAt: number, now: number): TimeGroup {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const day = 24 * 60 * 60 * 1000;
  const last7Days = today.getTime() - 6 * day;
  const last30Days = today.getTime() - 29 * day;
  if (updatedAt >= today.getTime()) return 'today';
  if (updatedAt >= today.getTime() - day) return 'yesterday';
  if (updatedAt >= last7Days) return 'last7Days';
  if (updatedAt >= last30Days) return 'last30Days';
  return 'older';
}

export function WorkspaceSidebar({
  active = true,
  showProjects = true,
  showAutomations = true,
  showCharacterFilter = false,
  characters = [],
  sessions,
  archivedSessions,
  sessionCharacterAvatars,
  activeSessionId,
  runningBySession,
  isLoading,
  onNewSession,
  onSelectSession,
  onUpdateSession,
  onOpenSettings,
  onOpenAutomations,
  onOpenAssistant,
  assistantActive,
  onOpenMoments,
  momentsActive,
  onOpenProfile,
  onQuit,
  nickname,
  avatarUrl,
  workspaces,
  archivedWorkspaces,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
  onSetWorkspaceArchived,
  onSetWorkspaceOrder,
}: WorkspaceSidebarProps) {
  const { t, i18n } = useTranslation('shell');
  const colorScheme = useColorScheme();
  const appearance = useAppearanceSettings();
  const profileMenuLanguage = i18n.resolvedLanguage?.startsWith('en')
    ? t('settings.profileMenu.english')
    : t('settings.profileMenu.simplifiedChinese');
  const [query, setQuery] = useState('');
  const [characterFilter, setCharacterFilter] = useState(ALL_SESSION_CHARACTERS);
  const [archiveMode, setArchiveMode] = useState(false);
  const [sidebarView, setSidebarView] = useState<SidebarView>('all');
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [collapsedProjectIds, setCollapsedProjectIds] = useState(readCollapsedProjects);
  const [projectSectionCollapsed, setProjectSectionCollapsed] = useState(
    readProjectSectionCollapsed,
  );
  const [sessionSectionCollapsed, setSessionSectionCollapsed] = useState(
    readSessionSectionCollapsed,
  );
  const [now, setNow] = useState(Date.now);
  const [draggingProjectId, setDraggingProjectId] = useState<string | null>(null);
  const [draggingProjectWidth, setDraggingProjectWidth] = useState<number | null>(null);
  const [editingSession, setEditingSession] = useState<ChatSession | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renamePending, setRenamePending] = useState(false);
  const [actionError, setActionError] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const visibleSessions = archiveMode ? archivedSessions : sessions;
  const allSessions = useMemo(
    () => [...sessions, ...archivedSessions],
    [sessions, archivedSessions],
  );
  const effectiveCharacterFilter =
    showCharacterFilter &&
    allSessions.some((session) => sessionCharacterId(session) === characterFilter)
      ? characterFilter
      : ALL_SESSION_CHARACTERS;
  const sessionAvatar = (session: ChatSession) =>
    session.characterId && session.characterRevision
      ? (sessionCharacterAvatars.get(
          characterAvatarKey({
            characterId: session.characterId,
            revision: session.characterRevision,
          }),
        ) ?? null)
      : null;
  const formatSessionTime = useCallback(
    (updatedAt: number): string => {
      const elapsed = now - updatedAt;
      const minute = 60_000;
      const hour = 60 * minute;
      const day = 24 * hour;
      if (!Number.isFinite(elapsed) || elapsed > 7 * day) return t('chat.longAgo');
      if (elapsed < minute) return t('chat.justNow');
      if (elapsed < hour) {
        const count = Math.floor(elapsed / minute);
        return t(count === 1 ? 'chat.minuteAgo' : 'chat.minutesAgo', { count });
      }
      if (elapsed < day) {
        const count = Math.floor(elapsed / hour);
        return t(count === 1 ? 'chat.hourAgo' : 'chat.hoursAgo', { count });
      }
      const count = Math.floor(elapsed / day);
      return t(count === 1 ? 'chat.dayAgo' : 'chat.daysAgo', { count });
    },
    [now, t],
  );
  const filteredSessions = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return visibleSessions.filter(
      (session) =>
        (effectiveCharacterFilter === ALL_SESSION_CHARACTERS ||
          sessionCharacterId(session) === effectiveCharacterFilter) &&
        (!normalized ||
          `${session.title}\n${session.preview}`.toLocaleLowerCase().includes(normalized)),
    );
  }, [query, visibleSessions, effectiveCharacterFilter]);
  const visibleWorkspaces = archiveMode ? archivedWorkspaces : workspaces;
  const runningWorkspaceIds = useMemo(() => {
    const workspaceIds = new Set<string>();
    for (const session of visibleSessions) {
      if (session.workspaceId && runningBySession[session.sessionId]) {
        workspaceIds.add(session.workspaceId);
      }
    }
    return workspaceIds;
  }, [runningBySession, visibleSessions]);
  const latestSessionByWorkspace = useMemo(() => {
    const latestByWorkspace = new Map<string, number>();
    for (const session of visibleSessions) {
      if (!session.workspaceId || !Number.isFinite(session.updatedAt)) continue;
      const latest = latestByWorkspace.get(session.workspaceId);
      if (latest === undefined || session.updatedAt > latest)
        latestByWorkspace.set(session.workspaceId, session.updatedAt);
    }
    return latestByWorkspace;
  }, [visibleSessions]);
  const dragSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const pinnedSessions = useMemo(
    () =>
      filteredSessions
        .filter((session) => session.pinnedAt != null)
        .sort(
          (first, second) =>
            (second.pinnedAt ?? 0) - (first.pinnedAt ?? 0) || second.updatedAt - first.updatedAt,
        ),
    [filteredSessions],
  );
  const groupedSessions = useMemo(() => {
    const groups = new Map<TimeGroup, ChatSession[]>();
    for (const session of filteredSessions) {
      if (session.pinnedAt != null) continue;
      const key = timeGroup(session.updatedAt, now);
      const group = groups.get(key) ?? [];
      group.push(session);
      groups.set(key, group);
    }
    return groups;
  }, [filteredSessions, now]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'k'
      )
        return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);

  useEffect(() => {
    const intervalId = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(intervalId);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...collapsedProjectIds]));
    } catch {
      // 项目展开状态仅是界面偏好；存储不可用时保留当前交互。
    }
  }, [collapsedProjectIds]);

  useEffect(() => {
    try {
      localStorage.setItem(PROJECT_SECTION_COLLAPSED_KEY, String(projectSectionCollapsed));
    } catch {
      // 分组展开状态仅是界面偏好；存储不可用时保留当前交互。
    }
  }, [projectSectionCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem(SESSION_SECTION_COLLAPSED_KEY, String(sessionSectionCollapsed));
    } catch {
      // 分组展开状态仅是界面偏好；存储不可用时保留当前交互。
    }
  }, [sessionSectionCollapsed]);

  const updateSessionAction = useCallback(
    (session: ChatSession, action: SessionAction): void => {
      setOpenMenuKey(null);
      setActionError(false);
      if (action === 'rename') {
        setEditingSession(session);
        setRenameValue(session.title);
        return;
      }
      const patch: SessionPatch =
        action === 'pin'
          ? { pinned: session.pinnedAt == null }
          : action === 'archive'
            ? { archived: session.archivedAt == null }
            : { unread: !session.isUnread };
      void onUpdateSession({ sessionId: session.sessionId, ...patch }).catch(() =>
        setActionError(true),
      );
    },
    [onUpdateSession],
  );

  const saveRename = async (): Promise<void> => {
    if (!editingSession || renamePending) return;
    const title = renameValue.trim();
    if (!title) return;
    setRenamePending(true);
    setActionError(false);
    try {
      await onUpdateSession({ sessionId: editingSession.sessionId, title });
      setEditingSession(null);
    } catch {
      setActionError(true);
    } finally {
      setRenamePending(false);
    }
  };

  const reorderProjects = (sourceId: string, targetId: string): void => {
    if (sourceId === targetId) return;
    const sourceIndex = visibleWorkspaces.findIndex(
      (workspace) => workspace.workspaceId === sourceId,
    );
    const targetIndex = visibleWorkspaces.findIndex(
      (workspace) => workspace.workspaceId === targetId,
    );
    if (sourceIndex < 0 || targetIndex < 0) return;
    const next = arrayMove(visibleWorkspaces, sourceIndex, targetIndex);
    onSetWorkspaceOrder(next.map((workspace) => workspace.workspaceId));
  };

  const handleProjectDragStart = (event: DragStartEvent): void => {
    setDraggingProjectId(String(event.active.id));
    setDraggingProjectWidth(event.active.rect.current.initial?.width ?? null);
  };

  const finishProjectDrag = (): void => {
    setDraggingProjectId(null);
    setDraggingProjectWidth(null);
  };

  const handleProjectDragCancel = (_event: DragCancelEvent): void => {
    finishProjectDrag();
  };

  const handleProjectDragEnd = (event: DragEndEvent): void => {
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    finishProjectDrag();
    if (!archiveMode && overId && activeId !== overId) reorderProjects(activeId, overId);
  };

  const toggleProjectExpanded = (workspaceId: string): void => {
    setCollapsedProjectIds((current) => {
      const next = new Set(current);
      if (next.has(workspaceId)) next.delete(workspaceId);
      else next.add(workspaceId);
      return next;
    });
  };

  const moveProject = (workspaceId: string, offset: -1 | 1): void => {
    const index = workspaces.findIndex((workspace) => workspace.workspaceId === workspaceId);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= workspaces.length) return;
    const next = [...workspaces];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onSetWorkspaceOrder(next.map((workspace) => workspace.workspaceId));
    setOpenMenuKey(null);
  };

  const projectMenuItems = (workspace: Workspace, index: number): MenuItem[] =>
    archiveMode
      ? [
          {
            key: 'restore',
            label: t('chat.restoreProject'),
            icon: <ArchiveRestore aria-hidden="true" />,
            onSelect: () => onSetWorkspaceArchived(workspace.workspaceId, false),
          },
        ]
      : [
          {
            key: 'archive',
            label: t('chat.archiveProject'),
            icon: <Archive aria-hidden="true" />,
            onSelect: () => onSetWorkspaceArchived(workspace.workspaceId, true),
          },
          { key: 'separator', label: '', separator: true },
          {
            key: 'remove',
            label: t('chat.removeProject'),
            icon: <X aria-hidden="true" />,
            onSelect: () => onRemoveWorkspace(workspace.workspaceId),
          },
          { key: 'reorder-separator', label: '', separator: true },
          {
            key: 'up',
            label: t('chat.moveProjectUp'),
            icon: <ArrowUp aria-hidden="true" />,
            disabled: index === 0,
            onSelect: () => moveProject(workspace.workspaceId, -1),
          },
          {
            key: 'down',
            label: t('chat.moveProjectDown'),
            icon: <ArrowDown aria-hidden="true" />,
            disabled: index === workspaces.length - 1,
            onSelect: () => moveProject(workspace.workspaceId, 1),
          },
        ];

  const renderProject = (workspace: Workspace, index: number) => {
    const nestedSessions = filteredSessions.filter(
      (session) => session.workspaceId === workspace.workspaceId,
    );
    const name = workspace.root.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace.root;
    const lastSessionAt = latestSessionByWorkspace.get(workspace.workspaceId) ?? null;
    const expanded = !collapsedProjectIds.has(workspace.workspaceId);
    return (
      <SortableProjectEntry
        archiveMode={archiveMode}
        expanded={expanded}
        lastSessionAt={lastSessionAt}
        lastSessionLabel={lastSessionAt === null ? null : formatSessionTime(lastSessionAt)}
        hasRunningSession={runningWorkspaceIds.has(workspace.workspaceId)}
        key={workspace.workspaceId}
        menu={
          <SidebarDropdown
            items={projectMenuItems(workspace, index)}
            label={t('chat.projectMenu')}
            menuKey={`project:${workspace.workspaceId}`}
            openMenuKey={openMenuKey}
            setOpenMenuKey={setOpenMenuKey}
          />
        }
        name={name}
        toggleLabel={t(expanded ? 'chat.collapseProject' : 'chat.expandProject')}
        onSelect={() => {
          if (archiveMode) {
            onSetWorkspaceArchived(workspace.workspaceId, false);
          } else if (expanded) {
            toggleProjectExpanded(workspace.workspaceId);
          } else {
            toggleProjectExpanded(workspace.workspaceId);
            onSelectWorkspace(workspace.workspaceId);
          }
        }}
        onToggleExpanded={() => toggleProjectExpanded(workspace.workspaceId)}
        workspace={workspace}
      >
        {nestedSessions.map((session) => (
          <SessionRow
            avatar={sessionAvatar(session)}
            selected={session.sessionId === activeSessionId}
            compact
            formatSessionTime={formatSessionTime}
            isRunning={Boolean(runningBySession[session.sessionId])}
            key={session.sessionId}
            onAction={updateSessionAction}
            onSelectSession={onSelectSession}
            session={session}
          />
        ))}
      </SortableProjectEntry>
    );
  };

  return (
    <>
      <aside className="workspace-sidebar" aria-label={t('chat.recentSessions')}>
        <nav aria-label={t('chat.primaryNavigation')} className="sidebar-actions">
          <Button
            className="sidebar-action sidebar-action-primary"
            onClick={onNewSession}
            variant="ghost"
            size="sm"
          >
            <MessageCirclePlus aria-hidden="true" />
            <span>{t('chat.newSession')}</span>
            <kbd className="sidebar-shortcut">Ctrl+N</kbd>
          </Button>

          <div className="sidebar-search">
            <Search aria-hidden="true" className="sidebar-search-icon size-icon-md" />
            <Input
              ref={searchInputRef}
              aria-keyshortcuts="Control+K Meta+K"
              aria-label={t('chat.searchSessions')}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={t('chat.searchSessions')}
              value={query}
            />
            <kbd className="sidebar-shortcut">Ctrl+K</kbd>
          </div>

          {showAutomations && (
            <Button
              className="sidebar-action"
              onClick={onOpenAutomations}
              variant="ghost"
              size="sm"
            >
              <ClockPlus aria-hidden="true" />
              <span>{t('chat.automation')}</span>
            </Button>
          )}
          {onOpenAssistant && (
            <Button
              aria-current={assistantActive ? 'page' : undefined}
              className="sidebar-action"
              onClick={onOpenAssistant}
              variant="ghost"
              size="sm"
            >
              <SquareUserRound aria-hidden="true" />
              <span>{t('chat.assistantPage.title')}</span>
            </Button>
          )}
          <Button
            aria-current={momentsActive ? 'page' : undefined}
            className="sidebar-action"
            onClick={onOpenMoments}
            variant="ghost"
            size="sm"
          >
            <TreePalm aria-hidden="true" />
            <span>{t('chat.moments')}</span>
          </Button>
        </nav>

        <div className="sidebar-view-toolbar">
          {showCharacterFilter ? (
            <SessionCharacterFilter
              sessions={visibleSessions}
              allSessions={allSessions}
              characters={characters}
              avatars={sessionCharacterAvatars}
              value={effectiveCharacterFilter}
              onValueChange={setCharacterFilter}
            />
          ) : !showProjects ? (
            <span>{t('chat.sessionsView')}</span>
          ) : null}
          <div
            aria-label={t('chat.sidebarViewLabel')}
            className="sidebar-view-switch"
            role="group"
            style={showProjects ? undefined : { display: 'none' }}
          >
            <button
              aria-pressed={sidebarView === 'all'}
              className={`sidebar-view-switch-item${sidebarView === 'all' ? ' is-active' : ''}`}
              onClick={() => setSidebarView('all')}
              type="button"
            >
              <List aria-hidden="true" className="size-icon-xs" />
              {t('chat.allView')}
            </button>
            <button
              aria-pressed={sidebarView === 'projects'}
              className={`sidebar-view-switch-item${sidebarView === 'projects' ? ' is-active' : ''}`}
              onClick={() => setSidebarView('projects')}
              type="button"
            >
              <Folder aria-hidden="true" className="size-icon-xs" />
              {t('chat.projects')}
            </button>
            <button
              aria-pressed={sidebarView === 'sessions'}
              className={`sidebar-view-switch-item${sidebarView === 'sessions' ? ' is-active' : ''}`}
              onClick={() => setSidebarView('sessions')}
              type="button"
            >
              <MessageCircle aria-hidden="true" className="size-icon-xs" />
              {t('chat.sessionsView')}
            </button>
          </div>
          <div className="sidebar-view-actions">
            <Button
              aria-label={archiveMode ? t('chat.backToSessions') : t('chat.showArchive')}
              aria-pressed={archiveMode}
              className="sidebar-toolbar-button"
              onClick={() => {
                setArchiveMode((value) => !value);
                setOpenMenuKey(null);
              }}
              size="icon-xs"
              title={archiveMode ? t('chat.backToSessions') : t('chat.showArchive')}
              variant="ghost"
            >
              {archiveMode ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />}
            </Button>
          </div>
        </div>

        {showProjects && sidebarView !== 'sessions' && (
          <>
            <div className="sidebar-project-heading">
              <button
                aria-controls="sidebar-project-list-content"
                aria-expanded={!projectSectionCollapsed}
                className="sidebar-project-heading-toggle"
                onClick={() => setProjectSectionCollapsed((collapsed) => !collapsed)}
                type="button"
              >
                <ChevronDown aria-hidden="true" className="sidebar-section-chevron size-icon-sm" />
                <Folder aria-hidden="true" className="size-icon-sm" />
                <span>{archiveMode ? t('chat.archivedProjects') : t('chat.projects')}</span>
              </button>
              {!archiveMode && (
                <Button
                  aria-label={t('chat.addProjectPlaceholder')}
                  className="sidebar-toolbar-placeholder"
                  onClick={onAddWorkspace}
                  size="icon-xs"
                  title={t('chat.selectWorkspace')}
                  variant="ghost"
                >
                  <Plus aria-hidden="true" />
                </Button>
              )}
            </div>
            <div
              className="sidebar-project-content"
              hidden={projectSectionCollapsed}
              id="sidebar-project-list-content"
            >
              {visibleWorkspaces.length ? (
                <DndContext
                  collisionDetection={closestCenter}
                  modifiers={[restrictProjectDragToVerticalAxis]}
                  onDragCancel={handleProjectDragCancel}
                  onDragEnd={handleProjectDragEnd}
                  onDragStart={handleProjectDragStart}
                  sensors={dragSensors}
                >
                  <SortableContext
                    items={visibleWorkspaces.map((workspace) => workspace.workspaceId)}
                    strategy={verticalListSortingStrategy}
                  >
                    <div className="sidebar-project-list">
                      {visibleWorkspaces.map(renderProject)}
                    </div>
                  </SortableContext>
                  {typeof document === 'undefined'
                    ? null
                    : createPortal(
                        <DragOverlay>
                          {draggingProjectId ? (
                            <ProjectDragPreview
                              expanded={!collapsedProjectIds.has(draggingProjectId)}
                              name={
                                visibleWorkspaces
                                  .find((workspace) => workspace.workspaceId === draggingProjectId)
                                  ?.root.split(/[\\/]/)
                                  .filter(Boolean)
                                  .at(-1) ?? draggingProjectId
                              }
                              width={draggingProjectWidth}
                            />
                          ) : null}
                        </DragOverlay>,
                        document.body,
                      )}
                </DndContext>
              ) : (
                <div className="sidebar-project-placeholder">
                  <Folder aria-hidden="true" className="size-icon-sm" />
                  <span>
                    {archiveMode ? t('chat.noArchivedProjects') : t('chat.projectPlaceholder')}
                  </span>
                </div>
              )}
            </div>
          </>
        )}

        {sidebarView !== 'projects' && (
          <>
            <div className="sidebar-list-heading">
              <button
                aria-controls="sidebar-session-list-content"
                aria-expanded={!sessionSectionCollapsed}
                className="sidebar-list-heading-toggle"
                onClick={() => setSessionSectionCollapsed((collapsed) => !collapsed)}
                type="button"
              >
                <span className="sidebar-list-label">
                  <ChevronDown
                    aria-hidden="true"
                    className="sidebar-section-chevron size-icon-sm"
                  />
                  <MessageCircle aria-hidden="true" className="size-icon-sm" />
                  {archiveMode ? t('chat.archivedSessions') : t('chat.recentSessions')}
                </span>
              </button>
            </div>
            <div
              className="sidebar-session-list"
              hidden={sessionSectionCollapsed}
              id="sidebar-session-list-content"
              role="list"
            >
              {isLoading ? (
                <div className="sidebar-empty" role="status">
                  {t('chat.sessionLoading')}
                </div>
              ) : filteredSessions.length === 0 ? (
                <div className="sidebar-empty">
                  {query || effectiveCharacterFilter !== ALL_SESSION_CHARACTERS
                    ? t('chat.noSearchMatches')
                    : archiveMode
                      ? t('chat.noArchivedSessions')
                      : t('chat.noSessions')}
                </div>
              ) : (
                <>
                  {pinnedSessions.length > 0 && (
                    <section
                      aria-label={t('chat.pinnedSessions')}
                      className="sidebar-session-group"
                    >
                      <h2 className="sidebar-session-group-label">{t('chat.pinnedSessions')}</h2>
                      {pinnedSessions.map((session) => (
                        <SessionRow
                          avatar={sessionAvatar(session)}
                          selected={session.sessionId === activeSessionId}
                          formatSessionTime={formatSessionTime}
                          isRunning={Boolean(runningBySession[session.sessionId])}
                          key={session.sessionId}
                          onAction={updateSessionAction}
                          onSelectSession={onSelectSession}
                          session={session}
                        />
                      ))}
                    </section>
                  )}
                  {(['today', 'yesterday', 'last7Days', 'last30Days', 'older'] as const).map(
                    (key) => {
                      const group = groupedSessions.get(key) ?? [];
                      if (!group.length) return null;
                      return (
                        <section
                          aria-label={t(`chat.${key}`)}
                          className="sidebar-session-group"
                          key={key}
                        >
                          <h2 className="sidebar-session-group-label">{t(`chat.${key}`)}</h2>
                          {group.map((session) => (
                            <SessionRow
                              avatar={sessionAvatar(session)}
                              selected={session.sessionId === activeSessionId}
                              formatSessionTime={formatSessionTime}
                              isRunning={Boolean(runningBySession[session.sessionId])}
                              key={session.sessionId}
                              onAction={updateSessionAction}
                              onSelectSession={onSelectSession}
                              session={session}
                            />
                          ))}
                        </section>
                      );
                    },
                  )}
                </>
              )}
            </div>
          </>
        )}

        <div className="sidebar-footer">
          <DropdownMenuPrimitive.Root>
            <DropdownMenuPrimitive.Trigger asChild>
              <Button
                aria-label={t('settings.profileMenu.trigger')}
                className="sidebar-profile"
                title={t('settings.profileMenu.trigger')}
                variant="ghost"
              >
                <span aria-hidden="true" className="sidebar-avatar">
                  {avatarUrl ? (
                    <img alt="" className="user-avatar-image" src={avatarUrl} />
                  ) : (
                    <UserRound className="size-icon-md" strokeWidth={1.7} />
                  )}
                </span>
                <span className="sidebar-profile-name">
                  {nickname || t('settings.profileName')}
                </span>
              </Button>
            </DropdownMenuPrimitive.Trigger>
            <DropdownMenuPrimitive.Portal>
              <DropdownMenuPrimitive.Content
                align="start"
                className="sidebar-profile-menu"
                collisionPadding={8}
                side="top"
                sideOffset={8}
              >
                <DropdownMenuPrimitive.Label className="sidebar-profile-menu-identity">
                  <span aria-hidden="true" className="sidebar-profile-menu-avatar">
                    {avatarUrl ? (
                      <img alt="" className="user-avatar-image" src={avatarUrl} />
                    ) : (
                      <UserRound className="size-icon-md" strokeWidth={1.7} />
                    )}
                  </span>
                  <span className="sidebar-profile-menu-name">
                    {nickname || t('settings.profileName')}
                  </span>
                </DropdownMenuPrimitive.Label>
                <DropdownMenuPrimitive.Separator className="sidebar-profile-menu-separator" />
                <DropdownMenuPrimitive.Item
                  className="sidebar-profile-menu-item"
                  onSelect={onOpenProfile}
                >
                  <UserRound aria-hidden="true" className="size-icon-md" />
                  <span>{t('settings.profileMenu.profile')}</span>
                </DropdownMenuPrimitive.Item>
                <DropdownMenuPrimitive.Sub>
                  <DropdownMenuPrimitive.SubTrigger className="sidebar-profile-menu-item">
                    <Palette aria-hidden="true" className="size-icon-md" />
                    <span>{t('settings.profileMenu.theme')}</span>
                    <span className="sidebar-profile-menu-value">
                      {t(
                        colorScheme === 'light'
                          ? 'settings.colorSchemeLight'
                          : 'settings.colorSchemeDark',
                      )}
                    </span>
                    <ChevronRight
                      aria-hidden="true"
                      className="sidebar-profile-menu-chevron size-icon-sm"
                    />
                  </DropdownMenuPrimitive.SubTrigger>
                  <DropdownMenuPrimitive.Portal>
                    <DropdownMenuPrimitive.SubContent
                      className="sidebar-profile-menu sidebar-profile-menu-subcontent"
                      collisionPadding={8}
                      sideOffset={6}
                    >
                      <DropdownMenuPrimitive.RadioGroup
                        value={colorScheme}
                        onValueChange={(value) => {
                          if (value !== 'dark' && value !== 'light') return;
                          appearance.update((current) =>
                            current.colorScheme === value
                              ? current
                              : { ...current, colorScheme: value },
                          );
                        }}
                      >
                        {(['dark', 'light'] as const).map((scheme) => (
                          <DropdownMenuPrimitive.RadioItem
                            className="sidebar-profile-menu-item sidebar-profile-menu-subitem"
                            disabled={!appearance.settings}
                            key={scheme}
                            value={scheme}
                          >
                            <DropdownMenuPrimitive.ItemIndicator className="sidebar-profile-menu-check">
                              <Check aria-hidden="true" className="size-icon-sm" />
                            </DropdownMenuPrimitive.ItemIndicator>
                            <span>
                              {t(
                                scheme === 'light'
                                  ? 'settings.colorSchemeLight'
                                  : 'settings.colorSchemeDark',
                              )}
                            </span>
                          </DropdownMenuPrimitive.RadioItem>
                        ))}
                      </DropdownMenuPrimitive.RadioGroup>
                    </DropdownMenuPrimitive.SubContent>
                  </DropdownMenuPrimitive.Portal>
                </DropdownMenuPrimitive.Sub>
                <DropdownMenuPrimitive.Sub>
                  <DropdownMenuPrimitive.SubTrigger className="sidebar-profile-menu-item">
                    <Languages aria-hidden="true" className="size-icon-md" />
                    <span>{t('settings.profileMenu.language')}</span>
                    <span className="sidebar-profile-menu-value">{profileMenuLanguage}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="sidebar-profile-menu-chevron size-icon-sm"
                    />
                  </DropdownMenuPrimitive.SubTrigger>
                  <DropdownMenuPrimitive.Portal>
                    <DropdownMenuPrimitive.SubContent
                      className="sidebar-profile-menu sidebar-profile-menu-subcontent"
                      collisionPadding={8}
                      sideOffset={6}
                    >
                      <DropdownMenuPrimitive.RadioGroup
                        value={i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN'}
                        onValueChange={(value) => void i18n.changeLanguage(value)}
                      >
                        <DropdownMenuPrimitive.RadioItem
                          className="sidebar-profile-menu-item sidebar-profile-menu-subitem"
                          value="zh-CN"
                        >
                          <DropdownMenuPrimitive.ItemIndicator className="sidebar-profile-menu-check">
                            <Check aria-hidden="true" className="size-icon-sm" />
                          </DropdownMenuPrimitive.ItemIndicator>
                          <span>{t('settings.profileMenu.simplifiedChinese')}</span>
                        </DropdownMenuPrimitive.RadioItem>
                        <DropdownMenuPrimitive.RadioItem
                          className="sidebar-profile-menu-item sidebar-profile-menu-subitem"
                          value="en-US"
                        >
                          <DropdownMenuPrimitive.ItemIndicator className="sidebar-profile-menu-check">
                            <Check aria-hidden="true" className="size-icon-sm" />
                          </DropdownMenuPrimitive.ItemIndicator>
                          <span>{t('settings.profileMenu.english')}</span>
                        </DropdownMenuPrimitive.RadioItem>
                      </DropdownMenuPrimitive.RadioGroup>
                    </DropdownMenuPrimitive.SubContent>
                  </DropdownMenuPrimitive.Portal>
                </DropdownMenuPrimitive.Sub>
                <DropdownMenuPrimitive.Separator className="sidebar-profile-menu-separator" />
                <DropdownMenuPrimitive.Item className="sidebar-profile-menu-item" disabled>
                  <Bug aria-hidden="true" className="size-icon-md" />
                  <span>{t('settings.profileMenu.issue')}</span>
                </DropdownMenuPrimitive.Item>
                <DropdownMenuPrimitive.Item className="sidebar-profile-menu-item" disabled>
                  <Package aria-hidden="true" className="size-icon-md" />
                  <span>{t('settings.profileMenu.version')}</span>
                  <span className="sidebar-profile-menu-value">v{packageJson.version}</span>
                </DropdownMenuPrimitive.Item>
                <DropdownMenuPrimitive.Item className="sidebar-profile-menu-item" disabled>
                  <Globe aria-hidden="true" className="size-icon-md" />
                  <span>{t('settings.profileMenu.website')}</span>
                </DropdownMenuPrimitive.Item>
                <DropdownMenuPrimitive.Item className="sidebar-profile-menu-item" disabled>
                  <Megaphone aria-hidden="true" className="size-icon-md" />
                  <span>{t('settings.profileMenu.news')}</span>
                </DropdownMenuPrimitive.Item>
                <DropdownMenuPrimitive.Separator className="sidebar-profile-menu-separator" />
                <DropdownMenuPrimitive.Item className="sidebar-profile-menu-item" onSelect={onQuit}>
                  <LogOut aria-hidden="true" className="size-icon-md" />
                  <span>{t('appMenu.quit')}</span>
                </DropdownMenuPrimitive.Item>
              </DropdownMenuPrimitive.Content>
            </DropdownMenuPrimitive.Portal>
          </DropdownMenuPrimitive.Root>
          <Button
            aria-label={t('settings.open')}
            className="sidebar-settings"
            onClick={onOpenSettings}
            size="icon-sm"
            title={t('settings.open')}
            variant="ghost"
          >
            <Settings aria-hidden="true" className="size-icon-md" strokeWidth={1.8} />
          </Button>
        </div>
      </aside>

      <Dialog
        open={editingSession !== null}
        onOpenChange={(open) => {
          if (!open && !renamePending) setEditingSession(null);
        }}
      >
        <DialogContent className="sidebar-rename-dialog" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('chat.renameSessionTitle')}</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            maxLength={256}
            onChange={(event) => setRenameValue(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void saveRename();
              }
            }}
            placeholder={t('chat.renameSessionPlaceholder')}
            value={renameValue}
          />
          {actionError && (
            <p className="sidebar-action-error" role="alert">
              {t('chat.sidebarSaveFailed')}
            </p>
          )}
          <DialogFooter>
            <Button
              disabled={renamePending}
              onClick={() => setEditingSession(null)}
              variant="outline"
            >
              {t('chat.renameCancel')}
            </Button>
            <Button
              disabled={renamePending || !renameValue.trim()}
              onClick={() => void saveRename()}
            >
              {t('chat.renameSave')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {((actionError && editingSession === null) || appearance.error) && (
        <div
          className="sidebar-action-toast"
          data-appearance-error={Boolean(appearance.error)}
          role="alert"
        >
          {appearance.error === 'read'
            ? t('settings.appearanceReadFailed')
            : appearance.error === 'save'
              ? t('settings.appearanceSaveFailed')
              : t('chat.sidebarSaveFailed')}
          {appearance.error === 'read' && (
            <Button onClick={appearance.reload} size="sm" type="button" variant="ghost">
              {t('settings.appearanceRetry')}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
