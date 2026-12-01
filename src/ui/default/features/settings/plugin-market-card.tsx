import { useTranslation } from 'react-i18next';
import type { PluginMarketApi, PluginMarketItem } from '../../../../shared/contracts/plugin-market';
import { PluginMarketIcon } from './plugin-market-icon';
import { PluginTierBadge } from './plugin-tier-badge';

/** 卡片只展示区分插件所需的信息；作者、权限等放在详情页。 */
export function PluginMarketCard({
  item,
  services,
  showCategory,
  action,
  onOpen,
}: {
  item: PluginMarketItem;
  services: Pick<PluginMarketApi, 'getPluginMarketIcon'>;
  showCategory: boolean;
  action: React.ReactNode;
  onOpen: () => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <article className="plugin-market-card" data-installed={Boolean(item.installedVersion)}>
      <button
        type="button"
        className="plugin-market-summary"
        onClick={onOpen}
        aria-label={t('pluginMarket.details', { name: item.name })}
      >
        <PluginMarketIcon key={item.sha256} item={item} services={services} />
        <span className="plugin-market-summary-copy">
          <span className="plugin-market-title">
            <strong>{item.name}</strong>
            {/* 官方插件是常态，只为社区插件标出来源。 */}
            {item.tier === 'community' && <PluginTierBadge tier={item.tier} />}
          </span>
          <small>
            {showCategory && `${t(`pluginMarket.${item.category}`)} · `}v{item.version}
          </small>
        </span>
      </button>
      <p>{item.description}</p>
      <footer>
        <span>
          {item.updateAvailable &&
            item.installedVersion &&
            t('pluginMarket.versionChange', { from: item.installedVersion, to: item.version })}
        </span>
        {action}
      </footer>
    </article>
  );
}
