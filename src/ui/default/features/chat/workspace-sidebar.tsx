import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  Blocks,
  ChevronDown,
  ClockPlus,
  Folder,
  FolderOpen,
  Hash,
  ListFilter,
  MessageCirclePlus,
  MessageSquare,
  MoreHorizontal,
  Pin,
  PinOff,
  Pencil,
  Plus,
  Search,
  Settings,
  TreePalm,
  UserRound,
  X,
} from 'lucide-react';
import type { ChatSession } from '../../../../shared/contracts/chat';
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

type SessionPatch = { pinned?: boolean; title?: string; archived?: boolean; unread?: boolean };
type SessionAction = 'pin' | 'rename' | 'archive' | 'unread';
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

const restrictProjectDragToVerticalAxis: Modifier = ({ transform }) => ({
  ...transform,
  x: 0,
});

interface SortableProjectEntryProps {
  workspace: Workspace;
  name: string;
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
  archiveMode,
  expanded,
  toggleLabel,
  onToggleExpanded,
  onSelect,
  menu,
  children,
}: SortableProjectEntryProps) {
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
        </button>
        {menu}
      </div>
      {expanded ? children : null}
    </div>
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
  workspaces: Workspace[];
  archivedWorkspaces: Workspace[];
  onSelectWorkspace: (id: string) => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace: (id: string) => void;
  onSetWorkspaceArchived: (id: string, archived: boolean) => void;
  onSetWorkspaceOrder: (ids: string[]) => void;
  sessions: ChatSession[];
  archivedSessions: ChatSession[];
  activeSessionId: string | null;
  isLoading: boolean;
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onUpdateSession: (input: SessionPatch & { sessionId: string }) => Promise<ChatSession>;
  onOpenSettings: () => void;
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

function SessionRow({
  session,
  activeSessionId,
  compact,
  onSelectSession,
  onAction,
}: {
  session: ChatSession;
  activeSessionId: string | null;
  compact?: boolean;
  onSelectSession: (sessionId: string) => void;
  onAction: (session: ChatSession, action: SessionAction) => void;
}) {
  const { t } = useTranslation('shell');
  const archived = session.archivedAt != null;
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
      icon: <MessageSquare aria-hidden="true" />,
      onSelect: () => onAction(session, 'unread'),
    },
  ];
  const selected = session.sessionId === activeSessionId;
  return (
    <ContextMenuPrimitive.Root>
      <div className="sidebar-session-item" data-selected={selected}>
        <ContextMenuPrimitive.Trigger asChild>
          <button
            aria-current={selected ? 'page' : undefined}
            className={`sidebar-session${compact ? ' sidebar-project-session' : ''}`}
            data-selected={selected}
            onClick={() => onSelectSession(session.sessionId)}
            title={session.title}
            type="button"
          >
            <MessageSquare aria-hidden="true" className="sidebar-session-icon size-icon-sm" />
            <span className="sidebar-session-copy">
              <span className="sidebar-session-title">
                {session.isUnread && (
                  <span aria-label={t('chat.unreadConversation')} className="sidebar-unread-dot" />
                )}
                {session.title}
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
}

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
  sessions,
  archivedSessions,
  activeSessionId,
  isLoading,
  onNewSession,
  onSelectSession,
  onUpdateSession,
  onOpenSettings,
  workspaces,
  archivedWorkspaces,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
  onSetWorkspaceArchived,
  onSetWorkspaceOrder,
}: WorkspaceSidebarProps) {
  const { t } = useTranslation('shell');
  const [query, setQuery] = useState('');
  const [archiveMode, setArchiveMode] = useState(false);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [collapsedProjectIds, setCollapsedProjectIds] = useState(readCollapsedProjects);
  const [draggingProjectId, setDraggingProjectId] = useState<string | null>(null);
  const [draggingProjectWidth, setDraggingProjectWidth] = useState<number | null>(null);
  const [editingSession, setEditingSession] = useState<ChatSession | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renamePending, setRenamePending] = useState(false);
  const [actionError, setActionError] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const visibleSessions = archiveMode ? archivedSessions : sessions;
  const filteredSessions = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return visibleSessions;
    return visibleSessions.filter((session) =>
      `${session.title}\n${session.preview}`.toLocaleLowerCase().includes(normalized),
    );
  }, [query, visibleSessions]);
  const visibleWorkspaces = archiveMode ? archivedWorkspaces : workspaces;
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
      const key = timeGroup(session.updatedAt, Date.now());
      const group = groups.get(key) ?? [];
      group.push(session);
      groups.set(key, group);
    }
    return groups;
  }, [filteredSessions]);

  useEffect(() => {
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
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...collapsedProjectIds]));
    } catch {
      // 项目展开状态仅是界面偏好；存储不可用时保留当前交互。
    }
  }, [collapsedProjectIds]);

  const updateSessionAction = (session: ChatSession, action: SessionAction): void => {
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
  };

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
    const expanded = !collapsedProjectIds.has(workspace.workspaceId);
    return (
      <SortableProjectEntry
        archiveMode={archiveMode}
        expanded={expanded}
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
            activeSessionId={activeSessionId}
            compact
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
            <Search aria-hidden="true" className="sidebar-search-icon size-icon-sm" />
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

          <Button
            aria-disabled="true"
            className="sidebar-action sidebar-action-placeholder"
            disabled
            title={t('chat.comingSoon')}
            variant="ghost"
            size="sm"
          >
            <ClockPlus aria-hidden="true" />
            <span>{t('chat.automation')}</span>
            <span className="sidebar-placeholder-note">{t('chat.notConnected')}</span>
          </Button>
          <Button
            aria-disabled="true"
            className="sidebar-action sidebar-action-placeholder"
            disabled
            title={t('chat.comingSoon')}
            variant="ghost"
            size="sm"
          >
            <TreePalm aria-hidden="true" />
            <span>{t('chat.moments')}</span>
            <span className="sidebar-placeholder-note">{t('chat.notConnected')}</span>
          </Button>
          <Button
            aria-disabled="true"
            className="sidebar-action sidebar-action-placeholder"
            disabled
            title={t('chat.comingSoon')}
            variant="ghost"
            size="sm"
          >
            <Blocks aria-hidden="true" />
            <span>{t('chat.pluginMarket')}</span>
            <span className="sidebar-placeholder-note">{t('chat.notConnected')}</span>
          </Button>
        </nav>

        <div className="sidebar-view-toolbar">
          <div className="sidebar-view-switch">
            <span className="sidebar-view-switch-item">
              <Hash className="size-icon-xs" />
              {t('chat.groupView')}
            </span>
            <span className="sidebar-view-switch-item is-active">
              <Folder className="size-icon-xs" />
              {t('chat.projects')}
            </span>
          </div>
          <div className="sidebar-view-actions">
            <Button
              aria-label={t('chat.comingSoon')}
              className="sidebar-toolbar-placeholder"
              disabled
              size="icon-xs"
              title={t('chat.comingSoon')}
              variant="ghost"
            >
              <ListFilter aria-hidden="true" />
            </Button>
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

        <div className="sidebar-project-heading">
          <span>
            <ChevronDown aria-hidden="true" className="size-icon-sm" />
            {archiveMode ? t('chat.archivedProjects') : t('chat.projects')}
          </span>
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
              <div className="sidebar-project-list">{visibleWorkspaces.map(renderProject)}</div>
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
            <span>{archiveMode ? t('chat.noArchivedProjects') : t('chat.projectPlaceholder')}</span>
          </div>
        )}

        <div className="sidebar-list-heading">
          <span className="sidebar-list-label">
            <MessageSquare aria-hidden="true" className="size-icon-sm" />
            {archiveMode ? t('chat.archivedSessions') : t('chat.recentSessions')}
          </span>
        </div>
        <div className="sidebar-session-list" role="list">
          {isLoading ? (
            <div className="sidebar-empty" role="status">
              {t('chat.sessionLoading')}
            </div>
          ) : filteredSessions.length === 0 ? (
            <div className="sidebar-empty">
              {query
                ? t('chat.noSearchMatches')
                : archiveMode
                  ? t('chat.noArchivedSessions')
                  : t('chat.noSessions')}
            </div>
          ) : (
            <>
              {pinnedSessions.length > 0 && (
                <section aria-label={t('chat.pinnedSessions')} className="sidebar-session-group">
                  <h2 className="sidebar-session-group-label">{t('chat.pinnedSessions')}</h2>
                  {pinnedSessions.map((session) => (
                    <SessionRow
                      activeSessionId={activeSessionId}
                      key={session.sessionId}
                      onAction={updateSessionAction}
                      onSelectSession={onSelectSession}
                      session={session}
                    />
                  ))}
                </section>
              )}
              {(['today', 'yesterday', 'last7Days', 'last30Days', 'older'] as const).map((key) => {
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
                        activeSessionId={activeSessionId}
                        key={session.sessionId}
                        onAction={updateSessionAction}
                        onSelectSession={onSelectSession}
                        session={session}
                      />
                    ))}
                  </section>
                );
              })}
            </>
          )}
        </div>

        <div className="sidebar-footer">
          <Button
            aria-label={t('settings.open')}
            className="sidebar-profile"
            onClick={onOpenSettings}
            title={t('settings.open')}
            variant="ghost"
          >
            <span aria-hidden="true" className="sidebar-avatar">
              <UserRound className="size-icon-md" strokeWidth={1.7} />
            </span>
            <span className="sidebar-profile-name">{t('settings.profileName')}</span>
          </Button>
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

      {actionError && editingSession === null && (
        <div className="sidebar-action-toast" role="alert">
          {t('chat.sidebarSaveFailed')}
        </div>
      )}
    </>
  );
}
