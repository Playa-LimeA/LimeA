import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useMemo } from 'react';
import { Pencil, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { ProfileCover } from '../profile-covers/profile-cover';
import { FavoriteCharacters } from './favorite-characters';
import { FavoritePlugins } from './favorite-plugins';
import { UsageHeatmap } from './usage-heatmap';
import { formatTokenCompact } from './usage-stats-view-model';
import { useUsageStats, type UsageServices } from './use-usage-stats';
import './profile-settings-page.css';

export function ProfileSettingsPage({
  services,
  nickname,
  avatarUrl,
  onEdit,
}: {
  services: UsageServices & Pick<CharacterLibraryApi, 'getCharacterWorkIcon'>;
  nickname: string;
  avatarUrl: string | null;
  onEdit: () => void;
}) {
  const { t } = useTranslation('shell');
  const { snapshot, loading, failed, refresh } = useUsageStats(services, 'all', {
    includeProfileRankings: true,
  });
  const days = useMemo(
    () =>
      (snapshot?.dailyModelUsage ?? []).map((day) => ({
        iso: day.date,
        tokens: day.models.reduce((sum, model) => sum + model.totalTokens, 0),
      })),
    [snapshot],
  );
  const summary = snapshot?.summary;
  const metrics = summary && [
    { label: t('settings.usage_lifetimeTotal'), value: formatTokenCompact(summary.totalTokens) },
    {
      label: t('settings.profilePage.favoriteModel'),
      value: summary.favoriteModel?.modelId ?? '—',
    },
    {
      label: t('settings.usage_activeDays'),
      value: t('settings.profilePage.days', { count: summary.activeDays }),
    },
    {
      label: t('settings.usage_longestStreak'),
      value: t('settings.profilePage.days', { count: summary.longestStreakDays }),
    },
  ];
  return (
    <section className="settings-page profile-page" aria-label={t('settings.profilePage.title')}>
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.profilePage.title')}</h1>
        </header>
        <div className="profile-card">
          <ProfileCover placement="profile" />
          <div className="profile-card-body">
            <div className="profile-identity-row">
              <span className="profile-card-avatar" aria-hidden="true">
                {avatarUrl ? (
                  <img src={avatarUrl} alt="" />
                ) : nickname.trim() ? (
                  Array.from(nickname.trim())[0]
                ) : (
                  <UserRound strokeWidth={1.6} />
                )}
              </span>
              <Button type="button" size="sm" variant="outline" onClick={onEdit}>
                <ScrapbookIcon name="edit-file" fallback={Pencil} aria-hidden="true" />
                {t('settings.profilePage.edit')}
              </Button>
            </div>
            <h2 className="profile-card-name">
              <bdi>{nickname || t('settings.profileName')}</bdi>
            </h2>
            {failed && (
              <div className="profile-stats-status" role="alert">
                {t('settings.usage_loadFailed')}
                <Button type="button" size="sm" variant="outline" onClick={refresh}>
                  {t('settings.usage_refresh')}
                </Button>
              </div>
            )}
            {loading && !snapshot && (
              <p className="command-setting-note" role="status">
                {t('settings.usage_loading')}
              </p>
            )}
            {metrics && (
              <>
                <dl className="profile-metrics">
                  {metrics.map(({ label, value }) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd title={value}>{value}</dd>
                    </div>
                  ))}
                </dl>
                <UsageHeatmap days={days} />
              </>
            )}
            {snapshot?.favoriteCharacters && snapshot.favoriteCharacters.length > 0 && (
              <FavoriteCharacters characters={snapshot.favoriteCharacters} services={services} />
            )}
            {snapshot?.pluginUsage && snapshot.pluginUsage.length > 0 && (
              <FavoritePlugins plugins={snapshot.pluginUsage} />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
