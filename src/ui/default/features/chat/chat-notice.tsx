import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, X } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from '../../components/ui/item';

export function ChatNotice({
  title,
  icon = <CircleAlert className="size-icon-sm" aria-hidden="true" />,
  actions,
  onDismiss,
  className,
  role = 'alert',
  'data-state': state,
}: {
  title: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  onDismiss?: (() => void) | undefined;
  className?: string;
  role?: 'alert' | 'status';
  'data-state'?: string;
}) {
  const { t } = useTranslation('shell');
  return (
    <Item
      variant="outline"
      size="sm"
      className={className ? `chat-request-notice ${className}` : 'chat-request-notice'}
      role={role}
      data-state={state}
    >
      <ItemMedia>{icon}</ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
      </ItemContent>
      {(actions || onDismiss) && (
        <ItemActions>
          {actions}
          {onDismiss && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t('chat.dismissError')}
              onClick={onDismiss}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </ItemActions>
      )}
    </Item>
  );
}

const chatErrorKeys = {
  'knowledge-target-unavailable': 'knowledge.taskContext.unavailable',
  'knowledge-task-unavailable': 'knowledge.taskContext.taskUnavailable',
  'knowledge-context-unavailable': 'knowledge.taskContext.taskUnavailable',
  'image-model-unsupported': 'chat.tools.errors.image-model-unsupported',
  'image-reference-missing': 'chat.tools.errors.image-reference-missing',
  'image-file-changed': 'chat.tools.errors.image-file-changed',
  'image-request-limit': 'chat.tools.errors.image-request-limit',
  'image-dimensions-exceeded': 'chat.tools.errors.image-dimensions-exceeded',
  'invalid-reasoning-selection': 'chat.errors.invalidReasoning',
  'reasoning-save-failed': 'chat.errors.reasoningSaveFailed',
  'permission-save-failed': 'chat.errors.permissionSaveFailed',
  'workspace-invalid': 'chat.errors.workspaceInvalid',
  'project-changed': 'chat.errors.projectChanged',
  'sidebar-save-failed': 'chat.sidebarSaveFailed',
  'session-busy': 'chat.errors.sessionBusy',
  'tool-call-limit': 'chat.errors.toolLimit',
  'tool-result-unknown': 'chat.tools.errors.tool-result-unknown',
  'plugin-tool-required': 'chat.errors.pluginToolRequired',
  'plugin-tool-unavailable': 'chat.errors.pluginToolUnavailable',
  'tool-unavailable': 'chat.errors.toolUnavailable',
  'tools-unavailable': 'chat.errors.toolUnavailable',
  'tool-input-too-large': 'chat.errors.toolInputTooLarge',
  'model-timeout': 'chat.errors.modelTimeout',
  'model-request-failed': 'chat.errors.modelRequestFailed',
  'skill-preload-invalidated': 'chat.errors.skillPreloadInvalidated',
  'conversation-storage-failed': 'chat.errors.storageFailed',
  'context-compaction-failed': 'chat.errors.contextCompactionFailed',
  'context-compaction-limit': 'chat.errors.contextCompactionLimit',
  'context-history-too-large': 'chat.errors.contextHistoryTooLarge',
  'context-no-compressible-history': 'chat.errors.contextNoCompressibleHistory',
  'context-output-limit-too-large': 'chat.errors.contextOutputLimitTooLarge',
  'context-archive-context-budget': 'chat.errors.contextArchiveBudget',
  'context-archive-result-budget': 'chat.errors.contextArchiveBudget',
  'knowledge-context-budget-exhausted': 'chat.errors.contextArchiveBudget',
  'knowledge-context-window-exhausted': 'chat.errors.contextArchiveBudget',
  'context-archive-unavailable': 'chat.errors.contextArchiveUnavailable',
  'run-state-unconfirmed': 'chat.errors.runUnconfirmed',
  'model-output-too-large': 'chat.errors.outputTooLarge',
  'model-output-limit': 'chat.errors.outputLimit',
  'model-empty-response': 'chat.errors.emptyResponse',
  'model-output-blocked': 'chat.errors.outputBlocked',
  'model-output-limit-unknown': 'chat.errors.outputLimitUnknown',
  'messages-load-failed': 'chat.errors.messagesLoadFailed',
  'chat-service-unavailable': 'chat.errors.serviceUnavailable',
} as const;

export function ChatErrorNotice({
  error,
  onDismiss,
}: {
  error: string | null;
  onDismiss?: (() => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  if (!error) return null;
  const label = Object.hasOwn(chatErrorKeys, error)
    ? chatErrorKeys[error as keyof typeof chatErrorKeys]
    : 'chat.requestFailed';
  return <ChatNotice title={t(label)} onDismiss={onDismiss} />;
}
