import {
  Component,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import {
  streamingPartKey,
  type StreamingBoundaryStore,
  type StreamingTimelineIdentity,
} from './boundary-store';
import {
  advanceSettledPrefix,
  countRevealedUnits,
  createTimelineState,
  FADE_DURATION_MS,
  reconcileTimeline,
  type ScheduledUnit,
  type TimelineDomUnit,
  type TimelineState,
} from './scheduler';
import './streaming-timeline.css';

type DecoAttrName =
  'data-limea-anim' | 'data-limea-deco-anim' | 'data-limea-deco-border' | 'data-limea-deco-cell';

type AnimationKind =
  'fade' | 'inline-code-bg' | 'marker' | 'blockquote-border' | 'table-border' | 'table-cell-border';

interface DecoRecord {
  startTime: number;
  settled: boolean;
  attr: DecoAttrName;
}

interface ActiveDecoEntry {
  el: HTMLElement;
  record: DecoRecord;
}

const FADE_EASING = 'cubic-bezier(0.22, 0.61, 0.36, 1)';

class StreamingPresentationErrorBoundary extends Component<
  {
    onError: () => void;
    fallback: () => ReactNode;
    children: ReactNode;
  },
  { hasError: boolean }
> {
  override state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    this.props.onError();
  }

  override render(): ReactNode {
    if (this.state.hasError) return this.props.fallback();
    return this.props.children;
  }
}

function isSkippedSubtree(el: Element): boolean {
  return (
    el.hasAttribute('data-limea-view') ||
    el.hasAttribute('data-output-view') ||
    el.classList.contains('chat-output-status') ||
    el.classList.contains('chat-output-fallback')
  );
}

/** 按阅读顺序收集当前 DOM 里的字元与独立展示对象，跳过对象内部子树和 limea-view 卡片。 */
function collectDomUnits(root: HTMLElement): TimelineDomUnit<HTMLElement>[] {
  const units: TimelineDomUnit<HTMLElement>[] = [];
  const visit = (parent: Element): void => {
    for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
      if (isSkippedSubtree(child)) continue;
      const unitAttr = child.getAttribute('data-u');
      if (unitAttr === 'c') {
        units.push({
          el: child as HTMLElement,
          kind: 'char',
          token: child.textContent ?? '',
        });
        continue;
      }
      if (unitAttr === 'o') {
        units.push({
          el: child as HTMLElement,
          kind: 'object',
          token: child.getAttribute('data-ok') ?? 'object',
        });
        continue;
      }
      visit(child);
    }
  };
  visit(root);
  return units;
}

function findFirstUnitElement(container: Element): HTMLElement | null {
  for (let child = container.firstElementChild; child; child = child.nextElementSibling) {
    if (isSkippedSubtree(child)) continue;
    const unitAttr = child.getAttribute('data-u');
    if (unitAttr === 'c' || unitAttr === 'o') return child as HTMLElement;
    const nested = findFirstUnitElement(child);
    if (nested) return nested;
  }
  return null;
}

function readTimelineNow(): number {
  const currentTime =
    typeof document !== 'undefined' && document.timeline
      ? Number(document.timeline.currentTime)
      : Number.NaN;
  return Number.isFinite(currentTime) ? currentTime : performance.now();
}

function keyframesForKind(kind: AnimationKind): Keyframe[] {
  switch (kind) {
    case 'inline-code-bg':
      return [
        { backgroundColor: 'transparent' },
        { backgroundColor: 'color-mix(in oklch, var(--foreground) 9%, transparent)' },
      ];
    case 'marker':
      return [{ color: 'transparent' }, { color: 'currentColor' }];
    case 'blockquote-border':
      return [{ borderLeftColor: 'transparent' }, { borderLeftColor: 'var(--border)' }];
    case 'table-border':
      return [{ borderColor: 'transparent' }, { borderColor: 'var(--border-subtle)' }];
    case 'table-cell-border':
      return [{ borderBottomColor: 'transparent' }, { borderBottomColor: 'var(--border-subtle)' }];
    case 'fade':
    default:
      return [{ opacity: 0 }, { opacity: 1 }];
  }
}

function clearPendingAnimation(
  el: HTMLElement,
  attr: DecoAttrName,
  animations: WeakMap<HTMLElement, Animation>,
  activeAnimations: Set<Animation>,
): void {
  const existing = animations.get(el);
  if (existing) {
    existing.cancel();
    animations.delete(el);
    activeAnimations.delete(existing);
  }
  if (el.hasAttribute(attr)) el.removeAttribute(attr);
}

function applyPendingAnimation(
  el: HTMLElement,
  attr: DecoAttrName,
  kind: AnimationKind,
  startTime: number,
  animations: WeakMap<HTMLElement, Animation>,
  activeAnimations: Set<Animation>,
): void {
  const existing = animations.get(el);
  if (existing) {
    existing.cancel();
    animations.delete(el);
    activeAnimations.delete(existing);
  }
  if (typeof el.animate === 'function') {
    try {
      const animation = el.animate(keyframesForKind(kind), {
        duration: FADE_DURATION_MS,
        easing: FADE_EASING,
        fill: 'both',
        ...(kind === 'marker' ? { pseudoElement: '::marker' } : {}),
      });
      // 直接锚定到 document.timeline 的绝对 startTime：不同帧创建或重建的元素共享同一时钟，零帧漂移。
      animation.startTime = startTime;
      animations.set(el, animation);
      activeAnimations.add(animation);
    } catch {
      /* 不支持对应伪元素或动画时直接保持可见，不阻塞渲染。 */
    }
  }
  el.setAttribute(attr, 'pending');
}

function unlockElement(el: HTMLElement): void {
  if (el.hasAttribute('data-limea-hidden')) el.removeAttribute('data-limea-hidden');
  if (el.inert) el.inert = false;
}

function flushContainerDom(root: HTMLElement): void {
  const animated = root.querySelectorAll<HTMLElement>(
    '[data-limea-anim], [data-limea-deco-anim], [data-limea-deco-border], [data-limea-deco-cell]',
  );
  for (const el of animated) {
    el.removeAttribute('data-limea-anim');
    el.removeAttribute('data-limea-deco-anim');
    el.removeAttribute('data-limea-deco-border');
    el.removeAttribute('data-limea-deco-cell');
    el.style.removeProperty('--limea-delay');
  }
  const hidden = root.querySelectorAll<HTMLElement>('[data-limea-hidden]');
  for (const el of hidden) {
    unlockElement(el);
  }
}

function readReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export interface StreamingMarkdownTimelineProps {
  identity: StreamingTimelineIdentity;
  boundaryStore?: StreamingBoundaryStore | undefined;
  streaming: boolean;
  content: string;
  children: (presentationEnabled: boolean) => ReactNode;
}

/**
 * 位于 Streamdown 之外的流式显示时间表容器：
 * - 在 React 提交后、绘制前对齐 DOM 单元并单调排期；
 * - 动态 key 重建或代码高亮异步就绪时不丢失当前进度；
 * - 展示异常时通过 ErrorBoundary 自动回退为无动效普通渲染，不丢字不留透明节点。
 */
export function StreamingMarkdownTimeline({
  identity,
  boundaryStore,
  streaming,
  content,
  children,
}: StreamingMarkdownTimelineProps) {
  const identityKey = streamingPartKey(identity);
  const containerRef = useRef<HTMLDivElement>(null);
  const [fallbackPlain, setFallbackPlain] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(readReducedMotion);

  const timelineRef = useRef<TimelineState<HTMLElement>>(createTimelineState());
  const animationsRef = useRef<WeakMap<HTMLElement, Animation>>(new WeakMap());
  const activeAnimationsRef = useRef<Set<Animation>>(new Set());
  const decoStateRef = useRef<WeakMap<HTMLElement, DecoRecord>>(new WeakMap());
  const activeDecosRef = useRef<Set<ActiveDecoEntry>>(new Set());
  const gatedRef = useRef<Map<HTMLElement, number>>(new Map());
  const unlockTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const activeKeyRef = useRef<string>(identityKey);

  const latestRef = useRef({
    identity,
    boundaryStore,
    streaming,
    content,
  });
  latestRef.current = { identity, boundaryStore, streaming, content };

  const cancelTimers = (): void => {
    if (unlockTimerRef.current !== null) {
      window.clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = null;
    }
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  const resetAll = (): void => {
    cancelTimers();
    for (const animation of activeAnimationsRef.current) {
      animation.cancel();
    }
    activeAnimationsRef.current.clear();
    animationsRef.current = new WeakMap();
    for (const el of gatedRef.current.keys()) {
      unlockElement(el);
    }
    gatedRef.current.clear();
    activeDecosRef.current.clear();
    decoStateRef.current = new WeakMap();
    timelineRef.current = createTimelineState();
    if (containerRef.current) flushContainerDom(containerRef.current);
  };

  const scheduleUnlockTimer = (): void => {
    if (unlockTimerRef.current !== null) {
      window.clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = null;
    }
    const now = readTimelineNow();
    let earliest: number | null = null;
    for (const [el, revealAt] of gatedRef.current) {
      if (!el.isConnected || revealAt <= now) {
        if (el.isConnected) unlockElement(el);
        gatedRef.current.delete(el);
      } else if (earliest === null || revealAt < earliest) {
        earliest = revealAt;
      }
    }
    if (earliest !== null) {
      const waitMs = Math.max(0, Math.ceil(earliest - now));
      unlockTimerRef.current = window.setTimeout(() => {
        unlockTimerRef.current = null;
        scheduleUnlockTimer();
      }, waitMs);
    }
  };

  const scheduleSettleTimer = (): void => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    const now = readTimelineNow();
    const newlySettled = advanceSettledPrefix(timelineRef.current, now);
    for (const el of newlySettled) {
      if (el.isConnected) {
        clearPendingAnimation(
          el,
          'data-limea-anim',
          animationsRef.current,
          activeAnimationsRef.current,
        );
      }
    }
    let earliestSettle: number | null = null;
    for (
      let i = timelineRef.current.settledPrefixCount;
      i < timelineRef.current.items.length;
      i += 1
    ) {
      const item = timelineRef.current.items[i]!;
      if (!item.settled) {
        const settleAt = item.startTime + FADE_DURATION_MS;
        if (earliestSettle === null || settleAt < earliestSettle) earliestSettle = settleAt;
      }
    }
    for (const entry of activeDecosRef.current) {
      const settleAt = entry.record.startTime + FADE_DURATION_MS;
      if (!entry.el.isConnected) {
        clearPendingAnimation(
          entry.el,
          entry.record.attr,
          animationsRef.current,
          activeAnimationsRef.current,
        );
        activeDecosRef.current.delete(entry);
        continue;
      }
      if (now >= settleAt) {
        entry.record.settled = true;
        clearPendingAnimation(
          entry.el,
          entry.record.attr,
          animationsRef.current,
          activeAnimationsRef.current,
        );
        activeDecosRef.current.delete(entry);
      } else if (earliestSettle === null || settleAt < earliestSettle) {
        earliestSettle = settleAt;
      }
    }
    if (earliestSettle !== null) {
      const waitMs = Math.max(8, Math.ceil(earliestSettle - now) + 4);
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        scheduleSettleTimer();
      }, waitMs);
    }
  };

  // 监听减少动态效果偏好变化；开启时立即显现全部内容。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    setReducedMotion(mq.matches);
    mq.addEventListener('change', onChange);
    return () => {
      mq.removeEventListener('change', onChange);
    };
  }, []);

  // 分块身份切换时重置回退标记。
  useEffect(() => {
    setFallbackPlain(false);
  }, [identityKey]);

  // 卸载时清理定时器与活跃动画；若流式仍在进行（如虚拟列表滚出视口），记录已显现单元数供重挂复用。
  useEffect(() => {
    const gated = gatedRef.current;
    const activeDecos = activeDecosRef.current;
    const activeAnimations = activeAnimationsRef.current;
    return () => {
      const current = latestRef.current;
      if (current.streaming && current.boundaryStore) {
        const revealed = countRevealedUnits(timelineRef.current, readTimelineNow());
        if (revealed > 0) {
          current.boundaryStore.recordUnmount(current.identity, revealed, current.content.length);
        }
      }
      cancelTimers();
      for (const animation of activeAnimations) {
        animation.cancel();
      }
      activeAnimations.clear();
      for (const el of gated.keys()) {
        if (el.isConnected) unlockElement(el);
      }
      gated.clear();
      activeDecos.clear();
    };
  }, []);

  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    if (activeKeyRef.current !== identityKey) {
      activeKeyRef.current = identityKey;
      resetAll();
    }

    if (!streaming || reducedMotion || fallbackPlain) {
      resetAll();
      return;
    }

    const now = readTimelineNow();
    const domUnits = collectDomUnits(root);
    const initialBoundary =
      timelineRef.current.items.length === 0 && !timelineRef.current.boundaryApplied
        ? boundaryStore?.get(identity)
        : undefined;

    const result = reconcileTimeline(timelineRef.current, domUnits, now, {
      initialBoundary,
      content,
    });

    // 1. 仅对新建/重建且未结束淡入的单元启动 WAAPI 绝对时钟动画，绝不触碰未变化旧节点。
    for (const unit of result.toAnimate) {
      applyPendingAnimation(
        unit.el,
        'data-limea-anim',
        'fade',
        unit.startTime,
        animationsRef.current,
        activeAnimationsRef.current,
      );
    }
    for (const settledEl of result.newlySettled) {
      clearPendingAnimation(
        settledEl,
        'data-limea-anim',
        animationsRef.current,
        activeAnimationsRef.current,
      );
    }

    // 2. 同步装饰元素与对应首字，并跳过已经完成淡入的装饰。
    const unitByEl = new Map<HTMLElement, ScheduledUnit<HTMLElement>>();
    for (const item of result.items) {
      unitByEl.set(item.el, item);
    }

    const syncDecoration = (
      el: HTMLElement,
      attr: DecoAttrName,
      kind: AnimationKind,
      anchor: ScheduledUnit<HTMLElement> | undefined,
    ): void => {
      if (!anchor) {
        clearPendingAnimation(el, attr, animationsRef.current, activeAnimationsRef.current);
        return;
      }
      const prev = decoStateRef.current.get(el);
      const isSettled = anchor.settled || now >= anchor.startTime + FADE_DURATION_MS;
      if (prev && prev.startTime === anchor.startTime && prev.attr === attr) {
        if (isSettled && !prev.settled) {
          prev.settled = true;
          clearPendingAnimation(el, attr, animationsRef.current, activeAnimationsRef.current);
        }
        return;
      }
      if (isSettled) {
        clearPendingAnimation(el, attr, animationsRef.current, activeAnimationsRef.current);
        decoStateRef.current.set(el, { startTime: anchor.startTime, settled: true, attr });
        return;
      }
      applyPendingAnimation(
        el,
        attr,
        kind,
        anchor.startTime,
        animationsRef.current,
        activeAnimationsRef.current,
      );
      const record: DecoRecord = { startTime: anchor.startTime, settled: false, attr };
      decoStateRef.current.set(el, record);
      activeDecosRef.current.add({ el, record });
    };

    const gateInteractive = (el: HTMLElement, anchorStartTime: number | undefined): void => {
      if (anchorStartTime !== undefined && anchorStartTime > now) {
        if (el.getAttribute('data-limea-hidden') !== 'true') {
          el.setAttribute('data-limea-hidden', 'true');
        }
        if (!el.inert && !el.contains(document.activeElement)) {
          el.inert = true;
        }
        gatedRef.current.set(el, anchorStartTime);
      } else {
        if (gatedRef.current.has(el) || el.hasAttribute('data-limea-hidden') || el.inert) {
          unlockElement(el);
          gatedRef.current.delete(el);
        }
      }
    };

    const decoElements = root.querySelectorAll<HTMLElement>('[data-limea-deco]');
    for (const decoEl of decoElements) {
      if (isSkippedSubtree(decoEl)) continue;
      const decoKind = decoEl.getAttribute('data-limea-deco');
      if (decoKind === 'inline-code') {
        const prev = decoStateRef.current.get(decoEl);
        const iconEl = decoEl.querySelector<HTMLElement>(
          ':scope > img, :scope > svg, :scope > .file-icon-fallback',
        );
        if (prev?.settled && (!iconEl || decoStateRef.current.get(iconEl)?.settled)) continue;
        const firstUnit = findFirstUnitElement(decoEl);
        const anchor = firstUnit ? unitByEl.get(firstUnit) : undefined;
        syncDecoration(decoEl, 'data-limea-deco-anim', 'inline-code-bg', anchor);
        if (iconEl) {
          syncDecoration(iconEl, 'data-limea-anim', 'fade', anchor);
        }
        continue;
      }
      if (decoKind === 'link') {
        if (decoStateRef.current.get(decoEl)?.settled) continue;
        const link = decoEl.closest('a');
        const firstUnit = link ? findFirstUnitElement(link) : null;
        const anchor = firstUnit ? unitByEl.get(firstUnit) : undefined;
        syncDecoration(decoEl, 'data-limea-deco-anim', 'fade', anchor);
        continue;
      }
      if (decoKind === 'li') {
        if (decoStateRef.current.get(decoEl)?.settled) continue;
        const firstUnit = findFirstUnitElement(decoEl);
        const anchor = firstUnit ? unitByEl.get(firstUnit) : undefined;
        syncDecoration(decoEl, 'data-limea-deco-anim', 'marker', anchor);
        continue;
      }
      if (decoKind === 'blockquote') {
        if (decoStateRef.current.get(decoEl)?.settled) continue;
        const firstUnit = findFirstUnitElement(decoEl);
        const anchor = firstUnit ? unitByEl.get(firstUnit) : undefined;
        syncDecoration(decoEl, 'data-limea-deco-anim', 'blockquote-border', anchor);
        continue;
      }
      if (decoKind === 'table') {
        const tableFirstUnit = findFirstUnitElement(decoEl);
        const tableAnchor = tableFirstUnit ? unitByEl.get(tableFirstUnit) : undefined;
        const wrapper = decoEl.closest<HTMLElement>('[data-streamdown="table-wrapper"]');
        if (wrapper) {
          const outerBox = wrapper.lastElementChild;
          if (outerBox instanceof HTMLElement && !decoStateRef.current.get(outerBox)?.settled) {
            syncDecoration(outerBox, 'data-limea-deco-border', 'table-border', tableAnchor);
          }
          if (wrapper.children.length > 1) {
            const toolbar = wrapper.firstElementChild;
            if (toolbar instanceof HTMLElement) {
              gateInteractive(toolbar, tableAnchor?.startTime);
            }
          }
        }
        const rows = decoEl.querySelectorAll<HTMLTableRowElement>('tr');
        for (const row of rows) {
          const cells = row.querySelectorAll<HTMLElement>(':scope > th, :scope > td');
          let needsRowSync = false;
          for (const cell of cells) {
            if (!decoStateRef.current.get(cell)?.settled) {
              needsRowSync = true;
              break;
            }
          }
          if (!needsRowSync) continue;
          const rowFirstUnit = findFirstUnitElement(row);
          const rowAnchor = (rowFirstUnit ? unitByEl.get(rowFirstUnit) : undefined) ?? tableAnchor;
          for (const cell of cells) {
            syncDecoration(cell, 'data-limea-deco-cell', 'table-cell-border', rowAnchor);
          }
        }
      }
    }

    // 3. 交互门控：尚未轮到入场的链接、代码块和图片占位禁用指针与焦点。
    const links = root.querySelectorAll<HTMLElement>('a.chat-inline-link');
    for (const link of links) {
      if (isSkippedSubtree(link)) continue;
      const anchor =
        link.getAttribute('data-u') === 'o'
          ? unitByEl.get(link)
          : (() => {
              const first = findFirstUnitElement(link);
              return first ? unitByEl.get(first) : undefined;
            })();
      gateInteractive(link, anchor?.startTime);
    }

    const atomicInteractives = root.querySelectorAll<HTMLElement>(
      '.chat-code-block[data-u="o"], .chat-stream-image-slot[data-u="o"]',
    );
    for (const el of atomicInteractives) {
      if (isSkippedSubtree(el)) continue;
      const anchor = unitByEl.get(el);
      gateInteractive(el, anchor?.startTime);
    }

    scheduleUnlockTimer();
    scheduleSettleTimer();
  });

  return (
    <div className="chat-stream-timeline" ref={containerRef}>
      <StreamingPresentationErrorBoundary
        key={identityKey}
        onError={() => setFallbackPlain(true)}
        fallback={() => children(false)}
      >
        {children(!fallbackPlain)}
      </StreamingPresentationErrorBoundary>
    </div>
  );
}
