import { Check, ChevronDown, FolderOpen, MessageCircle, Plus } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type { Workspace, WorkspaceSelection } from '../../../../shared/contracts/workspaces';

export function WorkspaceSelector({
  selection,
  selected,
  disabled,
  onSelect,
  onChoose,
  onRefresh,
}: {
  selection: WorkspaceSelection | null;
  selected: Workspace | null;
  disabled: boolean;
  onSelect: (id: string) => Promise<void>;
  onChoose: () => Promise<void>;
  onRefresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation('shell');
  const workspace =
    selected?.workspaceId === selection?.defaultWorkspace.workspaceId
      ? selection?.defaultWorkspace
      : (selected ?? selection?.defaultWorkspace);
  const label =
    workspace?.kind === 'project'
      ? (workspace.root.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace.root)
      : t('chat.ordinaryConversation');
  const choice = (item: Workspace) => (
    <DropdownMenu.Item
      className="chat-model-menu-item"
      key={item.workspaceId}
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
          aria-label={`${t('chat.selectWorkspace')}: ${label}`}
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
          {selection && choice(selection.defaultWorkspace)}
          {Boolean(selection?.recent.length) && (
            <>
              <DropdownMenu.Separator className="chat-model-menu-separator" />
              {selection?.recent.map(choice)}
            </>
          )}
          <DropdownMenu.Separator className="chat-model-menu-separator" />
          <DropdownMenu.Item className="chat-model-menu-action" onSelect={() => void onChoose()}>
            <Plus aria-hidden="true" />
            {t('chat.selectOtherWorkspace')}
          </DropdownMenu.Item>
          <DropdownMenu.Arrow className="chat-model-menu-arrow" />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
