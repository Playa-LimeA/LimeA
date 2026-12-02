import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { CodeXml, ExternalLink, ImageIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CodeBlockCopyButton } from 'streamdown';
import type { OutputView } from '../../../../shared/contracts/output-view';
import { SiteIcon } from '../site-icon';
import './output-view.css';

function Thumbnail({ url, alt }: { url: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <span className="chat-output-thumbnail" role="img" aria-label={alt}>
      <ImageIcon aria-hidden="true" />
    </span>
  ) : (
    <img
      className="chat-output-thumbnail"
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

function Source({ source }: { source?: { label: string; url: string } | undefined }) {
  return source ? (
    <a className="chat-output-source" href={source.url} target="_blank" rel="noreferrer">
      <SiteIcon url={source.url} />
      {source.label}
      <ExternalLink aria-hidden="true" size={12} />
    </a>
  ) : null;
}

export function OutputViewContent({
  view,
  code,
  renderLocalThumbnail,
}: {
  view: OutputView;
  code: string;
  renderLocalThumbnail?: ((path: string, alt: string) => ReactNode) | undefined;
}) {
  const { t, i18n } = useTranslation('shell');
  const titleId = useId();
  const formatValue = (value: number) =>
    new Intl.NumberFormat(i18n.language, {
      maximumSignificantDigits: 21,
      notation: value !== 0 && (value < 0.0001 || value >= 1e12) ? 'scientific' : 'standard',
    }).format(value);
  const shade = (index: number) => `${100 - (index * 50) / Math.max(1, view.items.length - 1)}%`;
  const total =
    view.type === 'distribution' ? view.items.reduce((sum, item) => sum + item.value, 0) : 0;
  return (
    <section
      className="chat-output-view"
      data-output-view={view.type}
      data-not-typeset
      aria-labelledby={titleId}
    >
      <h3 id={titleId}>{view.title}</h3>
      {view.type === 'image-list' && (
        <ul className="chat-output-images">
          {view.items.map((item, index) => (
            <li key={index}>
              {item.image && 'path' in item.image ? (
                <span className="chat-output-thumbnail" key={item.image.path}>
                  {renderLocalThumbnail?.(item.image.path, item.image.alt) ?? (
                    <span
                      role="img"
                      aria-label={`${item.image.alt} · ${t('files.image.unavailable')}`}
                    >
                      <ImageIcon aria-hidden="true" />
                    </span>
                  )}
                </span>
              ) : item.image ? (
                <Thumbnail key={item.image.url} {...item.image} />
              ) : (
                <span className="chat-output-thumbnail" aria-hidden="true">
                  <ImageIcon />
                </span>
              )}
              <div className="chat-output-description">
                <h4>{item.title}</h4>
                <p>{item.description}</p>
                <Source source={item.source} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {view.type === 'timeline' && (
        <ol className="chat-output-timeline">
          {view.items.map((item, index) => (
            <li key={index}>
              <span className="chat-output-milestone">{item.label}</span>
              <div className="chat-output-description">
                <h4>{item.title}</h4>
                <p>{item.description}</p>
                <Source source={item.source} />
              </div>
            </li>
          ))}
        </ol>
      )}
      {view.type === 'distribution' && (
        <>
          <div className="chat-output-total">
            <span>{t('chat.outputView.total')}</span>
            <strong>{formatValue(total)}</strong>
            <span>{view.unit}</span>
          </div>
          {total > 0 && (
            <div className="chat-output-bar" aria-hidden="true">
              {view.items.map(
                (item, index) =>
                  item.value > 0 && (
                    <span
                      key={index}
                      style={
                        {
                          flexGrow: item.value / total,
                          '--view-shade': shade(index),
                        } as CSSProperties
                      }
                    />
                  ),
              )}
            </div>
          )}
          <ul className="chat-output-values">
            {view.items.map((item, index) => (
              <li key={index}>
                <span className="chat-output-value-label">
                  <i aria-hidden="true" style={{ '--view-shade': shade(index) } as CSSProperties} />
                  {item.label}
                </span>
                <span className="chat-output-value">
                  {formatValue(item.value)} {view.unit}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {view.caption && <p className="chat-output-caption">{view.caption}</p>}
      <details className="chat-output-data">
        <summary>
          <CodeXml aria-hidden="true" size={14} />
          {t('chat.outputView.data')}
        </summary>
        <div className="chat-output-data-body">
          <CodeBlockCopyButton
            className="chat-code-block-button"
            code={code}
            aria-label={t('chat.copyCode')}
            title={t('chat.copyCode')}
          />
          <pre>
            <code>{code}</code>
          </pre>
        </div>
      </details>
    </section>
  );
}
