import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { AssistantMarkdown } from '../chat/assistant-markdown';
import './disclaimer-settings-page.css';

const updatedAt = new Date('2026-11-06T00:00:00Z');

export function DisclaimerSettingsPage() {
  const { t, i18n } = useTranslation('shell');
  // 仅按受控译文的二级标题分组，正文格式与链接继续复用现有渲染器。
  const sections = t('disclaimer.body').split(/(?=^## )/m);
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
            {sections.map((content, index) => (
              <div className="settings-preference-group disclaimer-section" key={index}>
                <AssistantMarkdown content={content} externalMedia={false} streaming={false} />
              </div>
            ))}
          </Suspense>
        </article>
      </div>
    </section>
  );
}
