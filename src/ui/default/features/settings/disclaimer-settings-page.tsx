import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { AssistantMarkdown } from '../chat/assistant-markdown';
import './disclaimer-settings-page.css';

const updatedAt = new Date('2026-11-06T00:00:00Z');

export function DisclaimerSettingsPage() {
  const { t, i18n } = useTranslation('shell');
  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(updatedAt);

  return (
    <section
      aria-labelledby="disclaimer-title"
      className="settings-page disclaimer-page"
      tabIndex={0}
    >
      <div className="settings-page-content disclaimer-page-content">
        <header className="settings-page-header">
          <h1 id="disclaimer-title">{t('disclaimer.title')}</h1>
          <p>{t('disclaimer.description')}</p>
          <p>
            <time dateTime="2026-11-06">{t('disclaimer.updatedAt', { date })}</time>
          </p>
        </header>
        <article
          aria-labelledby="disclaimer-title"
          className="chat-assistant-content disclaimer-content"
        >
          <Suspense fallback={<p role="status">{t('disclaimer.loading')}</p>}>
            <AssistantMarkdown
              content={t('disclaimer.body')}
              externalMedia={false}
              streaming={false}
            />
          </Suspense>
        </article>
      </div>
    </section>
  );
}
