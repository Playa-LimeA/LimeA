import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginUsage } from '../../../../shared/contracts/usage-stats';
import { InstalledPluginIcon } from './installed-plugin-icon';

/** 个人资料只陈列最常用的几个，完整用量在用量统计页查看。 */
const PROFILE_PLUGIN_LIMIT = 8;

export function FavoritePlugins({ plugins }: { plugins: PluginUsage[] }) {
  const { t } = useTranslation('shell');
  const titleId = useId();
  return (
    <section className="profile-section" aria-labelledby={titleId}>
      <h3 className="usage-section-title" id={titleId}>
        {t('settings.profilePage.favoritePlugins')}
      </h3>
      <ol className="profile-plugins">
        {plugins.slice(0, PROFILE_PLUGIN_LIMIT).map((plugin) => {
          const name = plugin.name ?? t('settings.profilePage.unknownPlugin');
          return (
            <li key={plugin.namespace} className="profile-plugin">
              <InstalledPluginIcon
                className="profile-plugin-icon"
                label={name}
                url={plugin.iconUrl}
              />
              <span className="profile-plugin-name" aria-hidden="true">
                {name}
              </span>
              <span className="profile-plugin-calls">
                {t('settings.profilePage.pluginCalls', { count: plugin.calls })}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
