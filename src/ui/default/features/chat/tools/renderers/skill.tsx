import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { SkillInput, SkillResult } from '../../../../../../shared/contracts/tools/skill';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

function SkillDetails({ view, sessionId, getToolResult }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const [result, setResult] = useState<SkillResult | null>(null);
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
        if (value?.type === 'skill') setResult(value);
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
  const errorText = view.errorCode ? t('chat.tools.skillFailed') : undefined;
  return (
    <>
      <ToolInput
        label={t('chat.tools.parameters')}
        input={view.input}
        rawText={view.inputText || t('chat.tools.waitingInput')}
      />
      {view.result?.type === 'skill' && view.result.truncated ? (
        <p className="chat-tool-note">{t('chat.tools.skillTruncated')}</p>
      ) : null}
      {loading ? (
        <p className="chat-tool-note" role="status">
          {t('chat.tools.loading')}
        </p>
      ) : null}
      {error ? (
        <button
          className="chat-tool-retry"
          onClick={() => setAttempt((value) => value + 1)}
          type="button"
        >
          {t('chat.tools.retry')}
        </button>
      ) : null}
      <ToolOutput
        label={t(errorText ? 'chat.tools.error' : 'chat.tools.result')}
        errorText={errorText}
        output={
          result ? (
            <pre tabIndex={0} aria-label={t('chat.tools.result')}>
              {result.content || t('chat.tools.skillEmpty')}
            </pre>
          ) : undefined
        }
      />
    </>
  );
}

export function SkillRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const input =
    props.view.input && 'name' in props.view.input ? (props.view.input as SkillInput) : undefined;
  const summary = props.view.result?.type === 'skill' ? props.view.result : undefined;
  const secondary = input?.reference
    ? t('chat.tools.skillReference', { name: input.reference })
    : summary
      ? [
          t('chat.tools.skillReferences', { count: summary.referenceCount }),
          t('chat.tools.skillScripts', { count: summary.scriptCount }),
        ].join(' · ')
      : undefined;
  return (
    <ToolLayout
      {...props}
      renderer="skill"
      icon={<ScrapbookIcon fallback={Sparkles} name="skill" />}
      kindLabel={t('chat.tools.skill')}
      primaryText={input?.name ?? t('chat.tools.waitingInput')}
      secondaryText={secondary}
      title={input?.name}
      renderContent={() => <SkillDetails {...props} />}
    />
  );
}
