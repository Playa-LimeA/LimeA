import { useTranslation } from 'react-i18next';
import type { PluginUsage } from '../../../../shared/contracts/usage-stats';
import { InstalledPluginIcon } from './installed-plugin-icon';

export function FavoritePlugins({ plugins }: { plugins: PluginUsage[] }) {
  const { t } = useTranslation('shell');
  const title = t('settings.profilePage.favoritePlugins');
  return (
    <section className="profile-plugins" aria-label={title}>
      <h2>{title}</h2>
      <ol>
        {plugins.map((plugin) => (
          <li key={plugin.namespace}>
            <InstalledPluginIcon
              className="profile-plugin-icon"
              label={plugin.name ?? t('settings.profilePage.unknownPlugin')}
              url={plugin.iconUrl}
            />
          </li>
        ))}
      </ol>
    </section>
  );
}
