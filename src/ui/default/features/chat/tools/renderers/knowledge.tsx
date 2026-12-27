import { useEffect, useState } from 'react';
import { BookOpenText } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { ToolResult } from '../../../../../../shared/contracts/tools/tool';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

function KnowledgeDetails({ view, sessionId, getToolResult }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const [result, setResult] = useState<ToolResult | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (view.status !== 'succeeded') return;
    let current = true;
    void getToolResult({ sessionId, executionId: view.executionId })
      .then((value) => {
        if (current) {
          setResult(value);
          setFailed(value?.type !== 'knowledge');
        }
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [view.executionId, view.status, sessionId, getToolResult]);
  return (
    <>
      <ToolInput label={t('chat.tools.parameters')} input={view.input} rawText={view.inputText} />
      {view.status === 'succeeded' && !result && !failed && (
        <p role="status">{t('knowledge.loading')}</p>
      )}
      <ToolOutput
        label={t('chat.tools.result')}
        output={
          result?.type === 'knowledge' ? (
            <>
              <p>{result.summary}</p>
              {result.content && <pre tabIndex={0}>{result.content}</pre>}
              {result.data !== undefined && (
                <pre tabIndex={0}>{JSON.stringify(result.data, null, 2)}</pre>
              )}
            </>
          ) : undefined
        }
        errorText={failed || view.errorCode ? t('knowledge.failed') : undefined}
      />
    </>
  );
}

export function KnowledgeRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const result = props.view.result?.type === 'knowledge' ? props.view.result : undefined;
  return (
    <ToolLayout
      {...props}
      icon={<ScrapbookIcon fallback={BookOpenText} name="knowledge" />}
      renderer="knowledge"
      kindLabel={t('settings.knowledgeBase')}
      primaryText={result?.summary ?? props.view.name}
      renderContent={() => <KnowledgeDetails {...props} />}
    />
  );
}
