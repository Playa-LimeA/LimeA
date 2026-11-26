import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  PositionTemplate,
  PositionTemplateListing,
  PositionTemplateSummary,
} from '../../../../shared/contracts/position-template-market';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';

type CatalogState =
  | { status: 'loading' | 'unpublished' | 'failed' }
  | { status: 'ready'; listing: PositionTemplateListing };

export function CompanyPositionMarket({
  services,
  onBack,
  onUse,
}: {
  services: DesktopApi;
  onBack: () => void;
  onUse: (template: PositionTemplate) => void;
}) {
  const { t } = useTranslation('shell');
  const heading = useRef<HTMLHeadingElement>(null);
  const pending = useRef<PositionTemplateSummary | null>(null);
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState<CatalogState>({ status: 'loading' });
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [failedItem, setFailedItem] = useState<string | null>(null);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    let current = true;
    void services.listPositionTemplates().then(
      (listing) => {
        if (!current) return;
        setCategoryId(null);
        setCatalog(listing ? { status: 'ready', listing } : { status: 'unpublished' });
      },
      () => {
        if (current) setCatalog({ status: 'failed' });
      },
    );
    return () => {
      current = false;
      pending.current = null;
    };
  }, [revision, services]);

  function reload() {
    setFailedItem(null);
    setCatalog({ status: 'loading' });
    setRevision((value) => value + 1);
  }

  async function apply(item: PositionTemplateSummary) {
    if (pending.current) return;
    pending.current = item;
    setDownloading(item.id);
    setFailedItem(null);
    try {
      const template = await services.readPositionTemplate({ id: item.id, sha256: item.sha256 });
      if (pending.current === item) onUse(template);
    } catch {
      if (pending.current === item) setFailedItem(item.id);
    } finally {
      if (pending.current === item) {
        pending.current = null;
        setDownloading(null);
      }
    }
  }

  const visibleItems =
    catalog.status === 'ready'
      ? catalog.listing.items.filter(
          (item) => categoryId === null || item.categoryId === categoryId,
        )
      : [];

  return (
    <>
      <Button
        type="button"
        className="company-settings-back"
        variant="ghost"
        size="sm"
        onClick={() => {
          pending.current = null;
          onBack();
        }}
      >
        <ArrowLeft aria-hidden="true" />
        {t('chat.team.positionMarket.back')}
      </Button>
      <header className="settings-page-header">
        <h1 ref={heading} tabIndex={-1}>
          {t('chat.team.positionMarket.title')}
        </h1>
      </header>
      {catalog.status === 'loading' && (
        <div role="status">
          <span className="sr-only">{t('chat.team.positionMarket.loading')}</span>
          <ul className="settings-preference-group company-settings-list" aria-hidden="true">
            {[0, 1, 2].map((index) => (
              <li key={index} className="company-position-market-row">
                <div className="company-position-market-summary">
                  <Skeleton className="h-4 w-24 max-w-full" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
                <Skeleton className="h-control-sm w-24" />
              </li>
            ))}
          </ul>
        </div>
      )}
      {(catalog.status === 'failed' || catalog.status === 'unpublished') && (
        <div className="company-position-market-feedback">
          <p className="company-settings-empty" role="status">
            {t(
              catalog.status === 'failed'
                ? 'chat.team.positionMarket.failed'
                : 'chat.team.positionMarket.unpublished',
            )}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={reload}>
            {t('chat.team.positionMarket.refresh')}
          </Button>
        </div>
      )}
      {catalog.status === 'ready' && catalog.listing.categories.length > 0 && (
        <div
          className="mb-3 flex flex-wrap gap-2"
          role="group"
          aria-label={t('chat.team.positionMarket.categoryFilters')}
        >
          {[
            { id: null, name: t('chat.team.positionMarket.all') },
            ...catalog.listing.categories,
          ].map(({ id, name }) => (
            <Button
              key={id ?? ''}
              type="button"
              size="sm"
              variant={categoryId === id ? 'secondary' : 'ghost'}
              aria-pressed={categoryId === id}
              disabled={downloading !== null}
              onClick={() => setCategoryId(id)}
            >
              {name}
            </Button>
          ))}
        </div>
      )}
      {catalog.status === 'ready' &&
        (visibleItems.length ? (
          <ul className="settings-preference-group company-settings-list">
            {visibleItems.map((item) => (
              <li className="company-position-market-row" key={item.id}>
                <div className="company-position-market-summary">
                  <h2>{item.name}</h2>
                  <p>{item.description}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={downloading !== null}
                  aria-label={
                    downloading === item.id
                      ? t('chat.team.positionMarket.downloading')
                      : t('chat.team.positionMarket.useNamed', { name: item.name })
                  }
                  onClick={() => void apply(item)}
                >
                  {t(
                    downloading === item.id
                      ? 'chat.team.positionMarket.downloading'
                      : 'chat.team.positionMarket.use',
                  )}
                </Button>
                {failedItem === item.id && (
                  <div className="company-position-market-feedback company-position-market-error">
                    <p className="team-company-error" role="alert">
                      {t('chat.team.positionMarket.downloadFailed')}
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={downloading !== null}
                      onClick={reload}
                    >
                      {t('chat.team.positionMarket.refresh')}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="company-settings-empty">{t('chat.team.positionMarket.empty')}</p>
        ))}
    </>
  );
}
