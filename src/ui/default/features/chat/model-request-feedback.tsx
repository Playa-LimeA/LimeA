import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from 'radix-ui';
import { Check, Copy, LoaderCircle, X } from 'lucide-react';
import type { ChatApi } from '../../../../shared/contracts/chat';
import type {
  ModelAttempt,
  ModelAttemptSummary,
  ModelRetryState,
} from '../../../../shared/contracts/model-attempts';
import { Button } from '../../components/ui/button';
import { ChatNotice } from './chat-notice';

export type RequestDetailsIdentity = { sessionId: string; runId: string };
type RequestServices = Pick<ChatApi, 'listModelAttempts' | 'getModelAttempt'>;

export function isActiveModelRetry(state: ModelRetryState | null | undefined): boolean {
  return state?.state === 'waiting' || (state?.state === 'requesting' && state.attempt > 1);
}

export function modelRequestLabel(
  state: ModelRetryState,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (isActiveModelRetry(state))
    return t(
      state.category === 'rate-limit'
        ? 'chat.modelRequest.retryRateLimit'
        : 'chat.modelRequest.retrying',
      {
        attempt: state.state === 'waiting' ? state.attempt : state.attempt - 1,
        max: state.maxAttempts - 1,
      },
    );
  if (state.stopReason === 'output-committed') return t('chat.modelRequest.partial');
  if (state.stopReason === 'wait-budget') return t('chat.modelRequest.waitBudget');
  if (state.state === 'interrupted') return t('chat.modelRequest.interrupted');
  if (state.state === 'timeout') return t('chat.modelRequest.timeout');
  if (state.state === 'cancelled') return t('chat.modelRequest.states.cancelled');
  if (state.state === 'completed') return t('chat.modelRequest.completed');
  return t(`chat.modelRequest.categories.${state.category ?? 'unknown'}`);
}

function diagnosticText(attempts: ModelAttemptSummary[], detail: ModelAttempt | null): string {
  const lines = attempts.map((item) =>
    [
      `step=${item.stepOrdinal + 1} attempt=${item.attempt}/${item.maxAttempts ?? 3} status=${item.status}`,
      `time=${new Date(item.startedAt).toISOString()} durationMs=${item.finishedAt == null ? 'pending' : item.finishedAt - item.startedAt}`,
      `provider=${item.providerId} model=${item.modelId} protocol=${item.protocol}`,
      `http=${item.response.statusCode ?? 'no response'} request=${item.response.requestId ?? '-'} reason=${item.failure?.category ?? '-'} retryable=${item.failure?.retryable ?? false}`,
      `maxOutputTokens=${item.maxOutputTokens ?? '-'} finishReason=${item.finishReason ?? '-'} rawFinishReason=${item.rawFinishReason ?? '-'}`,
      `bodySource=${item.response.bodySource ?? 'unknown'} causeType=${item.failure?.causeType ?? '-'} causeCode=${item.failure?.causeCode ?? '-'}`,
    ].join('\n'),
  );
  if (detail)
    lines.push(
      `selectedAttempt=${detail.attemptId}\n${detail.response.body ?? (detail.response.bodyClearedAt ? '[response body cleared]' : '[no response body]')}`,
    );
  return lines.join('\n\n');
}

function useDiagnosticCopy(identity: string) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setCopied(false);
    setFailed(false);
    return () => {
      generation.current = current + 1;
      if (reset.current) clearTimeout(reset.current);
    };
  }, [identity]);
  return {
    copied,
    failed,
    fail: () => setFailed(true),
    copy: async (text: string) => {
      const current = generation.current;
      try {
        await navigator.clipboard.writeText(text);
        if (current !== generation.current) return;
        setFailed(false);
        setCopied(true);
        if (reset.current) clearTimeout(reset.current);
        reset.current = setTimeout(() => setCopied(false), 1600);
      } catch {
        if (current === generation.current) setFailed(true);
      }
    },
  };
}

export function ModelRequestNotice({
  services,
  state,
  sessionId,
  onOpen,
}: {
  services: RequestServices;
  state: ModelRetryState | null;
  sessionId: string | null;
  onOpen: (identity: RequestDetailsIdentity) => void;
}) {
  const { t } = useTranslation('shell');
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const diagnostic = useDiagnosticCopy(`${sessionId}/${state?.runId}`);
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setCopying(false);
    return () => {
      generation.current = current + 1;
    };
  }, [state?.runId, sessionId]);
  const active = isActiveModelRetry(state);
  const visible = state && (active || ['failed', 'timeout', 'interrupted'].includes(state.state));
  if (!visible || !sessionId || dismissed === state.runId) return null;
  const copy = async () => {
    const current = generation.current;
    setCopying(true);
    try {
      const attempts = await services.listModelAttempts({ sessionId, runId: state.runId });
      const latest = attempts.findLast((item) => item.status === 'failed') ?? attempts.at(-1);
      const detail = latest
        ? await services.getModelAttempt({ sessionId, attemptId: latest.attemptId })
        : null;
      if (generation.current === current)
        await diagnostic.copy(
          modelRequestLabel(state, t) + '\n\n' + diagnosticText(attempts, detail),
        );
    } catch {
      if (generation.current === current) diagnostic.fail();
    } finally {
      if (generation.current === current) setCopying(false);
    }
  };
  return (
    <ChatNotice
      className="model-request-notice"
      role={active ? 'status' : 'alert'}
      data-state={state.state}
      icon={
        active ? (
          <LoaderCircle className="model-request-spinner size-icon-sm" aria-hidden="true" />
        ) : undefined
      }
      title={
        <>
          {modelRequestLabel(state, t)}
          {state.stopReason === 'exhausted' && (
            <span className="chat-request-notice-detail">
              {t('chat.modelRequest.retried', { count: state.attempt - 1 })}
            </span>
          )}
        </>
      }
      actions={
        <>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => onOpen({ sessionId, runId: state.runId })}
          >
            {t('chat.modelRequest.details')}
          </Button>
          <Button size="xs" variant="ghost" disabled={copying} onClick={() => void copy()}>
            <ScrapbookIcon
              name={diagnostic.copied ? 'copy-done' : 'copy-message'}
              fallback={diagnostic.copied ? Check : Copy}
            />
            {t(
              diagnostic.copied
                ? 'chat.modelRequest.copied'
                : diagnostic.failed
                  ? 'chat.modelRequest.copyFailed'
                  : 'chat.modelRequest.copy',
            )}
          </Button>
        </>
      }
      onDismiss={active ? undefined : () => setDismissed(state.runId)}
    />
  );
}

export function InterruptedRequestNotice({
  sessionId,
  state,
  onOpen,
}: {
  sessionId: string;
  state: ModelRetryState;
  onOpen: (identity: RequestDetailsIdentity) => void;
}) {
  const { t } = useTranslation('shell');
  const terminal = ['failed', 'timeout', 'interrupted', 'cancelled'].includes(state.state);
  return (
    <ChatNotice
      className="chat-process-notice interrupted-request-notice"
      role="status"
      title={terminal ? modelRequestLabel(state, t) : t('chat.modelRequest.title')}
      actions={
        <Button size="xs" variant="ghost" onClick={() => onOpen({ sessionId, runId: state.runId })}>
          {t('chat.modelRequest.details')}
        </Button>
      }
    />
  );
}

export function ModelRequestDetails({
  services,
  identity,
  container,
  revision,
  onClose,
  trigger,
}: {
  services: RequestServices;
  identity: RequestDetailsIdentity;
  container: HTMLElement;
  revision: number;
  onClose: () => void;
  trigger: HTMLElement | null;
}) {
  const { t, i18n } = useTranslation('shell');
  const [attempts, setAttempts] = useState<ModelAttemptSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<ModelAttempt | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const outside = useRef(false);
  const diagnostic = useDiagnosticCopy(`${identity.sessionId}/${identity.runId}`);
  useEffect(() => {
    let valid = true;
    void services
      .listModelAttempts(identity)
      .then((items) => {
        if (!valid) return;
        setAttempts(items);
        setError(false);
        setSelected((previous) =>
          items.some((item) => item.attemptId === previous)
            ? previous
            : ((items.findLast((item) => item.status === 'failed') ?? items.at(-1))?.attemptId ??
              null),
        );
        if (!items.length) setLoading(false);
      })
      .catch(() => {
        if (valid) {
          setError(true);
          setLoading(false);
        }
      });
    return () => {
      valid = false;
    };
  }, [services, identity, revision, reload]);
  useEffect(() => {
    if (!selected) return;
    let valid = true;
    setLoading(true);
    setDetail((previous) => (previous?.attemptId === selected ? previous : null));
    void services
      .getModelAttempt({ sessionId: identity.sessionId, attemptId: selected })
      .then((value) => {
        if (valid) {
          setDetail(value);
          setError(value == null);
          setLoading(false);
        }
      })
      .catch(() => {
        if (valid) {
          setError(true);
          setLoading(false);
        }
      });
    return () => {
      valid = false;
    };
  }, [services, identity, selected, revision, reload]);
  const field = (
    label:
      | 'provider'
      | 'model'
      | 'protocol'
      | 'method'
      | 'phase'
      | 'status'
      | 'state'
      | 'time'
      | 'duration'
      | 'requestId'
      | 'providerCode'
      | 'causeType'
      | 'causeCode'
      | 'failureMessage'
      | 'outputLimit'
      | 'finishReason'
      | 'rawFinishReason'
      | 'url',
    value: string | number | null,
  ) => (
    <div className="model-request-field" key={label}>
      <dt>{t(`chat.modelRequest.fields.${label}`)}</dt>
      <dd>{value ?? '—'}</dd>
    </div>
  );
  const title = detail?.failure
    ? t(`chat.modelRequest.categories.${detail.failure.category}`)
    : t('chat.modelRequest.title');
  return (
    <Dialog.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal container={container}>
        <Dialog.Content
          className="model-request-dialog"
          aria-describedby="model-request-description"
          onInteractOutside={() => {
            outside.current = true;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!outside.current) {
              if (trigger?.isConnected && container.contains(trigger)) trigger.focus();
              else if (container.isConnected) container.focus();
            }
          }}
        >
          <header className="model-request-dialog-header">
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description id="model-request-description">
                {t('chat.modelRequest.description')}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button size="icon-sm" variant="ghost" aria-label={t('chat.dismissError')}>
                <X />
              </Button>
            </Dialog.Close>
          </header>
          <div className="model-request-dialog-body">
            <div className="model-request-attempts" aria-label={t('chat.modelRequest.attempts')}>
              {attempts.map((item) => (
                <Button
                  key={item.attemptId}
                  size="sm"
                  variant={item.attemptId === selected ? 'secondary' : 'ghost'}
                  aria-pressed={item.attemptId === selected}
                  onClick={() => setSelected(item.attemptId)}
                >
                  {t('chat.modelRequest.attemptLabel', {
                    step: item.stepOrdinal + 1,
                    attempt: item.attempt,
                  })}
                  <span>
                    {item.response.statusCode ?? t(`chat.modelRequest.states.${item.status}`)}
                  </span>
                </Button>
              ))}
            </div>
            {error ? (
              <div role="alert" className="model-request-load-error">
                <p>{t('chat.modelRequest.loadFailed')}</p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setReload((value) => value + 1)}
                >
                  {t('chat.modelRequest.reload')}
                </Button>
              </div>
            ) : detail ? (
              <>
                <dl className="model-request-fields">
                  {field('provider', detail.providerName)}
                  {field('model', detail.modelName)}
                  {field('protocol', detail.protocol)}
                  {field('method', detail.response.method)}
                  {field(
                    'phase',
                    detail.failure ? t(`chat.modelRequest.phases.${detail.failure.phase}`) : null,
                  )}
                  {field('status', detail.response.statusCode ?? t('chat.modelRequest.noResponse'))}
                  {field('state', t(`chat.modelRequest.states.${detail.status}`))}
                  {field('time', new Date(detail.startedAt).toLocaleString(i18n.language))}
                  {field(
                    'duration',
                    detail.finishedAt == null ? '—' : `${detail.finishedAt - detail.startedAt} ms`,
                  )}
                  {field('requestId', detail.response.requestId)}
                  {field('providerCode', detail.failure?.providerCode ?? null)}
                  {field('causeType', detail.failure?.causeType ?? null)}
                  {field('causeCode', detail.failure?.causeCode ?? null)}
                  {field('failureMessage', detail.failure?.message ?? null)}
                  {field('outputLimit', detail.maxOutputTokens ?? null)}
                  {field('finishReason', detail.finishReason ?? null)}
                  {field('rawFinishReason', detail.rawFinishReason ?? null)}
                  {field('url', detail.response.url)}
                </dl>
                <div className="model-request-response">
                  <h3>
                    {t(`chat.modelRequest.bodySources.${detail.response.bodySource ?? 'unknown'}`)}
                  </h3>
                  <pre tabIndex={0}>
                    {detail.response.body ??
                      t(
                        detail.response.bodyClearedAt
                          ? 'chat.modelRequest.bodyCleared'
                          : detail.response.bodyOmitted
                            ? 'chat.modelRequest.bodyOmitted'
                            : 'chat.modelRequest.noBody',
                      )}
                  </pre>
                  {detail.response.bodyTruncated && <p>{t('chat.modelRequest.bodyTruncated')}</p>}
                </div>
              </>
            ) : (
              <p role="status">
                {t(loading ? 'chat.modelRequest.loading' : 'chat.modelRequest.noAttempts')}
              </p>
            )}
          </div>
          <footer className="model-request-dialog-footer">
            <Button
              size="sm"
              variant="secondary"
              disabled={!attempts.length || loading || error || !detail}
              onClick={() =>
                void diagnostic.copy(title + '\n\n' + diagnosticText(attempts, detail))
              }
            >
              <ScrapbookIcon
                name={diagnostic.copied ? 'copy-done' : 'copy-message'}
                fallback={diagnostic.copied ? Check : Copy}
              />
              {t(
                diagnostic.copied
                  ? 'chat.modelRequest.copied'
                  : diagnostic.failed
                    ? 'chat.modelRequest.copyFailed'
                    : 'chat.modelRequest.copy',
              )}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
