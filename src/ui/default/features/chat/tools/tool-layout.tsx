import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Collapsible } from 'radix-ui';
import { ChevronRight } from 'lucide-react';
import { ScrapbookIcon } from '../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import { TextShimmer } from '../../../components/ui/text-shimmer';
import type { ToolRendererProps } from './types';
import { CommandNavigationContext } from './command-view-context';

export const TOOL_PREFERENCE_LIMIT = 256;

interface ToolLayoutProps {
  partId: string;
  view: ToolRendererProps['view'];
  preferences: Map<string, boolean>;
  icon: ReactNode;
  kindLabel: string;
  primaryText: ReactNode;
  changeSummary?: ReactNode;
  secondaryText?: ReactNode;
  title?: string | undefined;
  accessibleName?: string | undefined;
  renderer: string;
  navigationExecutionId?: string | undefined;
  navigationSessionId?: string | undefined;
  renderContent: () => ReactNode;
}

/** 参考 ZCode 的摘要分层，折叠、图标及耗时在此统一；执行状态完全来自后台。 */
export function ToolLayout({
  partId,
  view,
  preferences,
  icon,
  kindLabel,
  primaryText,
  changeSummary,
  secondaryText,
  title,
  accessibleName,
  renderer,
  navigationExecutionId,
  navigationSessionId,
  renderContent,
}: ToolLayoutProps) {
  const { t } = useTranslation('shell');
  const navigation = useContext(CommandNavigationContext);
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = Boolean(
    navigation &&
    navigation.partId === partId &&
    navigation.executionId === navigationExecutionId &&
    navigation.sessionId === navigationSessionId,
  );
  const [open, setOpen] = useState(() => preferences.get(view.executionId) ?? false);
  useEffect(() => {
    if (!selected) return;
    preferences.set(view.executionId, true);
    while (preferences.size > TOOL_PREFERENCE_LIMIT)
      preferences.delete(preferences.keys().next().value!);
    setOpen(true);
  }, [selected, navigation?.requestId, preferences, view.executionId]);
  useEffect(() => {
    if (!selected || !open || !navigation) return;
    const frame = requestAnimationFrame(() => {
      trigger.current?.scrollIntoView({ block: 'nearest' });
      trigger.current?.focus({ preventScroll: true });
      navigation.complete();
    });
    return () => cancelAnimationFrame(frame);
  }, [selected, open, navigation]);
  const [now, setNow] = useState(() => Date.now());
  const active =
    !view.approvalPending &&
    !view.questionPending &&
    (view.status === 'input-streaming' || view.status === 'running');
  useEffect(() => {
    if (view.status !== 'running' || view.startedAt === null) return;
    const interval = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, [view.startedAt, view.status]);
  const elapsed =
    view.startedAt === null ? null : Math.max(0, (view.finishedAt ?? now) - view.startedAt);
  const duration =
    elapsed === null
      ? null
      : elapsed < 1_000
        ? t('chat.tools.durationShort')
        : t('chat.tools.duration', { seconds: Math.floor(elapsed / 1_000) });

  return (
    <Collapsible.Root
      className="chat-tool"
      data-part-id={partId}
      data-status={view.status}
      data-active={active}
      data-renderer={renderer}
      open={open}
      onOpenChange={(next) => {
        // 跟随虚拟列表卸载仍保留手工选择，缓存有界，运行完成不覆盖选择。
        preferences.delete(view.executionId);
        preferences.set(view.executionId, next);
        while (preferences.size > TOOL_PREFERENCE_LIMIT)
          preferences.delete(preferences.keys().next().value!);
        setOpen(next);
      }}
    >
      <Collapsible.Trigger
        ref={trigger}
        data-execution-id={navigationExecutionId}
        className="chat-tool-trigger"
        aria-label={t(open ? 'chat.tools.collapse' : 'chat.tools.expand', {
          name: accessibleName ?? (title ? `${view.name} ${title}` : view.name),
        })}
        aria-describedby={[
          'tool-status-' + partId,
          ...(changeSummary ? ['tool-changes-' + partId] : []),
        ].join(' ')}
        title={title}
        type="button"
      >
        <span className="chat-tool-icon" aria-hidden="true">
          {view.approvalPending && renderer !== 'plugin' ? (
            <ScrapbookIcon name="approval">{icon}</ScrapbookIcon>
          ) : (
            icon
          )}
        </span>
        <TextShimmer className="chat-tool-kind" active={active}>
          {kindLabel}
        </TextShimmer>
        <span className="chat-tool-name">
          {typeof primaryText === 'string' ? <span>{primaryText}</span> : primaryText}
        </span>
        {changeSummary && (
          <span className="chat-tool-line-changes" id={'tool-changes-' + partId}>
            {changeSummary}
          </span>
        )}
        {secondaryText && <span className="chat-tool-secondary">{secondaryText}</span>}
        <span
          id={`tool-status-${partId}`}
          className={view.status === 'succeeded' ? 'sr-only' : 'chat-tool-status'}
          aria-live="polite"
        >
          {view.questionPending
            ? t('ask.pending')
            : view.approvalPending
              ? t('chat.tools.awaitingApproval')
              : t(`chat.tools.status_${view.status}`)}
        </span>
        {duration && (
          <span className="chat-tool-duration" title={t('chat.tools.durationHint')}>
            {duration}
          </span>
        )}
        <ChevronRight aria-hidden="true" className="chat-tool-chevron" />
      </Collapsible.Trigger>
      <Collapsible.Content>
        {open && <div className="chat-tool-details">{renderContent()}</div>}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
