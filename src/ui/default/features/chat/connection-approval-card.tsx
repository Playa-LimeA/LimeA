import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ApprovalCardMount } from '../../../../shared/contracts/approvals';
import { currentColorScheme } from '../../theme/use-theme';

/** Reserves the inline space; the host owns both the visible content and the decision buttons. */
export function ConnectionApprovalCard({
  services,
  approvalId,
  sessionId,
  group,
}: Pick<ApprovalCardMount, 'approvalId' | 'sessionId' | 'group'> & {
  services: DesktopApi;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  useEffect(() => {
    let alive = true;
    let sending = false;
    const update = async (hide = false) => {
      if (sending && !hide) return;
      const element = container.current;
      const rect = element?.getBoundingClientRect();
      const style = getComputedStyle(document.documentElement);
      const uncovered = Boolean(
        element &&
        rect &&
        element.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        ),
      );
      const visible =
        !hide &&
        alive &&
        uncovered &&
        document.visibilityState === 'visible' &&
        Boolean(
          element &&
          rect &&
          rect.width > 0 &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
        );
      sending = true;
      try {
        const open = await services.mountApprovalCard({
          approvalId,
          sessionId,
          ...(group && { group }),
          visible,
          bounds: {
            x: rect?.x ?? 0,
            y: rect?.y ?? 0,
            width: rect?.width ?? 0,
            height: rect?.height ?? 0,
          },
          dark: currentColorScheme() === 'dark',
          accent: style.getPropertyValue('--primary').trim(),
          language,
        });
        if (alive && open !== undefined) setExpanded(open);
      } catch {
        /* Saved approval remains pending; never approve through the plugin bridge. */
      } finally {
        sending = false;
      }
    };
    const refresh = () => {
      void update();
    };
    const observer = new ResizeObserver(refresh);
    if (container.current) observer.observe(container.current);
    const timer = setInterval(refresh, 400);
    window.addEventListener('scroll', refresh, true);
    window.addEventListener('resize', refresh);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      alive = false;
      clearInterval(timer);
      observer.disconnect();
      window.removeEventListener('scroll', refresh, true);
      window.removeEventListener('resize', refresh);
      document.removeEventListener('visibilitychange', refresh);
      void update(true);
    };
  }, [services, approvalId, sessionId, group, language]);
  return (
    <div
      ref={container}
      className="connection-approval-host"
      role="group"
      aria-label={language === 'en-US' ? 'Plugin access request' : '插件操作申请'}
      style={{ height: expanded ? 'clamp(146px, 38vh, 330px)' : 146, width: '100%', minWidth: 0 }}
    />
  );
}
