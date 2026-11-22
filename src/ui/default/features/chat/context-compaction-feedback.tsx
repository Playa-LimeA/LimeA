import { useTranslation } from 'react-i18next';
import type { ContextCompactionProgress } from '../../../../shared/contracts/context-compaction';
import type { ChatMessageStatus } from '../../../../shared/contracts/chat';
import { contextCompactionDisplayStatus } from './message-events';
import './context-compaction-feedback.css';

/** 展示持久进度或纯命令的本地回执。 */
export function ContextCompactionNotice({
  state,
  messageStatus,
  result,
}: {
  state?: ContextCompactionProgress | undefined;
  messageStatus: ChatMessageStatus;
  result: string;
}) {
  const { t } = useTranslation('shell');
  const status = state ? contextCompactionDisplayStatus(state, messageStatus) : undefined;
  const label = status ? t(`chat.contextCompaction.states.${status}`) : result;
  return (
    <div className="context-compaction-notice" data-status={status} data-phase={state?.phase}>
      <div className="context-compaction-line" role="status">
        <span>{label}</span>
      </div>
      {status === 'running' && (
        <div className="context-compaction-line context-compaction-sweep" aria-hidden="true">
          <span>{label}</span>
        </div>
      )}
    </div>
  );
}
