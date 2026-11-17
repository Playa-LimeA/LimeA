import { useTranslation } from 'react-i18next';

export function ConversationCommandFeedback({
  error,
  unknown,
  onCheck,
}: {
  error: string | null;
  unknown: string | null;
  onCheck(): void;
}) {
  const { t } = useTranslation('shell');
  const errorLabels = {
    'conversation-command-anchor-missing': 'anchorMissing',
    'model-not-configured': 'modelRequired',
    'session-busy': 'targetBusy',
    'side-chat-busy': 'targetBusy',
    'session-missing': 'noSession',
    'side-chat-unavailable': 'modeUnavailable',
    'conversation-command-source-invalid': 'commandUnavailable',
    'request-key-conflict': 'commandConflict',
    'knowledge-context-unavailable': 'knowledgeConflict',
    'conversation-command-input-context': 'knowledgeConflict',
  } as const;
  const errorLabel = (code: string) =>
    t(
      `chat.conversationCommands.${errorLabels[code as keyof typeof errorLabels] ?? (['unknown', 'loadFailed'].includes(code) ? code : 'failed')}`,
    );

  if (!error) return null;
  return (
    <p className="conversation-command-feedback" role="alert">
      {errorLabel(error)}{' '}
      {(unknown || error === 'loadFailed') && (
        <button type="button" onClick={onCheck}>
          {t('chat.conversationCommands.check')}
        </button>
      )}
    </p>
  );
}
