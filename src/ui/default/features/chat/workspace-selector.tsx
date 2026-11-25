import { Check, ChevronDown, FolderOpen, GitBranch, MessageCircle, Plus, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GitApi } from '../../../../shared/contracts/git';
import type { Workspace, WorkspaceSelection } from '../../../../shared/contracts/workspaces';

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
      <GitBranch aria-hidden="true" />
      <span>{branch}</span>
    </span>
  );
}

export function WorkspaceSelector({
  selection,
  selected,
  disabled,
  onSelect,
  onChoose,
  onRefresh,
  projectsOnly = false,
  onClear,
}: {
  selection: WorkspaceSelection | null;
  selected: Workspace | null;
  disabled: boolean;
  onSelect: (id: string) => Promise<void>;
  onChoose?: () => Promise<void>;
  onRefresh: () => Promise<unknown>;
  projectsOnly?: boolean;
  onClear?: () => void;
}) {
  const { t } = useTranslation('shell');
  const defaultWorkspace = projectsOnly ? null : selection?.defaultWorkspace;
  const workspace =
    selected?.workspaceId === defaultWorkspace?.workspaceId
      ? defaultWorkspace
      : (selected ?? defaultWorkspace);
  const controlLabel = t(projectsOnly ? 'chat.team.selectWorkProject' : 'chat.selectWorkspace');
  const label =
    workspace?.kind === 'project'
      ? (workspace.root.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace.root)
      : projectsOnly
        ? controlLabel
        : t('chat.ordinaryConversation');
  const choice = (item: Workspace) => (
    <DropdownMenu.Item
      className="chat-model-menu-item"
      key={item.workspaceId}
      disabled={projectsOnly && item.available === false}
      onSelect={() => void onSelect(item.workspaceId)}
      title={item.kind === 'project' ? item.root : undefined}
    >
      {item.kind === 'conversation' ? (
        <MessageCircle aria-hidden="true" className="workspace-choice-icon" />
      ) : (
        <FolderOpen aria-hidden="true" className="workspace-choice-icon" />
      )}
      <span className="workspace-choice-copy">
        <span>
          {item.kind === 'conversation'
            ? t('chat.ordinaryConversation')
            : (item.root.split(/[\\/]/).filter(Boolean).at(-1) ?? item.root)}
        </span>
        {item.kind === 'project' && (
          <small>
            {item.root}
            {item.available === false && ` · ${t('chat.workspaceUnavailable')}`}
          </small>
        )}
      </span>
      {workspace?.workspaceId === item.workspaceId && <Check aria-hidden="true" />}
    </DropdownMenu.Item>
  );
  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (open) void onRefresh().catch(() => {});
      }}
    >
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="cy-composer__footer-button chat-workspace-button"
          disabled={disabled || !selection}
          aria-label={label === controlLabel ? controlLabel : `${controlLabel}: ${label}`}
          title={workspace?.kind === 'project' ? workspace.root : label}
        >
          <FolderOpen aria-hidden="true" />
          <span className="cy-composer__footer-button-label">{label}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="chat-model-menu-content workspace-choice-menu"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={8}
        >
          {selection && !projectsOnly && choice(selection.defaultWorkspace)}
          {Boolean(selection?.recent.length) && (
            <>
              {!projectsOnly && <DropdownMenu.Separator className="chat-model-menu-separator" />}
              {selection?.recent.map(choice)}
            </>
          )}
          {projectsOnly && !selection?.recent.length && (
            <DropdownMenu.Item className="chat-model-menu-item" disabled>
              {t('chat.team.noWorkProjects')}
            </DropdownMenu.Item>
          )}
          {onClear && selected && (
            <>
              <DropdownMenu.Separator className="chat-model-menu-separator" />
              <DropdownMenu.Item className="chat-model-menu-action" onSelect={onClear}>
                <X aria-hidden="true" />
                {t('chat.team.clearWorkProject')}
              </DropdownMenu.Item>
            </>
          )}
          {onChoose && (
            <>
              <DropdownMenu.Separator className="chat-model-menu-separator" />
              <DropdownMenu.Item
                className="chat-model-menu-action"
                onSelect={() => void onChoose()}
              >
                <Plus aria-hidden="true" />
                {t('chat.selectOtherWorkspace')}
              </DropdownMenu.Item>
            </>
          )}
          <DropdownMenu.Arrow className="chat-model-menu-arrow" />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
