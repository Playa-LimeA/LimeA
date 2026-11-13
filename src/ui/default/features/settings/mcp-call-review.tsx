import { useId, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { McpCall, McpRequest, McpView } from '../../../../shared/contracts/mcp';
import { mcpErrorCode, mcpErrorKey } from '../../../../shared/mcp-errors';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Textarea } from '../../components/ui/textarea';

export function McpCallReview({
  calls,
  pending,
  request,
}: {
  calls: McpCall[];
  pending: boolean;
  request(input: McpRequest): Promise<McpView>;
}) {
  const { t, i18n } = useTranslation('shell');
  const id = useId();
  const [resolution, setResolution] = useState<{
    executionId: string;
    expectedRevision: number;
    conclusion: 'applied' | 'not-applied';
    note: string;
  }>();
  const [error, setError] = useState('');
  if (!calls.length) return null;
  return (
    <details className="mcp-review">
      <summary>
        <AlertCircle aria-hidden="true" className="size-icon-md" />
        <span>{t('mcp.reviewSummary', { count: calls.length })}</span>
      </summary>
      <div className="mcp-review-content">
        <p className="mcp-note">{t('mcp.reviewHint')}</p>
        {calls.map((call) => (
          <article className="mcp-review-call" key={call.executionId}>
            <h3>
              {call.snapshot.serverName} / {call.snapshot.toolName}
            </h3>
            <p className="mcp-note">
              {t(`mcp.callStatus.${call.status}`)} ·{' '}
              {new Intl.DateTimeFormat(i18n.resolvedLanguage, {
                dateStyle: 'short',
                timeStyle: 'medium',
              }).format(call.createdAt)}
            </p>
            <p className="mcp-endpoint">{call.snapshot.url}</p>
            <details>
              <summary>{t('mcp.originalRequest')}</summary>
              <pre>{JSON.stringify(call.input, null, 2)}</pre>
            </details>
            {resolution?.executionId === call.executionId ? (
              <form
                className="mcp-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (pending) return;
                  setError('');
                  void request({ action: 'resolve', ...resolution })
                    .then(() => setResolution(undefined))
                    .catch((failure: unknown) => setError(mcpErrorCode(failure)));
                }}
              >
                <label htmlFor={`${id}-conclusion`}>{t('mcp.verifiedOutcome')}</label>
                <Select
                  id={`${id}-conclusion`}
                  disabled={pending || call.status !== 'unknown'}
                  value={resolution.conclusion}
                  options={[
                    { value: 'applied', label: t('mcp.applied') },
                    { value: 'not-applied', label: t('mcp.notApplied') },
                  ]}
                  onValueChange={(conclusion) => setResolution({ ...resolution, conclusion })}
                />
                <label htmlFor={`${id}-notes`}>{t('mcp.reviewNotes')}</label>
                <Textarea
                  id={`${id}-notes`}
                  required
                  maxLength={2000}
                  disabled={pending}
                  value={resolution.note}
                  onChange={(event) => setResolution({ ...resolution, note: event.target.value })}
                />
                {error && (
                  <p role="alert" className="mcp-feedback">
                    {t(mcpErrorKey(error))}
                  </p>
                )}
                <div className="mcp-actions">
                  <Button type="submit" disabled={pending || call.status !== 'unknown'}>
                    {t('mcp.continueReview')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => setResolution(undefined)}
                  >
                    {t('mcp.cancel')}
                  </Button>
                </div>
              </form>
            ) : (
              <Button
                variant="outline"
                disabled={pending || call.status !== 'unknown'}
                onClick={() => {
                  setError('');
                  setResolution({
                    executionId: call.executionId,
                    expectedRevision: call.revision,
                    conclusion: 'applied',
                    note: '',
                  });
                }}
              >
                {t('mcp.reviewOutcome')}
              </Button>
            )}
          </article>
        ))}
      </div>
    </details>
  );
}
