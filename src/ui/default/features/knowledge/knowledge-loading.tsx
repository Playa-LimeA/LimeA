import { useTranslation } from 'react-i18next';

export function KnowledgeLoading() {
  const { t } = useTranslation('shell');
  return (
    <div className="knowledge-loading" role="status" aria-label={t('knowledge.loading')}>
      {[0, 1, 2].map((row) => (
        <div className="knowledge-loading-row" key={row} aria-hidden="true">
          <span />
          <div>
            <span />
            <span className="knowledge-loading-line-secondary" />
          </div>
        </div>
      ))}
    </div>
  );
}
