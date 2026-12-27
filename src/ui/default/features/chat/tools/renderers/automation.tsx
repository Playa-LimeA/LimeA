import { CalendarClock } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';
import {
  describeAutomationCardSchedule,
  formatAutomationCardNextRun,
} from '../../../automations/automation-format';

/**
 * 定时任务卡片：模型这一轮创建/删除了什么任务。
 * 结果摘要自带标题与调度短语素材，不需要再取执行结果。
 */
export function AutomationRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const result = props.view.result?.type === 'automation' ? props.view.result : undefined;
  const item = result?.automation;
  const phrase = item
    ? describeAutomationCardSchedule(
        {
          cronExpr: item.cronExpr,
          ...(item.scheduleRule ? { scheduleRule: item.scheduleRule } : {}),
          recurring: true,
        },
        t,
      )
    : null;
  const nextRun =
    item && item.nextRunAt != null
      ? formatAutomationCardNextRun(item.nextRunAt, Date.now(), t)
      : null;

  const primaryText = !result
    ? t('chat.tools.waitingInput')
    : result.action === 'create'
      ? t('chat.tools.automationCreated', { title: item?.title ?? '' })
      : result.action === 'delete'
        ? t('chat.tools.automationDeleted', { title: item?.title ?? '' })
        : result.message;

  return (
    <ToolLayout
      {...props}
      icon={<ScrapbookIcon fallback={CalendarClock} name="schedule" />}
      kindLabel={t('chat.tools.automation')}
      primaryText={primaryText}
      renderer="automation"
      renderContent={() => (
        <div className="chat-tool-automation">
          {phrase != null && (
            <p className="chat-tool-automation-schedule">
              <ScrapbookIcon name="schedule" fallback={CalendarClock} aria-hidden="true" />
              {nextRun ? `${phrase} · ${t('chat.automations.nextRun', { when: nextRun })}` : phrase}
            </p>
          )}
          <p className="chat-tool-note">{result?.message ?? ''}</p>
        </div>
      )}
    />
  );
}
