import { useMemo, type ReactNode } from 'react';
import { ChevronRight, CircleAlert } from 'lucide-react';
import { Collapsible } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ChatMessage, ChatMessagePart } from '../../../../shared/contracts/chat';
import type { TodoItem } from '../../../../shared/contracts/tools/todo';
import { TextShimmer } from '../../components/ui/text-shimmer';
import { ProcessActivityIndicator } from './process-activity-indicator';
import { ProcessPlanCard } from './process-plan-card';
import {
  getProcessActivity,
  PROCESS_CATEGORIES,
  summarizeProcess,
  type ProcessSummary,
} from './process-summary';

function summaryText(t: TFunction<'shell'>, summary: ProcessSummary, running = false): string {
  const items = PROCESS_CATEGORIES.flatMap((category) => {
    const count = summary[category];
    if (!count) return [];
    const label = t(`chat.process.summary.${category}`, { count });
    return [running ? t('chat.process.activityCount', { label }) : label];
  });
  return items.join(t('chat.process.separator'));
}

/** 英文摘要以小写动词开头，放在行首时首字母大写；中文不受影响。 */
function capitalize(text: string): string {
  return text ? text[0]!.toUpperCase() + text.slice(1) : text;
}

export function UnifiedProcessActivity({
  message,
  elapsedSeconds,
  waitingForQuizContinue,
  waitingForCommand,
}: {
  message: Pick<ChatMessage, 'parts' | 'modelRequest' | 'contextCompaction'>;
  elapsedSeconds: number;
  waitingForQuizContinue: boolean;
  waitingForCommand: boolean;
}) {
  const { t } = useTranslation('shell');
  const activity = useMemo(
    () => getProcessActivity(message, { waitingForQuizContinue, waitingForCommand }),
    [message, waitingForQuizContinue, waitingForCommand],
  );
  const label =
    activity.kind === 'parallel'
      ? t('chat.process.activity.parallel', { count: activity.count })
      : t(`chat.process.activity.${activity.kind}`);
  const animated = !activity.kind.startsWith('awaiting');
  return (
    <ProcessStatusLine
      indicator={<ProcessActivityIndicator active={animated} />}
      label={label}
      animated={animated}
      parts={message.parts}
      elapsedSeconds={elapsedSeconds}
    />
  );
}

export function InterruptedProcessStatus({
  parts,
  elapsedSeconds,
}: {
  parts: readonly ChatMessagePart[];
  elapsedSeconds: number;
}) {
  const { t } = useTranslation('shell');
  return (
    <ProcessStatusLine
      indicator={<CircleAlert className="chat-activity-icon" aria-hidden="true" />}
      label={t('chat.process.interruptedStatus')}
      animated={false}
      parts={parts}
      elapsedSeconds={elapsedSeconds}
    />
  );
}

export function ProcessStatusLine({
  indicator,
  label,
  animated,
  completed = false,
  adjustments = 0,
  parts,
  elapsedSeconds,
}: {
  indicator: ReactNode;
  label?: string | undefined;
  animated: boolean;
  completed?: boolean;
  adjustments?: number;
  parts: readonly ChatMessagePart[];
  elapsedSeconds: number;
}) {
  const { t } = useTranslation('shell');
  const counts = useMemo(
    () => summaryText(t, summarizeProcess(parts), !completed),
    [completed, parts, t],
  );
  const heading = label ?? (counts ? undefined : t('chat.process.viewProcess'));
  const details =
    (heading ? counts : capitalize(counts)) +
    (adjustments ? t('chat.queue.adjustments', { count: adjustments }) : '');
  return (
    <>
      {indicator}
      <span className="chat-activity-body">
        {heading && (
          <TextShimmer className="chat-activity-text" active={animated}>
            {heading}
          </TextShimmer>
        )}
        {details && (
          <span className="chat-activity-counts" title={details}>
            {heading && counts ? `\u00a0· ${details}` : details}
          </span>
        )}
        <span className="chat-activity-time">
          {t(completed ? 'chat.tools.duration' : 'chat.process.elapsed', {
            seconds: elapsedSeconds,
          })}
        </span>
      </span>
    </>
  );
}

/**
 * 精简模式的计划卡片、活动行和计数摘要。调用方决定摘要位置并渲染时间线。
 */
export function ProcessOverview({
  messageId,
  processParts,
  plan,
  working,
  complete,
  open,
  onToggle,
  timelineTrigger,
  activityInHeader,
  pinned,
  planPreferences,
}: {
  messageId: string;
  processParts: readonly ChatMessagePart[];
  plan: readonly TodoItem[] | null;
  working: boolean;
  complete: boolean;
  open: boolean;
  onToggle: (() => void) | undefined;
  timelineTrigger: boolean;
  activityInHeader: boolean;
  pinned: ReactNode[];
  planPreferences: Map<string, boolean>;
}) {
  const { t } = useTranslation('shell');
  const counts = activityInHeader ? '' : capitalize(summaryText(t, summarizeProcess(processParts)));
  const planDone = plan?.filter((item) => item.state === 'done').length ?? 0;
  const toggleLabel = t(open ? 'chat.process.hideProcess' : 'chat.process.showProcess');
  const waiting = working
    ? processParts.find((part) => part.tool?.approvalPending || part.tool?.questionPending)?.tool
    : undefined;
  const activity = waiting?.approvalPending
    ? t('chat.tools.awaitingApproval')
    : waiting?.questionPending
      ? t('ask.pending')
      : t('chat.reasoningReceiving');
  const planProgress =
    complete && plan ? t('chat.process.planDone', { done: planDone, total: plan.length }) : '';
  if (complete && !planProgress && !counts && !timelineTrigger) return null;
  if (activityInHeader && !plan && (open || pinned.length === 0)) return null;
  const prefix = working ? activity : planProgress;
  const full = [prefix, counts].filter(Boolean).join(' · ') || t('chat.process.viewProcess');
  const canToggle = Boolean(onToggle) || timelineTrigger;
  const Row = canToggle ? 'button' : 'div';
  const row = (
    <Row
      className={working ? 'chat-activity' : 'chat-summary'}
      type={canToggle ? 'button' : undefined}
      aria-expanded={canToggle ? open : undefined}
      aria-label={canToggle ? `${full} · ${toggleLabel}` : undefined}
      title={full}
      onClick={onToggle}
    >
      {working ? (
        <>
          <ProcessActivityIndicator active={!waiting} />
          <span className="chat-activity-body">
            <TextShimmer className="chat-activity-text" active={!waiting}>
              {activity}
            </TextShimmer>
            {counts && <span className="chat-activity-counts">{` · ${counts}`}</span>}
          </span>
        </>
      ) : (
        <span className="chat-summary-text">
          {planProgress ? <span className="chat-summary-plan">{planProgress}</span> : null}
          {planProgress ? (counts ? ` · ${counts}` : '') : full}
        </span>
      )}
      {canToggle && <ChevronRight aria-hidden="true" className="chat-activity-chevron" />}
    </Row>
  );

  return (
    <div className="chat-process-overview" data-open={open || undefined}>
      {plan && !complete && (
        <ProcessPlanCard
          messageId={messageId}
          items={plan}
          running={working}
          preferences={planPreferences}
        />
      )}
      {!activityInHeader &&
        (timelineTrigger ? <Collapsible.Trigger asChild>{row}</Collapsible.Trigger> : row)}
      {!open && pinned.length > 0 && <div className="chat-process-pinned">{pinned}</div>}
    </div>
  );
}
