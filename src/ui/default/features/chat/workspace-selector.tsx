import {
  Check,
  ChevronDown,
  CircleAlert,
  FolderOpen,
  GitBranch,
  Pencil,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { GitApi } from '../../../../shared/contracts/git';
import {
  workspaceName,
  type Workspace,
  type WorkspaceSelection,
} from '../../../../shared/contracts/workspaces';
import { Input } from '../../components/ui/input';

export function ComposerWorkspaceBranch({
  root,
  listBranches,
}: {
  root: string;
  listBranches: GitApi['listBranches'];
}) {
  const [branch, setBranch] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void listBranches(root).then(
      ({ current }) => {
        if (active) setBranch(current);
      },
      () => {
        if (active) setBranch(null);
      },
    );
    return () => {
      active = false;
    };
  }, [root, listBranches]);

  if (!branch) return null;
  return (
    <span className="chat-composer-branch" title={branch}>
      <ScrapbookIcon name="git-branch" fallback={GitBranch} aria-hidden="true" />
      <span>{branch}</span>
    </span>
  );
}

export function WorkspaceSelector({
  selection,
  selected,
  disabled,
  onSelect,
  onEditProject,
  onRefresh,
  projectsOnly = false,
  onClear,
  menuDescription,
}: {
  selection: WorkspaceSelection | null;
  selected: Workspace | null;
  disabled: boolean;
  onSelect: (id: string, workspace: Workspace) => Promise<void>;
  onEditProject?: ((project: Workspace | null, trigger: HTMLElement | null) => void) | undefined;
  onRefresh: () => Promise<unknown>;
  projectsOnly?: boolean;
  onClear?: () => void;
  menuDescription?: string | undefined;
}) {
  const { t } = useTranslation('shell');
  const descriptionId = useId();
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const projectList = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const openingEditor = useRef(false);
  const defaultWorkspace = projectsOnly ? null : selection?.defaultWorkspace;
  const workspace =
    selected?.workspaceId === defaultWorkspace?.workspaceId
      ? defaultWorkspace
      : (selected ?? defaultWorkspace);
  const controlLabel = t(projectsOnly ? 'chat.team.selectWorkProject' : 'chat.selectWorkspace');
  const label =
    workspace?.kind === 'project'
      ? workspaceName(workspace)
      : projectsOnly
        ? controlLabel
        : t('chat.ordinaryConversation');
  const searchLabel = t('chat.workspaceSearch');
  const filter = query.trim().toLowerCase();
  const projects = (selection?.recent ?? []).filter((item) =>
    workspaceName(item).toLowerCase().includes(filter),
  );
  const enabledItem = '[role="menuitem"]:not([data-disabled])';
  const firstItem = () => menu.current?.querySelector<HTMLElement>(enabledItem);
  function editProject(project: Workspace | null) {
    openingEditor.current = true;
    onEditProject?.(project, trigger.current);
  }

  function handleSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape') return;
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      if (filter)
        projectList.current
          ?.querySelector<HTMLElement>(`${enabledItem}[data-project]:not([data-unavailable])`)
          ?.click();
    } else if (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)) {
      const first = firstItem();
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (open) void onRefresh().catch(() => {});
        else {
          composing.current = false;
          setQuery('');
        }
      }}
    >
      <DropdownMenu.Trigger asChild>
        <button
          ref={trigger}
          type="button"
          className="cy-composer__footer-button chat-workspace-button"
          disabled={disabled || !selection}
          aria-haspopup="dialog"
          aria-label={label === controlLabel ? controlLabel : `${controlLabel}: ${label}`}
          title={workspace?.kind === 'project' ? workspace.root : label}
        >
          <ScrapbookIcon name="workspace" fallback={FolderOpen} aria-hidden="true" />
          <span className="cy-composer__footer-button-label">{label}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="chat-model-menu-content workspace-choice-menu"
          role="dialog"
          aria-orientation={undefined}
          aria-describedby={menuDescription ? descriptionId : undefined}
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            if (openingEditor.current) {
              openingEditor.current = false;
              event.preventDefault();
            }
          }}
          onFocus={(event) => {
            if (event.target === event.currentTarget && search.current) {
              event.preventDefault();
              search.current.focus({ preventScroll: true });
            }
          }}
          onEscapeKeyDown={(event) => {
            if (composing.current || event.isComposing || event.keyCode === 229)
              event.preventDefault();
          }}
        >
          <div className="workspace-choice-search">
            <Search aria-hidden="true" className="size-icon-sm" />
            <Input
              ref={search}
              type="text"
              value={query}
              aria-label={searchLabel}
              placeholder={searchLabel}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                if (projectList.current) projectList.current.scrollTop = 0;
              }}
              onKeyDown={handleSearchKey}
            />
          </div>
          {menuDescription && (
            <p className="workspace-choice-description" id={descriptionId}>
              {menuDescription}
            </p>
          )}
          <div
            ref={menu}
            className="workspace-choice-options"
            role="menu"
            aria-label={t('chat.workspaceProjects')}
            onKeyDownCapture={(event) => {
              if (
                (event.key === 'ArrowUp' && event.target === firstItem()) ||
                (event.key === 'Tab' && event.shiftKey)
              ) {
                event.preventDefault();
                event.stopPropagation();
                search.current?.focus({ preventScroll: true });
              }
            }}
          >
            <div className="workspace-choice-projects" ref={projectList}>
              {projects.map((item) => {
                const current = workspace?.workspaceId === item.workspaceId;
                const unavailable = item.available === false;
                const description = unavailable
                  ? `${item.root} · ${t('chat.workspaceUnavailable')}`
                  : item.root;
                return (
                  <div
                    className="workspace-choice-project"
                    key={item.workspaceId}
                    data-editable={Boolean(onEditProject)}
                  >
                    <DropdownMenu.Item
                      className="chat-model-menu-item workspace-choice-row"
                      data-project
                      disabled={projectsOnly && unavailable}
                      data-selected={current || undefined}
                      data-unavailable={unavailable || undefined}
                      aria-current={current || undefined}
                      aria-description={description}
                      title={description}
                      onSelect={() => void onSelect(item.workspaceId, item)}
                    >
                      <FolderOpen aria-hidden="true" className="workspace-choice-icon" />
                      <span className="workspace-choice-name">{workspaceName(item)}</span>
                      {unavailable && (
                        <CircleAlert
                          aria-hidden="true"
                          className="workspace-choice-unavailable size-icon-sm"
                        />
                      )}
                      {current && <Check aria-hidden="true" className="size-icon-sm" />}
                    </DropdownMenu.Item>
                    {onEditProject && (
                      <DropdownMenu.Item
                        className="workspace-choice-edit"
                        aria-label={t('chat.projectEditor.editNamed', {
                          name: workspaceName(item),
                        })}
                        title={t('chat.projectEditor.edit')}
                        onSelect={() => editProject(item)}
                      >
                        <Pencil aria-hidden="true" className="size-icon-sm" />
                      </DropdownMenu.Item>
                    )}
                  </div>
                );
              })}
              {!projects.length && (
                <div className="workspace-choice-empty" role="status">
                  {t(
                    filter
                      ? 'chat.workspaceSearchEmpty'
                      : projectsOnly
                        ? 'chat.team.noWorkProjects'
                        : 'chat.workspaceProjectsEmpty',
                  )}
                </div>
              )}
            </div>
            {(defaultWorkspace || (onClear && selected) || onEditProject) && (
              <div className="workspace-choice-actions">
                {defaultWorkspace && (
                  <DropdownMenu.Item
                    className="chat-model-menu-item workspace-choice-row"
                    onSelect={() => void onSelect(defaultWorkspace.workspaceId, defaultWorkspace)}
                  >
                    <X aria-hidden="true" className="workspace-choice-icon" />
                    <span>{t('chat.workspaceNoProject')}</span>
                  </DropdownMenu.Item>
                )}
                {onClear && selected && (
                  <DropdownMenu.Item
                    className="chat-model-menu-item workspace-choice-row"
                    onSelect={onClear}
                  >
                    <X aria-hidden="true" className="workspace-choice-icon" />
                    <span>{t('chat.team.clearWorkProject')}</span>
                  </DropdownMenu.Item>
                )}
                {onEditProject && (
                  <DropdownMenu.Item
                    className="chat-model-menu-item workspace-choice-row"
                    onSelect={() => editProject(null)}
                  >
                    <Plus aria-hidden="true" className="workspace-choice-icon" />
                    <span>{t('chat.projectEditor.createAction')}</span>
                  </DropdownMenu.Item>
                )}
              </div>
            )}
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
