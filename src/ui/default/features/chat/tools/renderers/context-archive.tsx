import { useEffect, useState } from 'react';
import { Archive } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { ContextArchiveResult } from '../../../../../../shared/contracts/tools/context-archive';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

function ContextArchiveDetails({ view, sessionId, getToolResult }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const [loaded, setLoaded] = useState<{
    sessionId: string;
    executionId: string;
    result: ContextArchiveResult | null;
  } | null>(null);
  useEffect(() => {
    if (view.status !== 'succeeded') return;
    let current = true;
    void getToolResult({ sessionId, executionId: view.executionId })
      .then((result) => {
        if (current)
          setLoaded({
            sessionId,
            executionId: view.executionId,
            result: result?.type === 'context-archive' ? result : null,
          });
      })
      .catch(() => {
        if (current) setLoaded({ sessionId, executionId: view.executionId, result: null });
      });
    return () => {
      current = false;
    };
  }, [sessionId, view.executionId, view.status, getToolResult]);
  // A reused row must never display a prior session's asynchronous result.
  const active =
    loaded?.sessionId === sessionId && loaded.executionId === view.executionId ? loaded : null;
  const failed = active !== null && active.result === null;
  return (
    <>
      <ToolInput label={t('chat.tools.parameters')} input={view.input} rawText={view.inputText} />
      {view.status === 'succeeded' && !active && <p role="status">{t('contextArchive.loading')}</p>}
      <ToolOutput
        label={t('chat.tools.result')}
        output={active?.result ?? undefined}
        errorText={
          view.errorMessage ?? (view.errorCode || failed ? t('contextArchive.failed') : undefined)
        }
      />
    </>
  );
}

export function ContextArchiveRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const result = props.view.result?.type === 'context-archive' ? props.view.result : undefined;
  return (
    <ToolLayout
      {...props}
      icon={<ScrapbookIcon fallback={Archive} name="compact-context" />}
      renderer="context-archive"
      kindLabel={t('contextArchive.title')}
      primaryText={result?.summary ?? t('contextArchive.reading')}
      renderContent={() => <ContextArchiveDetails {...props} />}
    />
  );
}
