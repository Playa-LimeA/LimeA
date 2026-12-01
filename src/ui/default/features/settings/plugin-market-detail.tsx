import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginMarketApi, PluginMarketItem } from '../../../../shared/contracts/plugin-market';
import { Button } from '../../components/ui/button';
import { PluginMarketIcon } from './plugin-market-icon';
import { pluginPermissionLabel } from './plugin-permission-label';
import { PluginTierBadge } from './plugin-tier-badge';
import { parseHostRange, type MarketItemState } from './plugin-market-state';

export function PluginMarketDetail({
  item,
  state,
  services,
  action,
  onBack,
}: {
  item: PluginMarketItem;
  state: MarketItemState;
  services: Pick<PluginMarketApi, 'getPluginMarketIcon'>;
  action: React.ReactNode;
  onBack: () => void;
}) {
  const { t } = useTranslation('shell');
  // 安装、更新和启用都意味着信任插件代码，提示放在操作下方。
  const needsTrust = state === 'install' || state === 'update' || state === 'disabled';
  const range = parseHostRange(item.hostVersion);
  const hostText =
    range.kind === 'between'
      ? t('pluginMarket.hostBetween', range)
      : range.kind === 'atLeast'
        ? t('pluginMarket.hostAtLeast', range)
        : `LimeA ${range.value}`;
  return (
    <>
      <Button variant="ghost" size="sm" className="plugin-market-back" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        {t('pluginMarket.back')}
      </Button>
      <article className="plugin-market-detail" aria-labelledby="plugin-market-detail-title">
        <header className="plugin-market-detail-heading">
          <PluginMarketIcon key={item.sha256} item={item} services={services} />
          <div className="plugin-market-detail-identity">
            <div className="plugin-market-title">
              <h2 id="plugin-market-detail-title">{item.name}</h2>
              <PluginTierBadge tier={item.tier} />
            </div>
            <p>
              {item.author} · v{item.version} · {t(`pluginMarket.${item.category}`)}
            </p>
          </div>
          <div className="plugin-market-detail-action">{action}</div>
        </header>
        {needsTrust && (
          <p className="plugin-market-trust">
            <ShieldAlert aria-hidden="true" />
            {t('pluginMarket.trust')}
          </p>
        )}
        {state === 'incompatible' && (
          <p className="plugin-market-trust" role="note">
            <ShieldAlert aria-hidden="true" />
            {t('pluginMarket.requiresHost', { range: hostText })}
          </p>
        )}
        <div className="plugin-market-detail-body">
          <section aria-labelledby="plugin-market-about">
            <h3 id="plugin-market-about">{t('pluginMarket.about')}</h3>
            <p className="plugin-market-description">{item.description}</p>
          </section>
          <aside className="plugin-market-facts">
            <dl>
              <div>
                <dt>{t('pluginMarket.compatibility')}</dt>
                <dd>{hostText}</dd>
              </div>
              <div>
                <dt>{t('pluginMarket.currentVersion')}</dt>
                <dd>
                  {item.installedVersion
                    ? item.updateAvailable
                      ? t('pluginMarket.versionChange', {
                          from: item.installedVersion,
                          to: item.version,
                        })
                      : `v${item.installedVersion}`
                    : t('pluginMarket.notInstalled')}
                </dd>
              </div>
            </dl>
          </aside>
        </div>
      </article>
      <section
        className="plugin-market-detail plugin-market-permissions-card"
        aria-labelledby="plugin-market-permissions-title"
      >
        <header>
          <h3 id="plugin-market-permissions-title">{t('pluginMarket.permissions')}</h3>
          {item.permissions.length > 0 && <span>{item.permissions.length}</span>}
        </header>
        {item.permissions.length ? (
          <ul className="plugin-market-permissions">
            {item.permissions.map((permission) => (
              <li key={permission}>
                <span>{pluginPermissionLabel(t, permission)}</span>
                <code>{permission}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p className="plugin-market-facts-empty">{t('pluginMarket.noPermissions')}</p>
        )}
      </section>
    </>
  );
}
