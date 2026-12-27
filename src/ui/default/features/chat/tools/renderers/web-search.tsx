import { builtinToolInput } from '../types';
import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import type { WebSearchResult } from '../../../../../../shared/contracts/tools/web-search';
import { SearchSources } from '../../search-sources';

function Details({ view, sessionId, getToolResult }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const [result, setResult] = useState<WebSearchResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (view.status !== 'succeeded') return;
    let current = true;
    setFailed(false);
    void getToolResult({ sessionId: sessionId, executionId: view.executionId })
      .then((value) => {
        if (!current) return;
        if (value?.type === 'web-search') setResult(value);
        else setFailed(true);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [getToolResult, sessionId, view.executionId, view.status, revision]);
  if (view.status !== 'succeeded')
    return (
      <>
        <ToolInput label={t('chat.tools.parameters')} input={view.input} rawText={view.inputText} />
        <ToolOutput
          label={t('chat.tools.error')}
          errorText={
            view.errorCode ? t('webSearch.searchFailed', { code: view.errorCode }) : undefined
          }
        />
      </>
    );
  if (failed)
    return (
      <button type="button" className="chat-tool-retry" onClick={() => setRevision((v) => v + 1)}>
        {t('chat.tools.retry')}
      </button>
    );
  if (!result)
    return (
      <p className="chat-tool-note" role="status">
        {t('chat.tools.loading')}
      </p>
    );
  return (
    <>
      <p className="chat-tool-note">{result.providerName}</p>
      {result.truncated && <p className="chat-tool-note">{t('webSearch.truncated')}</p>}
      {result.sources.length ? (
        <SearchSources sources={result.sources} />
      ) : (
        <p className="chat-tool-note">{t('webSearch.noResults')}</p>
      )}
    </>
  );
}
export function WebSearchRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const rawInput = builtinToolInput(props.view);
  const input = rawInput && 'query' in rawInput ? rawInput : undefined;
  const result = props.view.result?.type === 'web-search' ? props.view.result : undefined;
  return (
    <ToolLayout
      {...props}
      renderer="web-search"
      icon={<ScrapbookIcon fallback={Search} name="web-search" />}
      kindLabel={t('webSearch.title')}
      primaryText={input?.query ?? t('chat.tools.waitingInput')}
      title={input?.query}
      secondaryText={
        result ? (
          <span>{t('webSearch.resultCount', { count: result.sourceCount })}</span>
        ) : undefined
      }
      renderContent={() => <Details {...props} />}
    />
  );
}
