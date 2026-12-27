import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Cable, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MCP_LIMITS, type McpRequest, type McpView } from '../../../../shared/contracts/mcp';
import { mcpErrorCode, mcpErrorKey } from '../../../../shared/mcp-errors';
import { parseMcpImport } from '../../../../shared/mcp-import';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Textarea } from '../../components/ui/textarea';

type ConfigurationProps = {
  request(input: McpRequest): Promise<McpView>;
  onBack(): void;
  onSaved(): void;
  backLabel: string;
};

function ConfigurationPage({
  title,
  description,
  pending,
  onBack,
  backLabel,
  children,
}: {
  title: string;
  description: string;
  pending: boolean;
  onBack(): void;
  backLabel: string;
  children: ReactNode;
}) {
  return (
    <div className="settings-page-content">
      <Button
        className="knowledge-config-back"
        variant="ghost"
        size="sm"
        disabled={pending}
        onClick={onBack}
      >
        <ArrowLeft aria-hidden="true" className="size-icon-sm" />
        {backLabel}
      </Button>
      <header className="settings-page-header">
        <h1>{title}</h1>
        <p>{description}</p>
      </header>
      {children}
    </div>
  );
}

export function McpServiceConfiguration({
  server,
  request,
  onBack,
  onSaved,
  backLabel,
}: ConfigurationProps & {
  server: McpView['servers'][number] | undefined;
}) {
  const { t } = useTranslation('shell');
  const id = useId();
  const advanced = useRef<HTMLDetailsElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameInput.current?.focus({ preventScroll: true });
  }, []);
  const [draft, setDraft] = useState(() => ({
    serverId: server?.serverId ?? crypto.randomUUID(),
    expectedRevision: server?.revision ?? 0,
    name: server?.name ?? '',
    url: server?.url ?? '',
    timeoutMs: server?.timeoutMs ?? MCP_LIMITS.callMs,
    credentials: (server ? 'keep' : 'replace') as 'keep' | 'replace' | 'clear',
    headers: '',
  }));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  async function save() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      await request({
        action: 'save',
        serverId: draft.serverId,
        expectedRevision: draft.expectedRevision,
        name: draft.name,
        url: draft.url,
        timeoutMs: draft.timeoutMs,
        credentials: draft.credentials,
        ...(draft.credentials === 'replace'
          ? { headers: JSON.parse(draft.headers || '{}') as Record<string, string> }
          : {}),
      });
      onSaved();
    } catch (failure) {
      setError(mcpErrorCode(failure));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <ConfigurationPage
      title={t(server ? 'mcp.editService' : 'mcp.newService')}
      description={t('mcp.connectionHint')}
      pending={pending}
      onBack={onBack}
      backLabel={backLabel}
    >
      <form
        className="knowledge-config-form"
        aria-busy={pending}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={pending}>
          <legend className="sr-only">{t('mcp.connectionTitle')}</legend>
          <div className="knowledge-config-section-title">
            <ScrapbookIcon name="mcp" fallback={Cable} className="size-icon-md" />
            <h2>{t('mcp.connectionTitle')}</h2>
          </div>
          <div className="knowledge-config-field">
            <label className="knowledge-config-label" htmlFor={`${id}-name`}>
              {t('mcp.name')}
            </label>
            <Input
              id={`${id}-name`}
              ref={nameInput}
              required
              maxLength={128}
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </div>
          <div className="knowledge-config-field">
            <label className="knowledge-config-label" htmlFor={`${id}-url`}>
              {t('mcp.endpoint')}
            </label>
            <Input
              id={`${id}-url`}
              required
              type="url"
              placeholder="https://example.com/mcp"
              value={draft.url}
              onChange={(event) => setDraft({ ...draft, url: event.target.value })}
            />
          </div>
          <details className="mcp-form-details" open={server ? true : undefined}>
            <summary>{t('mcp.authenticationOptional')}</summary>
            <div className="mcp-fields">
              {server && (
                <>
                  <label htmlFor={`${id}-credentials`}>{t('mcp.authenticationHeaders')}</label>
                  <Select
                    id={`${id}-credentials`}
                    value={draft.credentials}
                    disabled={pending}
                    options={[
                      { value: 'keep', label: t('mcp.keepCredentials') },
                      { value: 'replace', label: t('mcp.replaceCredentials') },
                      { value: 'clear', label: t('mcp.clearCredentials') },
                    ]}
                    onValueChange={(credentials) =>
                      setDraft({ ...draft, credentials, headers: '' })
                    }
                  />
                </>
              )}
              {draft.credentials === 'replace' && (
                <>
                  <label htmlFor={`${id}-headers`}>{t('mcp.headersJson')}</label>
                  <Textarea
                    id={`${id}-headers`}
                    autoComplete="off"
                    spellCheck={false}
                    rows={3}
                    value={draft.headers}
                    onChange={(event) => setDraft({ ...draft, headers: event.target.value })}
                    placeholder={'{"Authorization":"Bearer …"}'}
                  />
                </>
              )}
            </div>
          </details>
          <details ref={advanced} className="mcp-form-details">
            <summary>{t('mcp.advanced')}</summary>
            <div className="mcp-fields">
              <label htmlFor={`${id}-timeout`}>{t('mcp.callTimeout')}</label>
              <Input
                id={`${id}-timeout`}
                required
                type="number"
                min={1}
                max={300}
                value={draft.timeoutMs / 1000}
                onInvalid={() => {
                  if (advanced.current) advanced.current.open = true;
                }}
                onChange={(event) =>
                  setDraft({ ...draft, timeoutMs: Number(event.target.value) * 1000 })
                }
              />
            </div>
          </details>
        </fieldset>
        {error && (
          <p role="alert" className="mcp-feedback knowledge-config-error">
            {t(mcpErrorKey(error))}
          </p>
        )}
        <div className="knowledge-config-footer">
          <p>{t(server ? 'mcp.editWarning' : 'mcp.saveHint')}</p>
          <div className="mcp-actions">
            <Button type="button" variant="ghost" disabled={pending} onClick={onBack}>
              {t('mcp.cancel')}
            </Button>
            <Button type="submit" disabled={pending}>
              {t('mcp.save')}
            </Button>
          </div>
        </div>
      </form>
    </ConfigurationPage>
  );
}

export function McpImportConfiguration({
  request,
  onBack,
  onSaved,
  backLabel,
}: ConfigurationProps) {
  const { t } = useTranslation('shell');
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [completed, setCompleted] = useState(0);
  const busy = useRef(false);
  // Retrying the same import starts after confirmed saves, never duplicates them.
  const plan = useRef<{
    entries: ReturnType<typeof parseMcpImport>;
    ids: string[];
    next: number;
  } | null>(null);
  async function importServices() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      if (!plan.current) {
        const entries = parseMcpImport(text);
        plan.current = { entries, ids: entries.map(() => crypto.randomUUID()), next: 0 };
      }
      const current = plan.current;
      for (; current.next < current.entries.length; current.next++) {
        await request({
          action: 'save',
          ...current.entries[current.next]!,
          serverId: current.ids[current.next]!,
          expectedRevision: 0,
          timeoutMs: MCP_LIMITS.callMs,
          credentials: 'replace',
        });
        setCompleted(current.next + 1);
      }
      onSaved();
    } catch (failure) {
      setError(mcpErrorCode(failure));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <ConfigurationPage
      title={t('mcp.importJson')}
      description={t('mcp.importHint')}
      pending={pending}
      onBack={onBack}
      backLabel={backLabel}
    >
      <form
        className="knowledge-config-form"
        aria-busy={pending}
        onSubmit={(event) => {
          event.preventDefault();
          void importServices();
        }}
      >
        <fieldset disabled={pending}>
          <legend className="sr-only">{t('mcp.importConfiguration')}</legend>
          <div className="knowledge-config-section-title">
            <ScrapbookIcon name="upload-file" fallback={Upload} className="size-icon-md" />
            <h2>{t('mcp.importConfiguration')}</h2>
          </div>
          <div className="knowledge-config-field">
            <label className="sr-only" htmlFor={id}>
              {t('mcp.importConfiguration')}
            </label>
            <Textarea
              id={id}
              ref={input}
              rows={12}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                plan.current = null;
                setCompleted(0);
              }}
            />
          </div>
          {completed > 0 && (
            <p className="mcp-note">{t('mcp.importProgress', { count: completed })}</p>
          )}
        </fieldset>
        {error && (
          <p role="alert" className="mcp-feedback knowledge-config-error">
            {t(mcpErrorKey(error))}
          </p>
        )}
        <div className="knowledge-config-footer">
          <p>{t('mcp.saveHint')}</p>
          <div className="mcp-actions">
            <Button type="button" variant="ghost" disabled={pending} onClick={onBack}>
              {t('mcp.cancel')}
            </Button>
            <Button type="submit" disabled={pending || !text.trim()}>
              {t('mcp.import')}
            </Button>
          </div>
        </div>
      </form>
    </ConfigurationPage>
  );
}
