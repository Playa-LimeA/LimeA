import { useLayoutEffect, useRef, useState } from 'react';
import { Collapsible } from 'radix-ui';
import { Check, ChevronDown, Circle, CircleDot, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TodoItem } from '../../../../shared/contracts/tools/todo';
import { TextShimmer } from '../../components/ui/text-shimmer';

const PLAN_PREFERENCE_LIMIT = 256;

/**
 * 计划卡片：展示本轮最后一次成功的待办结果。
 * 入场动画只在挂载时仍在运行的消息上播放；刷新、回看或虚拟列表重挂载直接显示终态。
 */
export function ProcessPlanCard({
  messageId,
  items,
  running,
  preferences,
}: {
  messageId: string;
  items: readonly TodoItem[];
  running: boolean;
  preferences: Map<string, boolean>;
}) {
  const { t } = useTranslation('shell');
  const key = 'plan:' + messageId;
  const [open, setOpen] = useState(() => preferences.get(key) ?? true);
  // 挂载时记下当时已有的条目；只有挂载后才出现的条目，或挂载时就在运行的整张卡片，才播放入场。
  const animateOnMount = useRef(running);
  const mountedIds = useRef<ReadonlySet<string>>(new Set(items.map((item) => item.id)));
  const listRef = useRef<HTMLOListElement>(null);
  const activeIndex = items.findIndex((item) => item.state === 'active');
  useLayoutEffect(() => {
    const list = listRef.current;
    const item = list?.children[activeIndex];
    if (!open || !running || !list || !(item instanceof HTMLElement)) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }, [activeIndex, open, running]);
  const remaining = items.filter((item) => item.state !== 'done').length;
  const done = items.length - remaining;
  const title =
    remaining > 0
      ? t('chat.process.planRemaining', { count: remaining })
      : t('chat.process.planDone', { done, total: items.length });

  return (
    <Collapsible.Root
      className="chat-plan"
      data-running={running || undefined}
      open={open}
      onOpenChange={(next) => {
        preferences.delete(key);
        preferences.set(key, next);
        while (preferences.size > PLAN_PREFERENCE_LIMIT)
          preferences.delete(preferences.keys().next().value!);
        setOpen(next);
      }}
    >
      <Collapsible.Trigger
        className="chat-plan-header"
        type="button"
        aria-label={t(open ? 'chat.process.planCollapse' : 'chat.process.planExpand')}
      >
        {running && remaining > 0 ? (
          <LoaderCircle aria-hidden="true" className="chat-plan-header-icon chat-plan-spin" />
        ) : (
          <Check aria-hidden="true" className="chat-plan-header-icon" />
        )}
        <span className="chat-plan-title">{title}</span>
        <ChevronDown aria-hidden="true" className="chat-plan-chevron" />
      </Collapsible.Trigger>
      <Collapsible.Content>
        <ol ref={listRef} className="chat-plan-list" aria-label={t('chat.process.plan')}>
          {items.map((item, index) => {
            const enter = animateOnMount.current || !mountedIds.current.has(item.id);
            const active = item.state === 'active';
            return (
              <li
                className="chat-plan-item"
                data-state={item.state}
                data-enter={enter || undefined}
                key={item.id}
                style={enter ? { animationDelay: `${Math.min(index, 12) * 40}ms` } : undefined}
              >
                <span className="chat-plan-item-icon" aria-hidden="true">
                  {item.state === 'done' ? (
                    <Check />
                  ) : active && running ? (
                    <LoaderCircle className="chat-plan-spin" />
                  ) : active ? (
                    <CircleDot />
                  ) : (
                    <Circle />
                  )}
                </span>
                <TextShimmer className="chat-plan-item-text" active={active && running}>
                  {item.content}
                </TextShimmer>
              </li>
            );
          })}
        </ol>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
