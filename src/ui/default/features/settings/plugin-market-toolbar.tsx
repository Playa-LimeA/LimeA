import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { pluginMarketCategories } from '../../../../shared/contracts/plugin-market';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import type { MarketTab } from './plugin-market-state';

const tabs: MarketTab[] = ['all', 'installed', 'updates'];

/** 安装状态和分类分两层筛选，可以组合使用。 */
export function PluginMarketToolbar({
  query,
  tab,
  category,
  updates,
  onQueryChange,
  onTabChange,
  onCategoryChange,
}: {
  query: string;
  tab: MarketTab;
  category: string;
  updates: number;
  onQueryChange: (query: string) => void;
  onTabChange: (tab: MarketTab) => void;
  onCategoryChange: (category: string) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <div className="plugin-market-toolbar">
      <div className="plugin-market-search">
        <ScrapbookIcon name="search-content" fallback={Search} />
        <Input
          type="search"
          aria-label={t('pluginMarket.search')}
          placeholder={t('pluginMarket.search')}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </div>
      <div className="plugin-market-tabs" role="group" aria-label={t('pluginMarket.installState')}>
        {tabs.map((value) => (
          <Button
            key={value}
            size="sm"
            variant="ghost"
            aria-pressed={tab === value}
            className="plugin-market-tab"
            onClick={() => onTabChange(value)}
          >
            {t(`pluginMarket.${value}`)}
            {value === 'updates' && updates > 0 && (
              <span className="plugin-market-count">{updates}</span>
            )}
          </Button>
        ))}
      </div>
      <div className="plugin-market-filters" role="group" aria-label={t('pluginMarket.categories')}>
        {(['all', ...pluginMarketCategories] as const).map((value) => (
          <Button
            key={value}
            size="xs"
            variant={category === value ? 'secondary' : 'ghost'}
            aria-pressed={category === value}
            onClick={() => onCategoryChange(value)}
          >
            {t(value === 'all' ? 'pluginMarket.allCategories' : `pluginMarket.${value}`)}
          </Button>
        ))}
      </div>
    </div>
  );
}
