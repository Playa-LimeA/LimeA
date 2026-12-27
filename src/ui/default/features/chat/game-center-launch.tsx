import { useEffect, useRef, useState } from 'react';
import { Gamepad2 } from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { Button } from '../../components/ui/button';

const ERROR_VISIBLE_MS = 3200;

/** 侧栏里的游戏中心入口：打开独立窗口，不切换主窗口视图，因此没有选中态。 */
export function GameCenterLaunch({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const open = (): void => {
    if (opening) return;
    setOpening(true);
    setFailed(false);
    clearTimeout(timer.current);
    void services
      .openGameCenter()
      .catch(() => {
        setFailed(true);
        timer.current = setTimeout(() => setFailed(false), ERROR_VISIBLE_MS);
      })
      .finally(() => setOpening(false));
  };

  return (
    <>
      <Button
        aria-busy={opening || undefined}
        className="sidebar-action sidebar-game-center"
        onClick={open}
        title={t('gameCenter.launchHint')}
        variant="ghost"
        size="sm"
      >
        <ScrapbookIcon name="game-center" fallback={Gamepad2} aria-hidden="true" />
        <span>{t('gameCenter.launch')}</span>
      </Button>
      {failed && (
        <p className="sidebar-action-error" role="alert">
          {t('gameCenter.launchFailed')}
        </p>
      )}
    </>
  );
}
