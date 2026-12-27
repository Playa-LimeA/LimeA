import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Collapsible } from 'radix-ui';
import { Brain, ChevronDown } from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { ChatMessagePart } from '../../../../shared/contracts/chat';
import { TextShimmer } from '../../components/ui/text-shimmer';
import { reasoningSummary, setReasoningPreference } from './message-events';

/** 现成 Radix 折叠能力 + LimeA 状态、耗时和阅读偏好；不复制通用折叠逻辑。 */
export function ReasoningPart({
  part,
  isRunning,
  preferences,
}: {
  part: ChatMessagePart;
  isRunning: boolean;
  preferences: Map<string, boolean>;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(() => preferences.get(part.partId) ?? false);
  const [now, setNow] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const streaming = isRunning && part.state === 'streaming';
  const elapsedMs = Math.max(0, (part.endedAt ?? now) - part.startedAt);
  const seconds = Math.max(1, Math.floor(elapsedMs / 1_000));

  useEffect(() => {
    if (!streaming) return;
    const interval = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, [streaming]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [part.text, open]);

  if (!part.text.trim())
    return part.state === 'truncated' ? (
      <div className="chat-part-truncated" data-part-id={part.partId}>
        {t('chat.outputTruncated')}
      </div>
    ) : null;
  const stateKey = part.recoveryExcluded
    ? 'chat.reasoningRetried'
    : part.state === 'cancelled'
      ? 'chat.reasoningCancelled'
      : part.state === 'failed'
        ? 'chat.reasoningFailed'
        : part.state === 'truncated'
          ? 'chat.reasoningTruncated'
          : part.state === 'interrupted'
            ? 'chat.reasoningInterrupted'
            : streaming
              ? 'chat.reasoningReceiving'
              : 'chat.reasoningComplete';

  return (
    <Collapsible.Root
      className="chat-reasoning"
      data-part-id={part.partId}
      data-state={part.state}
      data-active={streaming}
      data-recovery-excluded={part.recoveryExcluded || undefined}
      onOpenChange={(next) => {
        setReasoningPreference(preferences, part.partId, next);
        setOpen(next);
      }}
      open={open}
    >
      <Collapsible.Trigger className="chat-reasoning-trigger" type="button">
        {streaming ? (
          <ScrapbookIcon
            name="reasoning"
            fallback={Brain}
            aria-hidden="true"
            className="chat-reasoning-icon"
          />
        ) : (
          <Brain aria-hidden="true" className="chat-reasoning-icon" />
        )}
        <TextShimmer className="chat-reasoning-label" active={streaming}>
          {t(stateKey)}
        </TextShimmer>
        <span className="chat-reasoning-duration" title={t('chat.reasoningDurationHint')}>
          {t('chat.reasoningDuration', { seconds })}
        </span>
        <ChevronDown aria-hidden="true" className="chat-reasoning-chevron" />
        {!open && streaming && (
          <span className="chat-reasoning-summary" aria-hidden="true">
            {reasoningSummary(part.text)}
          </span>
        )}
      </Collapsible.Trigger>
      <Collapsible.Content className="chat-reasoning-details">
        <div
          aria-label={t('chat.reasoningContent')}
          className="chat-reasoning-content"
          onScroll={() => {
            const element = scrollRef.current;
            if (element)
              follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 24;
          }}
          ref={scrollRef}
          role="region"
          tabIndex={0}
        >
          {part.text}
        </div>
      </Collapsible.Content>
      {part.state === 'truncated' && (
        <div className="chat-part-truncated">{t('chat.outputTruncated')}</div>
      )}
    </Collapsible.Root>
  );
}
