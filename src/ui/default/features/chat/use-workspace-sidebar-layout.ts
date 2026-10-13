import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

const STORAGE_KEY = 'limea:workspace-sidebar:v1';
const LEGACY_LAYOUT_KEY = 'react-resizable-panels:limea-shell-v2:sidebar:main';
const LEGACY_EXPANDED_KEY = 'react-resizable-panels:limea-shell-expanded-v1:sidebar:main';
const DEFAULT_WIDTH_RATIO = 0.17;
const MIN_WIDTH_PX = 180;
const MAIN_MIN_WIDTH_PX = 540;
const MAX_WIDTH_RATIO = 0.28;
const COLLAPSE_THRESHOLD_PX = 72;
const KEYBOARD_STEP_PX = 16;

interface SidebarLayout {
  widthPx: number;
  collapsed: boolean;
}

interface ResizeSession {
  pointerId: number;
  containerWidth: number;
  startLayout: SidebarLayout;
  startWidth: number;
  startX: number;
  pendingX: number;
  frame: number | null;
}

function readInitialLayout(): { layout: SidebarLayout | null; ratio: number; collapsed: boolean } {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as SidebarLayout | null;
    if (
      saved &&
      Number.isFinite(saved.widthPx) &&
      saved.widthPx > 0 &&
      typeof saved.collapsed === 'boolean'
    )
      return { layout: saved, ratio: DEFAULT_WIDTH_RATIO, collapsed: saved.collapsed };

    const legacy = JSON.parse(localStorage.getItem(LEGACY_LAYOUT_KEY) ?? 'null') as {
      sidebar?: number;
    } | null;
    const expanded = JSON.parse(localStorage.getItem(LEGACY_EXPANDED_KEY) ?? 'null') as {
      sidebar?: number;
    } | null;
    const percentage = legacy?.sidebar || expanded?.sidebar;
    return {
      layout: null,
      ratio:
        typeof percentage === 'number' && Number.isFinite(percentage) && percentage > 0
          ? percentage / 100
          : DEFAULT_WIDTH_RATIO,
      collapsed: legacy?.sidebar === 0,
    };
  } catch {
    return { layout: null, ratio: DEFAULT_WIDTH_RATIO, collapsed: false };
  }
}

function persistLayout(layout: SidebarLayout): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // 布局存储不可用时保留当前交互，不中断拖动。
  }
}

function maxWidth(containerWidth: number): number {
  return Math.max(
    0,
    Math.min(containerWidth * MAX_WIDTH_RATIO, containerWidth - MAIN_MIN_WIDTH_PX),
  );
}

function clampWidth(width: number, containerWidth: number): number {
  const maximum = maxWidth(containerWidth);
  return Math.max(Math.min(MIN_WIDTH_PX, maximum), Math.min(width, maximum));
}

export function useWorkspaceSidebarLayout() {
  const [initial] = useState(readInitialLayout);
  const [layout, setLayout] = useState<SidebarLayout>(
    initial.layout ?? { widthPx: 0, collapsed: initial.collapsed },
  );
  const liveLayout = useRef(layout);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const separatorRef = useRef<HTMLDivElement | null>(null);
  const resizeSession = useRef<ResizeSession | null>(null);

  useLayoutEffect(() => {
    if (initial.layout || !containerRef.current) return;
    // 旧百分比只在首次挂载转换一次。此后窗口缩放由浏览器布局处理，不写组件状态。
    const width = containerRef.current.clientWidth;
    const migrated = {
      widthPx: clampWidth(width * initial.ratio, width),
      collapsed: initial.collapsed,
    };
    liveLayout.current = migrated;
    setLayout(migrated);
    persistLayout(migrated);
  }, [initial]);

  const applyLayout = useCallback((next: SidebarLayout) => {
    const container = containerRef.current;
    const panel = panelRef.current;
    if (!container || !panel) return;
    liveLayout.current = next;
    // 变量只放在左栏，避免每次移动都让整个聊天子树继承变化的样式变量。
    panel.style.setProperty('--workspace-sidebar-width', `${next.widthPx}px`);
    if (container.dataset.sidebarCollapsed !== String(next.collapsed)) {
      container.dataset.sidebarCollapsed = String(next.collapsed);
      panel.setAttribute('aria-hidden', String(next.collapsed));
      panel.inert = next.collapsed;
    }
    separatorRef.current?.setAttribute('aria-valuenow', String(next.collapsed ? 0 : next.widthPx));
  }, []);

  const resolveLayout = useCallback((width: number, containerWidth: number): SidebarLayout => {
    return width < COLLAPSE_THRESHOLD_PX
      ? { ...liveLayout.current, collapsed: true }
      : { widthPx: clampWidth(width, containerWidth), collapsed: false };
  }, []);

  const commitLayout = useCallback((next: SidebarLayout, persist: boolean) => {
    setLayout((current) =>
      current.widthPx === next.widthPx && current.collapsed === next.collapsed ? current : next,
    );
    if (persist) persistLayout(next);
  }, []);

  const toggleSidebar = useCallback(() => {
    const next = { ...liveLayout.current, collapsed: !liveLayout.current.collapsed };
    applyLayout(next);
    commitLayout(next, true);
  }, [applyLayout, commitLayout]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const container = containerRef.current;
    const panel = panelRef.current;
    if (!container || !panel || event.button !== 0 || resizeSession.current) return;
    event.preventDefault();
    // 先一次性读取几何尺寸；移动路径不再交替读写布局。
    resizeSession.current = {
      pointerId: event.pointerId,
      containerWidth: container.clientWidth,
      startLayout: liveLayout.current,
      startWidth: panel.getBoundingClientRect().width,
      startX: event.clientX,
      pendingX: event.clientX,
      frame: null,
    };
    container.dataset.sidebarResizing = 'true';
    document.body.dataset.sidebarResizing = 'true';
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const session = resizeSession.current;
      if (!session || event.pointerId !== session.pointerId) return;
      event.preventDefault();
      session.pendingX = event.clientX;
      if (session.frame !== null) return;
      session.frame = window.requestAnimationFrame(() => {
        session.frame = null;
        applyLayout(
          resolveLayout(
            session.startWidth + session.pendingX - session.startX,
            session.containerWidth,
          ),
        );
      });
    },
    [applyLayout, resolveLayout],
  );

  const finishResize = useCallback(
    (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
      const session = resizeSession.current;
      if (!session || event.pointerId !== session.pointerId) return;
      resizeSession.current = null;
      if (session.frame !== null) window.cancelAnimationFrame(session.frame);
      const next = cancelled
        ? session.startLayout
        : resolveLayout(
            session.startWidth + event.clientX - session.startX,
            session.containerWidth,
          );
      applyLayout(next);
      containerRef.current?.removeAttribute('data-sidebar-resizing');
      document.body.removeAttribute('data-sidebar-resizing');
      commitLayout(next, !cancelled);
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
    },
    [applyLayout, commitLayout, resolveLayout],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      const panel = panelRef.current;
      if (!container || !panel) return;
      const width = panel.getBoundingClientRect().width;
      let requested: number;
      if (event.key === 'ArrowLeft') requested = width - KEYBOARD_STEP_PX;
      else if (event.key === 'ArrowRight')
        requested = width === 0 ? MIN_WIDTH_PX : width + KEYBOARD_STEP_PX;
      else if (event.key === 'Home') requested = MIN_WIDTH_PX;
      else if (event.key === 'End') requested = maxWidth(container.clientWidth);
      else return;
      event.preventDefault();
      const next = resolveLayout(requested, container.clientWidth);
      applyLayout(next);
      commitLayout(next, true);
    },
    [applyLayout, commitLayout, resolveLayout],
  );

  useEffect(
    () => () => {
      const session = resizeSession.current;
      if (session?.frame !== null && session?.frame !== undefined)
        window.cancelAnimationFrame(session.frame);
      document.body.removeAttribute('data-sidebar-resizing');
    },
    [],
  );

  return {
    collapsed: layout.collapsed,
    containerRef,
    panelRef,
    panelStyle: {
      '--workspace-sidebar-width':
        layout.widthPx > 0 ? `${layout.widthPx}px` : `${initial.ratio * 100}%`,
    } as CSSProperties,
    toggleSidebar,
    separatorProps: {
      ref: separatorRef,
      role: 'separator',
      tabIndex: 0,
      'aria-orientation': 'vertical' as const,
      'aria-valuemin': 0,
      'aria-valuemax': maxWidth(window.innerWidth),
      'aria-valuenow': layout.collapsed ? 0 : layout.widthPx,
      onKeyDown,
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => finishResize(event),
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => finishResize(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => finishResize(event, true),
    },
  };
}
