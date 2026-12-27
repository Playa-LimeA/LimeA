import { builtinToolInput } from '../types';
import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { ReadResult } from '../../../../../../shared/contracts/tools/read';
import { READ_ERROR_CODES } from '../../../../../../shared/contracts/tools/read';
import { FileIcon } from '../../../../components/file-icon';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

function ReadDetails({ view, sessionId, getToolResult }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const [result, setResult] = useState<ReadResult | null>(null);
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
        if (value?.type === 'text') setResult(value);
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
  }, [sessionId, getToolResult, view.executionId, view.status, attempt]);
  const errorText = view.errorCode
    ? READ_ERROR_CODES.includes(view.errorCode as (typeof READ_ERROR_CODES)[number])
      ? t(`chat.tools.errors.${view.errorCode as (typeof READ_ERROR_CODES)[number]}`)
      : t('chat.tools.failed')
    : undefined;
  return (
    <>
      <ToolInput
        label={t('chat.tools.parameters')}
        input={view.input}
        rawText={view.inputText || t('chat.tools.waitingInput')}
      />
      {view.result?.type === 'text' && view.result.truncated && (
        <p className="chat-tool-note">
          {t('chat.tools.more', { line: view.result.nextOffset ?? view.result.endLine + 1 })}
        </p>
      )}
      {loading && (
        <p className="chat-tool-note" role="status">
          {t('chat.tools.loading')}
        </p>
      )}
      {error && (
        <button
          className="chat-tool-retry"
          onClick={() => setAttempt((value) => value + 1)}
          type="button"
        >
          {t('chat.tools.retry')}
        </button>
      )}
      <ToolOutput
        label={t(errorText ? 'chat.tools.error' : 'chat.tools.result')}
        errorText={errorText}
        output={
          result ? (
            <pre tabIndex={0} aria-label={t('chat.tools.result')}>
              {result.content || t('chat.tools.empty')}
            </pre>
          ) : undefined
        }
      />
    </>
  );
}

export function ReadRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const rawInput = builtinToolInput(props.view);
  const input = rawInput && 'file_path' in rawInput ? rawInput : undefined;
  const path = (input?.file_path ?? '').replace(/\\/g, '/');
  const separator = path.lastIndexOf('/');
  const name = path.slice(separator + 1);
  const directory = separator >= 0 ? path.slice(0, separator + 1) : '';
  const range = props.view.result?.type === 'text' ? props.view.result : undefined;
  const hasRange = range && range.endLine >= range.startLine;
  return (
    <ToolLayout
      {...props}
      renderer="read"
      icon={<ScrapbookIcon fallback={Search} name="read-file" />}
      kindLabel={t('chat.tools.read')}
      primaryText={
        name ? (
          <>
            <FileIcon path={path} size="var(--ui-icon-sm)" />
            <span>{name}</span>
          </>
        ) : (
          t('chat.tools.waitingInput')
        )
      }
      secondaryText={
        directory || hasRange ? (
          <>
            {directory && <span className="chat-tool-directory">{directory}</span>}
            {hasRange && (
              <span className="chat-tool-range">
                {t('chat.tools.range', { start: range.startLine, end: range.endLine })}
              </span>
            )}
          </>
        ) : undefined
      }
      title={input?.file_path}
      renderContent={() => <ReadDetails {...props} />}
    />
  );
}
