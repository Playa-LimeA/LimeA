import { builtinToolInput } from '../types';
import { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import {
  WEB_FETCH_ERROR_CODES,
  type WebFetchResult,
} from '../../../../../../shared/contracts/tools/web-fetch';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

function WebFetchDetails({ view, sessionId, getToolResult }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const [result, setResult] = useState<WebFetchResult | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (view.status !== 'succeeded') return;
    let active = true;
    setLoading(true);
    setError(false);
    void getToolResult({ sessionId, executionId: view.executionId })
      .then((value) => {
        if (!active) return;
        if (value?.type === 'web-fetch') setResult(value);
        else setError(true);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [getToolResult, sessionId, view.executionId, view.status, attempt]);

  const code = view.errorCode;
  const errorText = code
    ? WEB_FETCH_ERROR_CODES.includes(code as (typeof WEB_FETCH_ERROR_CODES)[number])
      ? t(`chat.tools.errors.${code}` as never)
      : t('chat.tools.genericFailure')
    : undefined;
  if (view.status !== 'succeeded')
    return (
      <>
        <ToolInput label={t('chat.tools.parameters')} input={view.input} rawText={view.inputText} />
        <ToolOutput label={t('chat.tools.error')} errorText={errorText} />
      </>
    );
  if (error)
    return (
      <button
        className="chat-tool-retry"
        type="button"
        onClick={() => setAttempt((value) => value + 1)}
      >
        {t('chat.tools.retry')}
      </button>
    );
  if (loading || !result)
    return (
      <p className="chat-tool-note" role="status">
        {t('chat.tools.loading')}
      </p>
    );

  return (
    <>
      {result.bodyTruncated && (
        <p className="chat-tool-note">{t('chat.tools.webFetchBodyTruncated')}</p>
      )}
      {result.redirectBlocked && result.redirectUrl && (
        <p className="chat-tool-note">
          {t('chat.tools.webFetchRedirectBlocked')} <code>{result.redirectUrl}</code>
        </p>
      )}
      <ToolOutput
        label={`${t('chat.tools.result')} · ${t('chat.tools.webFetchStatus', { status: result.status })}`}
        output={
          <>
            {result.title && <strong>{result.title}</strong>}
            <p className="chat-tool-note">
              <code>{result.finalUrl}</code>
              {result.byline ? ` · ${result.byline}` : ''}
            </p>
            {result.excerpt && <p>{result.excerpt}</p>}
            {result.content ? (
              <pre tabIndex={0} aria-label={t('chat.tools.result')}>
                {result.content}
              </pre>
            ) : (
              <p className="chat-tool-note">{t('chat.tools.webFetchEmpty')}</p>
            )}
          </>
        }
      />
    </>
  );
}

export function WebFetchRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const rawInput = builtinToolInput(props.view);
  const input = rawInput && 'url' in rawInput ? rawInput : undefined;
  const result = props.view.result?.type === 'web-fetch' ? props.view.result : undefined;
  return (
    <ToolLayout
      {...props}
      renderer="web-fetch"
      icon={<ScrapbookIcon fallback={Globe} name="web-fetch" />}
      kindLabel={t('chat.tools.webFetch')}
      primaryText={result?.title || input?.url || t('chat.tools.waitingInput')}
      secondaryText={
        result ? (
          <span>{t('chat.tools.webFetchStatus', { status: result.status })}</span>
        ) : undefined
      }
      title={input?.url}
      renderContent={() => <WebFetchDetails {...props} />}
    />
  );
}
