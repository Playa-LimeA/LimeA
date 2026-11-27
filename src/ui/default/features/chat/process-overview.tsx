import type { ReactNode } from 'react';
import { ChevronRight, Infinity as InfinityIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ChatMessagePart } from '../../../../shared/contracts/chat';
import type { ModelRetryState } from '../../../../shared/contracts/model-attempts';
import type { TodoItem } from '../../../../shared/contracts/tools/todo';
import { TextShimmer } from '../../components/ui/text-shimmer';
import { ProcessPlanCard } from './process-plan-card';
import {
  currentActivity,
  PROCESS_CATEGORIES,
  summarizeProcess,
  toolTarget,
  type ProcessActivity,
  type ProcessSummary,
} from './process-summary';

function summaryText(t: TFunction<'shell'>, summary: ProcessSummary): string {
  const items = PROCESS_CATEGORIES.flatMap((category) => {
    const count = summary.counts[category];
    return count ? [t(`chat.process.summary.${category}`, { count })] : [];
  });
  return items.join(t('chat.process.separator'));
}

function activityText(t: TFunction<'shell'>, activity: ProcessActivity): string {
  switch (activity.kind) {
    case 'approval': {
      const target = activity.part.tool ? toolTarget(activity.part.tool) : '';
      return t('chat.tools.awaitingApproval') + (target ? ` · ${target}` : '');
    }
    case 'question':
      return t('ask.pending');
    case 'text':
      return activity.text;
    case 'tool': {
      const target = activity.part.tool ? toolTarget(activity.part.tool) : '';
      return t(`chat.process.activity.${activity.category}`) + (target ? ` ${target}` : '');
    }
    case 'native-search':
      return t('chat.process.activity.searchWeb') + (activity.query ? ` ${activity.query}` : '');
    case 'thinking':
      return t('chat.reasoningReceiving');
  }
}

/** 英文摘要以小写动词开头，放在行首时首字母大写；中文不受影响。 */
function capitalize(text: string): string {
  return text ? text[0]!.toUpperCase() + text.slice(1) : text;
}

/**
 * 精简模式在折叠区外常驻的部分：计划卡片、活动行或计数摘要，以及需要用户关注的项。
 * 只做展示推导；展开后的时间线仍由调用方用原有分块组件渲染。
 */
export function ProcessOverview({
  messageId,
  processParts,
  modelRequest,
  plan,
  working,
  complete,
  open,
  onToggle,
  pinned,
  planPreferences,
}: {
  messageId: string;
  processParts: readonly ChatMessagePart[];
  modelRequest: ModelRetryState | undefined;
  plan: readonly TodoItem[] | null;
  working: boolean;
  complete: boolean;
  open: boolean;
  onToggle: () => void;
  pinned: ReactNode[];
  planPreferences: Map<string, boolean>;
}) {
  const { t } = useTranslation('shell');
  const summary = summarizeProcess(processParts);
  const counts = summaryText(t, summary);
  const failed = summary.unsuccessful
    ? t('chat.process.summary.unsuccessful', { count: summary.unsuccessful })
    : '';
  const planDone = plan?.filter((item) => item.state === 'done').length ?? 0;
  const toggleLabel = t(open ? 'chat.process.hideProcess' : 'chat.process.showProcess');

  let row: ReactNode;
  if (working) {
    const activity = activityText(t, currentActivity(processParts, modelRequest));
    row = (
      <button
        className="chat-activity"
        type="button"
        aria-expanded={open}
        aria-label={`${activity} · ${toggleLabel}`}
        onClick={onToggle}
      >
        <InfinityIcon aria-hidden="true" className="chat-activity-icon" />
        <span className="chat-activity-body">
          <TextShimmer className="chat-activity-text" active>
            {activity}
          </TextShimmer>
          {(counts || failed) && (
            <span className="chat-activity-counts">
              {capitalize(counts)}
              {failed && (
                <span className="chat-summary-failed">
                  {counts ? t('chat.process.separator') : ''}
                  {failed}
                </span>
              )}
            </span>
          )}
        </span>
        <ChevronRight aria-hidden="true" className="chat-activity-chevron" />
      </button>
    );
  } else {
    const prefix =
      complete && plan ? t('chat.process.planDone', { done: planDone, total: plan.length }) : '';
    const body = capitalize(counts) || (prefix || failed ? '' : t('chat.process.viewProcess'));
    const full = [prefix, body].filter(Boolean).join(' · ') + (failed ? ` · ${failed}` : '');
    row = (
      <button
        className="chat-summary"
        type="button"
        aria-expanded={open}
        aria-label={`${full} · ${toggleLabel}`}
        title={full}
        onClick={onToggle}
      >
        <span className="chat-summary-text">
          {prefix && <span className="chat-summary-plan">{prefix}</span>}
          {prefix && body ? ' · ' : ''}
          {body}
          {failed && (
            <span className="chat-summary-failed">
              {prefix || body ? ' · ' : ''}
              {failed}
            </span>
          )}
        </span>
        <ChevronRight aria-hidden="true" className="chat-activity-chevron" />
      </button>
    );
  }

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
      {row}
      {!open && pinned.length > 0 && <div className="chat-process-pinned">{pinned}</div>}
    </div>
  );
}
