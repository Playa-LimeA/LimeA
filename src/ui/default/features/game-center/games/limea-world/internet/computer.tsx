import { worldStyle } from '../pack-styles';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { computerFrame } from '../../../../../../../shared/games/limea-world/computer';
import { WindowControlButtons } from '../../../../../components/window-controls';
import { useWords } from '../panels';
import type { AssetItem, AssetLibrary } from './asset-library';
import { AssetManager } from './asset-manager';
import { useBrowser, type Page, type PublicWorld } from './browser';
import { Market } from './market';
import type { CommerceDesk } from './commerce-desk';
import { ProjectFolders, type Directory, type FolderEntry } from './project-folders';

function ComputerButtons({ popup }: { popup: Window }) {
  // 事件处理在游戏中心执行。关闭指向弹窗本身，避免触发游戏中心的窗口操作。
  const controls = window.limeaWorldComputer;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => controls?.onMaximizedChange(setMaximized), [controls]);
  if (!controls) return null;
  return (
    <WindowControlButtons
      isMaximized={maximized}
      onMinimize={() => controls.minimize()}
      onToggleMaximize={() => controls.toggleMaximize()}
      onClose={() => popup.close()}
    />
  );
}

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
  // 本地目录只记录层级和项目编号，不进入浏览器历史、地址栏或公开搜索。
  const [directory, setDirectory] = useState<Directory | 'assets'>(null);
  const browser = useBrowser();
  const { canBack, step } = browser;
  useEffect(() => {
    setSession(undefined);
    setDirectory(null);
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
      if (directory === 'assets') return;
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (directory !== null) setDirectory(directory === 'root' ? null : 'root');
      else if (canBack) step(-1);
      else popup.close();
    };
    popup.addEventListener('keydown', onKey);
    return () => popup.removeEventListener('keydown', onKey);
  }, [popup, canBack, step, directory]);

  function open(start?: Page | 'assets') {
    if (!matchId) return;
    setFailed(false);
    let created: Window | null = null;
    try {
      created = window.open('about:blank', computerFrame, 'popup');
      if (created && !created.closed) {
        prepareDesktop(created);
        setDirectory(start === 'assets' ? 'assets' : null);
        browser.reset(start === 'assets' ? undefined : start);
        setSession({ matchId, popup: created });
      } else if (popup && !popup.closed) {
        // 已有窗口会被唤回。普通点击保留站点，新闻入口直接前往相应文章。
        if (start === 'assets') setDirectory('assets');
        else if (start) {
          setDirectory(null);
          browser.go(start);
        }
      } else {
        setFailed(true);
      }
    } catch {
      created?.close();
      setFailed(true);
    }
  }
  function desktop(
    world: PublicWorld,
    folders: readonly FolderEntry[],
    library: AssetLibrary,
    onUse?: (item: AssetItem) => void,
    desk?: CommerceDesk,
  ) {
    if (!popup || popup.closed) return null;
    const title = t('market') + ' · ' + world.company;
    return createPortal(
      <div className="lw" style={worldStyle} data-computer="">
        <title>{title}</title>
        {directory === null ? (
          <Market
            matchId={session!.matchId}
            browser={browser}
            world={world}
            desk={desk}
            onProjects={() => setDirectory('root')}
            onAssets={() => setDirectory('assets')}
          >
            <ComputerButtons popup={popup} />
          </Market>
        ) : directory === 'assets' ? (
          <AssetManager
            library={library}
            close={() => setDirectory(null)}
            canUse={!!onUse}
            use={(item) => {
              if (!onUse) return;
              onUse(item);
              popup.close();
              window.focus();
            }}
          >
            <ComputerButtons popup={popup} />
          </AssetManager>
        ) : (
          <ProjectFolders
            entries={folders}
            day={world.day}
            directory={directory}
            navigate={setDirectory}
          >
            <ComputerButtons popup={popup} />
          </ProjectFolders>
        )}
      </div>,
      popup.document.body,
    );
  }
  return { open, desktop, isOpen: !!popup, failed, dismiss: () => setFailed(false) };
}
