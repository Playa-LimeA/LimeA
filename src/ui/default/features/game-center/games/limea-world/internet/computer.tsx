import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { computerFrame } from '../../../../../../../shared/games/limea-world/computer';
import { useWords } from '../panels';
import { useBrowser, type Page, type PublicWorld } from './browser';
import { Market } from './market';

// 只复制应用样式。电脑没有独立的应用入口，也不需要读取宿主设置。
function prepareDesktop(popup: Window) {
  popup.opener = null;
  // 清空名字，后续点击都由主进程恢复已有窗口，避免同名导航重载当前网页。
  popup.name = '';
  const target = popup.document;
  for (const sheet of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    const copy = sheet.cloneNode(true);
    if (copy instanceof HTMLLinkElement && sheet instanceof HTMLLinkElement) copy.href = sheet.href;
    target.head.append(copy);
  }
  const root = document.documentElement;
  const sync = () => {
    target.documentElement.lang = root.lang;
    target.documentElement.style.cssText = root.style.cssText;
    target.documentElement.dataset.theme = root.dataset.theme;
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(root, { attributeFilter: ['lang', 'style', 'data-theme'] });
  popup.addEventListener('pagehide', () => observer.disconnect(), { once: true });
}

export function useComputer(matchId: string | undefined) {
  const t = useWords();
  const [session, setSession] = useState<{ matchId: string; popup: Window }>();
  const popup = session?.matchId === matchId ? session?.popup : undefined;
  const [failed, setFailed] = useState(false);
  const browser = useBrowser();
  const { canBack, step } = browser;
  useEffect(() => {
    setSession(undefined);
    setFailed(false);
  }, [matchId]);
  useEffect(() => {
    if (!popup) return;
    const closed = () => setSession((active) => (active?.popup === popup ? undefined : active));
    popup.addEventListener('pagehide', closed);
    return () => {
      popup.removeEventListener('pagehide', closed);
      if (!popup.closed) popup.close();
    };
  }, [popup]);
  useEffect(() => {
    if (!popup) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (canBack) step(-1);
      else popup.close();
    };
    popup.addEventListener('keydown', onKey);
    return () => popup.removeEventListener('keydown', onKey);
  }, [popup, canBack, step]);

  function open(start?: Page) {
    if (!matchId) return;
    setFailed(false);
    let created: Window | null = null;
    try {
      created = window.open('about:blank', computerFrame, 'popup');
      if (created && !created.closed) {
        prepareDesktop(created);
        browser.reset(start);
        setSession({ matchId, popup: created });
      } else if (popup && !popup.closed) {
        // 已有窗口会被唤回。普通点击保留站点，新闻入口直接前往相应文章。
        if (start) browser.go(start);
      } else {
        setFailed(true);
      }
    } catch {
      created?.close();
      setFailed(true);
    }
  }
  function desktop(world: PublicWorld) {
    if (!popup || popup.closed) return null;
    return createPortal(
      <div className="lw" data-computer="">
        <title>{t('market') + ' · ' + world.company}</title>
        <Market browser={browser} world={world} />
      </div>,
      popup.document.body,
    );
  }
  return { open, desktop, isOpen: !!popup, failed, dismiss: () => setFailed(false) };
}
