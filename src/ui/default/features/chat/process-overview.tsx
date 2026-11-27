import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ChatMessagePart } from '../../../../shared/contracts/chat';
import type { TodoItem } from '../../../../shared/contracts/tools/todo';
import { TextShimmer } from '../../components/ui/text-shimmer';
import { ProcessActivityIndicator } from './process-activity-indicator';
import { ProcessPlanCard } from './process-plan-card';
import { PROCESS_CATEGORIES, summarizeProcess, type ProcessSummary } from './process-summary';

function summaryText(t: TFunction<'shell'>, summary: ProcessSummary): string {
  const items = PROCESS_CATEGORIES.flatMap((category) => {
    const count = summary[category];
    return count ? [t(`chat.process.summary.${category}`, { count })] : [];
  });
  return items.join(t('chat.process.separator'));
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
  plan: readonly TodoItem[] | null;
  working: boolean;
  complete: boolean;
  open: boolean;
  onToggle: (() => void) | undefined;
  pinned: ReactNode[];
  planPreferences: Map<string, boolean>;
}) {
  const { t } = useTranslation('shell');
  const counts = capitalize(summaryText(t, summarizeProcess(processParts)));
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
  const prefix = working ? activity : planProgress;
  const full = [prefix, counts].filter(Boolean).join(' · ') || t('chat.process.viewProcess');
  const Row = onToggle ? 'button' : 'div';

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
      <Row
        className={working ? 'chat-activity' : 'chat-summary'}
        type={onToggle ? 'button' : undefined}
        aria-expanded={onToggle ? open : undefined}
        aria-label={onToggle ? `${full} · ${toggleLabel}` : undefined}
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
        {onToggle && <ChevronRight aria-hidden="true" className="chat-activity-chevron" />}
      </Row>
      {!open && pinned.length > 0 && <div className="chat-process-pinned">{pinned}</div>}
    </div>
  );
}
