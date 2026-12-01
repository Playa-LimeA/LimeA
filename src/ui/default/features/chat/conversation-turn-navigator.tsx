import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { HoverCard } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import { activeConversationTurn, conversationTurns } from './turn-navigation';

interface ConversationTurnNavigatorProps {
  messages: readonly ChatMessage[];
  isRunning: boolean;
  standard?: boolean;
  scrollElementRef: RefObject<HTMLDivElement | null>;
  getVisibleMessages: () => readonly { index: number; start: number; size: number }[];
  onJump: (messageId: string) => void;
}

/** 参考 ZCode 的轮次刻度交互；分页与消息所有权仍归 LimeA 的现有列表。 */
export const ConversationTurnNavigator = memo(function ConversationTurnNavigator({
  messages,
  isRunning,
  standard = false,
  scrollElementRef,
  getVisibleMessages,
  onJump,
}: ConversationTurnNavigatorProps) {
  const { t } = useTranslation('shell');
  const turns = useMemo(() => conversationTurns(messages, standard), [messages, standard]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const rail = useVirtualizer({
    count: turns.length,
    getScrollElement: () => railRef.current,
    estimateSize: () => 10,
    getItemKey: (index) => turns[index]!.messageId,
    overscan: 6,
    directDomUpdates: true,
  });
  const activeIndex = turns.findIndex((turn) => turn.messageId === activeId);

  useEffect(() => {
    const element = scrollElementRef.current;
    if (!element || turns.length < 2) return;
    let frame: number | null = null;
    const sync = () => {
      frame = null;
      const next = activeConversationTurn(turns, getVisibleMessages(), element.scrollTop);
      setActiveId((current) => (current === next ? current : next));
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(sync);
    };
    // 滚动只更新小导航；测高和侧栏拖动不在整个消息树里逐帧维护滚动状态。
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    element.addEventListener('scroll', schedule, { passive: true });
    schedule();
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', schedule);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [getVisibleMessages, scrollElementRef, turns]);

  useEffect(() => {
    if (activeIndex >= 0) rail.scrollToIndex(activeIndex, { align: 'auto' });
  }, [activeIndex, rail]);

  if (turns.length < 2) return null;
  const interactionIndex = turns.findIndex((turn) => turn.messageId === (hoveredId ?? focusedId));

  return (
    <nav aria-label={t('chat.turnNavigation.label')} className="chat-turn-nav">
      <div
        className="chat-turn-rail"
        onScroll={() => {
          // 虚拟刻度卸载后不保留打开标识，滚回来不能凭旧焦点重新弹卡片。
          setPreviewId(null);
          setHoveredId(null);
          setFocusedId(null);
        }}
        ref={railRef}
      >
        <div className="chat-turn-space" ref={rail.containerRef}>
          {rail.getVirtualItems().map((item) => {
            const turn = turns[item.index]!;
            const distance = interactionIndex < 0 ? -1 : Math.abs(item.index - interactionIndex);
            const tone =
              distance === 0 ? 'focus' : distance === 1 ? 'near' : distance === 2 ? 'mid' : 'idle';
            return (
              <div
                className="chat-turn-row"
                data-index={item.index}
                key={turn.messageId}
                ref={rail.measureElement}
              >
                <HoverCard.Root
                  open={previewId === turn.messageId}
                  onOpenChange={(open) => {
                    if (open && hoveredId !== turn.messageId && focusedId !== turn.messageId)
                      return;
                    setPreviewId((current) =>
                      open ? turn.messageId : current === turn.messageId ? null : current,
                    );
                  }}
                  openDelay={120}
                  closeDelay={80}
                >
                  <HoverCard.Trigger asChild>
                    <button
                      aria-current={turn.messageId === activeId ? 'location' : undefined}
                      aria-label={t('chat.turnNavigation.jump', {
                        question: turn.userPreview || t('chat.turnNavigation.emptyUser'),
                      })}
                      className="chat-turn-tick"
                      data-message-id={turn.messageId}
                      data-running={(isRunning && turn.isRunning) || undefined}
                      data-tone={tone}
                      onBlur={() => setFocusedId(null)}
                      onClick={() => onJump(turn.messageId)}
                      onFocus={() => {
                        setFocusedId(turn.messageId);
                        setHoveredId(null);
                      }}
                      onPointerEnter={() => setHoveredId(turn.messageId)}
                      onPointerLeave={() => setHoveredId(null)}
                      type="button"
                    >
                      <span aria-hidden="true" />
                    </button>
                  </HoverCard.Trigger>
                  <HoverCard.Portal>
                    <HoverCard.Content
                      data-message-id={turn.messageId}
                      align="start"
                      side="right"
                      sideOffset={8}
                      collisionPadding={16}
                      className="chat-turn-preview"
                    >
                      <p className="chat-turn-preview-user">
                        {turn.userPreview || t('chat.turnNavigation.emptyUser')}
                      </p>
                      <p className="chat-turn-preview-assistant">
                        {turn.assistantPreview ||
                          t(
                            isRunning && turn.isRunning
                              ? 'chat.turnNavigation.running'
                              : 'chat.turnNavigation.emptyAssistant',
                          )}
                      </p>
                    </HoverCard.Content>
                  </HoverCard.Portal>
                </HoverCard.Root>
              </div>
            );
          })}
        </div>
      </div>
    </nav>
  );
});
