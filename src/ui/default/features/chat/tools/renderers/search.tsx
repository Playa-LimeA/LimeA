import { builtinToolInput } from '../types';
import { useEffect, useState } from 'react';
import { FolderSearch, SearchCode } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import {
  SEARCH_ERROR_CODES,
  type SearchResult,
} from '../../../../../../shared/contracts/tools/search';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { FileIcon } from '../../../../components/file-icon';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

function SearchDetails({ view, sessionId, getToolResult }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (view.status !== 'succeeded') return;
    let active = true;
    void getToolResult({ sessionId, executionId: view.executionId })
      .then((value) => {
        if (!active) return;
        if (value?.type === 'glob' || value?.type === 'grep') {
          setResult(value);
          setError(false);
        } else setError(true);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [getToolResult, sessionId, view.executionId, view.status, attempt]);
  const code = view.errorCode;
  const errorText = code
    ? SEARCH_ERROR_CODES.includes(code as (typeof SEARCH_ERROR_CODES)[number])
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
  if (!result)
    return (
      <p className="chat-tool-note" role="status">
        {t('chat.tools.loading')}
      </p>
    );
  return (
    <>
      {result.truncated && (
        <p className="chat-tool-note">
          {t(result.scanComplete ? 'chat.tools.searchTruncated' : 'chat.tools.searchIncomplete')}
        </p>
      )}
      <div
        className="chat-search-results"
        role="region"
        aria-label={t('chat.tools.result')}
        tabIndex={0}
      >
        {result.files.length === 0 && (result.type !== 'grep' || result.entries.length === 0) && (
          <p className="chat-tool-note">
            {t(result.scanComplete ? 'chat.tools.searchEmpty' : 'chat.tools.searchIncompleteEmpty')}
          </p>
        )}
        {result.files.map((path) => (
          <div className="chat-search-file" key={path}>
            <FileIcon path={path} size="var(--ui-icon-sm)" />
            <code title={path}>{path}</code>
          </div>
        ))}
        {result.type === 'grep' &&
          result.entries.map((entry, index) => (
            <div
              className="chat-search-entry"
              key={index}
              data-context={entry.isContext || undefined}
            >
              <div className="chat-search-file">
                <FileIcon path={entry.path} size="var(--ui-icon-sm)" />
                <code title={entry.path}>
                  {entry.path}
                  {entry.lineNumber === undefined ? '' : `:${entry.lineNumber}`}
                </code>
                {entry.count !== undefined && (
                  <span className="chat-tool-range">
                    {t('chat.tools.searchCount', { count: entry.count })}
                  </span>
                )}
              </div>
              {entry.text !== undefined && <pre>{entry.text}</pre>}
            </div>
          ))}
      </div>
    </>
  );
}
export function SearchRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const rawInput = builtinToolInput(props.view);
  const input = rawInput && 'pattern' in rawInput ? rawInput : undefined;
  const result = props.view.result;
  const summary =
    result?.type === 'glob'
      ? t('chat.tools.searchFiles', { count: result.matchedFiles })
      : result?.type === 'grep'
        ? t('chat.tools.searchCount', { count: result.observedMatches })
        : '';
  return (
    <ToolLayout
      {...props}
      renderer="search"
      icon={
        props.view.name === 'Glob' ? (
          <ScrapbookIcon fallback={FolderSearch} name="find-file" />
        ) : (
          <ScrapbookIcon fallback={SearchCode} name="search-content" />
        )
      }
      kindLabel={t(props.view.name === 'Glob' ? 'chat.tools.glob' : 'chat.tools.grep')}
      primaryText={input?.pattern ?? t('chat.tools.waitingInput')}
      secondaryText={summary ? <span>{summary}</span> : undefined}
      title={input?.pattern}
      renderContent={() => <SearchDetails {...props} />}
    />
  );
}
