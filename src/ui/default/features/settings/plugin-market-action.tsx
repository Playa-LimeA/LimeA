import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Check, Download, Power, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import type { MarketItemState } from './plugin-market-state';

interface PluginMarketActionProps {
  state: MarketItemState;
  /** 正在处理这个插件；用于切换旋转图标和文案。 */
  working: boolean;
  /** 目录加载中或有其他插件正在处理。 */
  locked: boolean;
  onInstall: () => void;
  onEnable: () => void;
  onManage: () => void;
}

export function PluginMarketAction({
  state,
  working,
  locked,
  onInstall,
  onEnable,
  onManage,
}: PluginMarketActionProps) {
  const { t } = useTranslation('shell');
  const spinner = <RefreshCw className="animate-spin" aria-hidden="true" />;
  switch (state) {
    case 'installed':
      return (
        <span className="plugin-market-installed">
          <Check aria-hidden="true" />
          {t('pluginMarket.installed')}
        </span>
      );
    case 'pending-restart':
      return (
        <Button variant="outline" size="sm" disabled>
          {t('pluginMarket.pendingRestart')}
        </Button>
      );
    case 'incompatible':
      return (
        <Button variant="outline" size="sm" disabled>
          {t('pluginMarket.incompatible')}
        </Button>
      );
    case 'failed':
      return (
        <Button variant="outline" size="sm" onClick={onManage}>
          {t('pluginMarket.manage')}
        </Button>
      );
    case 'disabled':
      return (
        <Button
          variant="outline"
          size="sm"
          disabled={locked}
          onClick={onEnable}
          title={t('pluginMarket.trust')}
        >
          {working ? spinner : <ScrapbookIcon name="power" fallback={Power} />}
          {working ? t('pluginMarket.enabling') : t('pluginMarket.enable')}
        </Button>
      );
    case 'install':
    case 'update':
      return (
        <Button size="sm" disabled={locked} onClick={onInstall}>
          {working ? (
            spinner
          ) : (
            <ScrapbookIcon name="download-file" fallback={Download} aria-hidden="true" />
          )}
          {working
            ? t('pluginMarket.installing')
            : t(state === 'update' ? 'pluginMarket.update' : 'pluginMarket.install')}
        </Button>
      );
  }
}
