import { BadgeCheck, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginTier } from '../../../../shared/contracts/plugin-common';

export function PluginTierBadge({ tier }: { tier?: PluginTier | undefined }) {
  const { t } = useTranslation('shell');
  if (!tier) return null;
  return (
    <span className="plugin-tier-badge" data-tier={tier}>
      {tier === 'official' ? <BadgeCheck aria-hidden="true" /> : <Users aria-hidden="true" />}
      {t(`pluginMarket.${tier}`)}
    </span>
  );
}
