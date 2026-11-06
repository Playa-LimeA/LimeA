import { Check, CircleAlert, LoaderCircle, Pause } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ContextCompactionProgress } from '../../../../shared/contracts/context-compaction';
import type { ChatMessageStatus } from '../../../../shared/contracts/chat';
import { Item, ItemContent, ItemMedia, ItemTitle } from '../../components/ui/item';
import { contextCompactionDisplayStatus } from './message-events';
import './context-compaction-feedback.css';

/** 只展示持久进度；隐藏、切换会话或重新挂载都不启动、停止或推算整理任务。 */
export function ContextCompactionNotice({
  state,
  messageStatus,
}: {
  state: ContextCompactionProgress;
  messageStatus: ChatMessageStatus;
}) {
  const { t } = useTranslation('shell');
  const status = contextCompactionDisplayStatus(state, messageStatus);
  const running = status === 'running';
  const Icon = running
    ? LoaderCircle
    : status === 'completed'
      ? Check
      : status === 'failed'
        ? CircleAlert
        : Pause;
  return (
    <Item
      variant="outline"
      size="sm"
      className="context-compaction-notice"
      data-status={status}
      data-phase={state.phase}
    >
      <ItemMedia className="context-compaction-icon">
        <Icon aria-hidden="true" className="size-icon-sm" />
      </ItemMedia>
      <ItemContent>
        {/* 只播报阶段和终态变化，批次计数更新不重复打断屏幕阅读器。 */}
        <div role="status" aria-live="polite" aria-atomic="true">
          <ItemTitle>{t(`chat.contextCompaction.states.${status}`)}</ItemTitle>
          {running && (
            <div className="context-compaction-phase">
              {t(`chat.contextCompaction.phases.${state.phase}`)}
            </div>
          )}
        </div>
        <div className="context-compaction-counts">
          <span>
            {t('chat.contextCompaction.completedBatches', { count: state.completedBatches })}
          </span>
          {state.reusedBatches > 0 && (
            <span>{t('chat.contextCompaction.reusedBatches', { count: state.reusedBatches })}</span>
          )}
        </div>
        {!running && status !== 'completed' && (
          <div className="context-compaction-preserved">
            {t('chat.contextCompaction.preserved')}
          </div>
        )}
      </ItemContent>
    </Item>
  );
}
