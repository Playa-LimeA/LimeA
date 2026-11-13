import { mcpErrorCode, mcpErrorKey } from '../../../../shared/mcp-errors';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Workspace } from '../../../../shared/contracts/workspaces';
import {
  MCP_LIMITS,
  type McpView,
  type McpRequest,
  type McpBindingWrite,
} from '../../../../shared/contracts/mcp';
import { parseMcpImport } from '../../../../shared/mcp-import';
import { Button } from '../../components/ui/button';
import './mcp-settings-page.css';

type Draft = {
  serverId: string;
  expectedRevision: number;
  name: string;
  url: string;
  headers: string;
  credentials: 'keep' | 'replace' | 'clear';
  timeoutMs: number;
};
const blank = (): Draft => ({
  serverId: crypto.randomUUID(),
  expectedRevision: 0,
  name: '',
  url: '',
  headers: '',
  credentials: 'replace',
  timeoutMs: MCP_LIMITS.callMs,
});

export function McpSettingsPage({ services }: { services: DesktopApi }) {
  const { t, i18n } = useTranslation('shell');
  const [view, setView] = useState<McpView>();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [resolution, setResolution] = useState<{
    executionId: string;
    expectedRevision: number;
    conclusion: 'applied' | 'not-applied';
    note: string;
  }>();
  useEffect(() => {
    let current = true;
    void Promise.all([services.mcp.request({ action: 'list' }), services.getWorkspaces('work')])
      .then(([data, scopes]) => {
        if (!current) return;
        setView(data);
        const available = [scopes.defaultWorkspace, ...scopes.recent, ...scopes.archived].filter(
          (w, i, all) => all.findIndex((v) => v.workspaceId === w.workspaceId) === i,
        );
        setWorkspaces(available);
        setWorkspaceId(available[0]?.workspaceId ?? '');
      })
      .catch(() => {
        if (current) setMessage('mcp-load-failed');
      });
    return () => {
      current = false;
    };
  }, [services]);
  async function perform(action: () => Promise<unknown>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setMessage('');
    try {
      await action();
      setView(await services.mcp.request({ action: 'list' }));
    } catch (error) {
      setMessage(mcpErrorCode(error));
      try {
        setView(await services.mcp.request({ action: 'list' }));
      } catch {
        /* keep last visible state */
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const request = (input: McpRequest) => perform(() => services.mcp.request(input));
  function bind(serverId: string): McpBindingWrite {
    return {
      serverRevision: view?.servers.find((s) => s.serverId === serverId)?.revision ?? 0,
      ...(view?.bindings.find((b) => b.serverId === serverId && b.workspaceId === workspaceId) ?? {
        serverId,
        workspaceId,
        revision: 0,
        enabled: false,
        tools: [],
      }),
    };
  }
  return (
    <section className="mcp-settings settings-page" aria-busy={pending}>
      <header>
        <div>
          <h2>{t('mcp.title')}</h2>
          <p>{t('mcp.description')}</p>
        </div>
        <Button disabled={pending} onClick={() => setDraft(blank())}>
          {t('mcp.addService')}
        </Button>
        <Button variant="outline" disabled={pending} onClick={() => setImporting(!importing)}>
          {t('mcp.importJson')}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={() => void request({ action: 'list' })}>
          {t('mcp.refresh')}
        </Button>
      </header>
      {message && (
        <p role="alert">{t('mcp.operationFailed', { message: t(mcpErrorKey(message)) })}</p>
      )}
      {!view && !message && <p role="status">{t('mcp.loading')}</p>}
      {draft && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void perform(async () => {
              await services.mcp.request({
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
              setDraft(undefined);
            });
          }}
        >
          <h3>{draft.expectedRevision ? t('mcp.editService') : t('mcp.newService')}</h3>
          <label>
            {t('mcp.name')}
            <input
              required
              maxLength={128}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            {t('mcp.endpoint')}
            <input
              required
              type="url"
              placeholder="https://example.com/mcp"
              value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })}
            />
          </label>
          <label>
            {t('mcp.callTimeout')}
            <input
              type="number"
              min={1}
              max={300}
              required
              value={draft.timeoutMs / 1000}
              onChange={(e) => setDraft({ ...draft, timeoutMs: Number(e.target.value) * 1000 })}
            />
          </label>
          <label>
            {t('mcp.authenticationHeaders')}
            <select
              value={draft.credentials}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  credentials: e.target.value as Draft['credentials'],
                  headers: '',
                })
              }
            >
              <option value="keep">{t('mcp.keepCredentials')}</option>
              <option value="replace">{t('mcp.replaceCredentials')}</option>
              <option value="clear">{t('mcp.clearCredentials')}</option>
            </select>
          </label>
          {draft.credentials === 'replace' && (
            <label>
              {t('mcp.headersJson')}
              <textarea
                autoComplete="off"
                spellCheck={false}
                rows={3}
                value={draft.headers}
                onChange={(e) => setDraft({ ...draft, headers: e.target.value })}
                placeholder={'{"Authorization":"Bearer …"}'}
              />
            </label>
          )}
          <p>{t('mcp.editWarning')}</p>
          <div className="mcp-actions">
            <Button type="submit" disabled={pending}>
              {t('mcp.save')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => setDraft(undefined)}
            >
              {t('mcp.cancel')}
            </Button>
          </div>
        </form>
      )}
      {importing && (
        <div className="mcp-editor">
          <label>
            {t('mcp.importConfiguration')}
            <textarea
              rows={6}
              autoComplete="off"
              spellCheck={false}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
            />
          </label>
          <p>{t('mcp.importHint')}</p>
          <Button
            disabled={pending || !importText.trim()}
            onClick={() =>
              void perform(async () => {
                const entries = parseMcpImport(importText);
                for (const entry of entries)
                  await services.mcp.request({
                    action: 'save',
                    ...entry,
                    serverId: crypto.randomUUID(),
                    expectedRevision: 0,
                    timeoutMs: MCP_LIMITS.callMs,
                    credentials: 'replace',
                  });
                setImportText('');
                setImporting(false);
              })
            }
          >
            {t('mcp.import')}
          </Button>
        </div>
      )}
      <label>
        {t('mcp.workspace')}
        <select
          disabled={pending}
          value={workspaceId}
          onChange={(e) => setWorkspaceId(e.target.value)}
        >
          {workspaces.map((w) => (
            <option key={w.workspaceId} value={w.workspaceId}>
              {w.root}
            </option>
          ))}
        </select>
      </label>
      {view?.servers.length === 0 && <p>{t('mcp.emptyServices')}</p>}
      {view?.servers.map((server) => {
        const binding = bind(server.serverId);
        return (
          <article key={server.serverId} className="mcp-server">
            <header>
              <div>
                <h3>{server.name}</h3>
                <p>{server.url}</p>
                <p>
                  {server.state === 'connected' ? t('mcp.connected') : t('mcp.disconnected')} ·{' '}
                  {server.hasCredentials ? t('mcp.credentialsSaved') : t('mcp.noCredentials')}
                  {server.error && ` · ${t(mcpErrorKey(server.error))}`}
                </p>
              </div>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => void request({ action: 'test', serverId: server.serverId })}
              >
                {t('mcp.testConnection')}
              </Button>
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  setDraft({
                    serverId: server.serverId,
                    expectedRevision: server.revision,
                    name: server.name,
                    url: server.url,
                    headers: '',
                    credentials: 'keep',
                    timeoutMs: server.timeoutMs,
                  })
                }
              >
                {t('mcp.edit')}
              </Button>
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  void request({
                    action: 'remove',
                    serverId: server.serverId,
                    expectedRevision: server.revision,
                  })
                }
              >
                {t('mcp.remove')}
              </Button>
            </header>
            <label className="mcp-choice">
              <input
                type="checkbox"
                checked={binding.enabled}
                disabled={pending || !workspaceId}
                onChange={(e) =>
                  void request({ action: 'bind', input: { ...binding, enabled: e.target.checked } })
                }
              />
              {t('mcp.enableWorkspace')}
            </label>
            <p>{t('mcp.trustHint')}</p>
            {server.tools.map((tool) => {
              const selected = binding.tools.find(
                (t) => t.name === tool.name && t.hash === tool.hash,
              );
              return (
                <div className="mcp-tool" key={tool.name}>
                  <label className="mcp-choice">
                    <input
                      type="checkbox"
                      disabled={pending || !workspaceId}
                      checked={Boolean(selected)}
                      onChange={(e) =>
                        void request({
                          action: 'bind',
                          input: {
                            ...binding,
                            tools: e.target.checked
                              ? [
                                  ...binding.tools,
                                  { name: tool.name, hash: tool.hash, readOnly: false },
                                ]
                              : binding.tools.filter((t) => t.name !== tool.name),
                          },
                        })
                      }
                    />
                    <strong>{tool.name}</strong>
                  </label>
                  <label className="mcp-choice">
                    <input
                      type="checkbox"
                      disabled={pending || !selected}
                      checked={selected?.readOnly ?? false}
                      onChange={(e) =>
                        void request({
                          action: 'bind',
                          input: {
                            ...binding,
                            tools: binding.tools.map((t) =>
                              t.name === tool.name ? { ...t, readOnly: e.target.checked } : t,
                            ),
                          },
                        })
                      }
                    />
                    {t('mcp.trustReadOnly')}
                  </label>
                  <details>
                    <summary>{t('mcp.toolDetails')}</summary>
                    <p>{tool.description}</p>
                    <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                  </details>
                </div>
              );
            })}
          </article>
        );
      })}
      <section>
        <h3>{t('mcp.reviewCalls')}</h3>
        <p>{t('mcp.reviewHint')}</p>
        {view?.calls.length === 0 && <p>{t('mcp.emptyCalls')}</p>}
        {view?.calls.map((call) => (
          <article className="mcp-server" key={call.executionId}>
            <h4>
              {call.snapshot.serverName} / {call.snapshot.toolName}
            </h4>
            <p>
              {t(`mcp.callStatus.${call.status}`)} ·{' '}
              {new Intl.DateTimeFormat(i18n.resolvedLanguage, {
                dateStyle: 'short',
                timeStyle: 'medium',
              }).format(call.createdAt)}{' '}
              · {call.snapshot.url}
            </p>
            <details>
              <summary>{t('mcp.originalRequest')}</summary>
              <pre>{JSON.stringify(call.input, null, 2)}</pre>
            </details>
            <Button
              disabled={pending || call.status !== 'unknown'}
              variant="outline"
              onClick={() =>
                setResolution({
                  executionId: call.executionId,
                  expectedRevision: call.revision,
                  conclusion: 'applied',
                  note: '',
                })
              }
            >
              {t('mcp.reviewOutcome')}
            </Button>
          </article>
        ))}
        {resolution && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void perform(async () => {
                await services.mcp.request({ action: 'resolve', ...resolution });
                setResolution(undefined);
              });
            }}
          >
            <label>
              {t('mcp.verifiedOutcome')}
              <select
                value={resolution.conclusion}
                onChange={(e) =>
                  setResolution({
                    ...resolution,
                    conclusion: e.target.value as 'applied' | 'not-applied',
                  })
                }
              >
                <option value="applied">{t('mcp.applied')}</option>
                <option value="not-applied">{t('mcp.notApplied')}</option>
              </select>
            </label>
            <label>
              {t('mcp.reviewNotes')}
              <textarea
                required
                maxLength={2000}
                value={resolution.note}
                onChange={(e) => setResolution({ ...resolution, note: e.target.value })}
              />
            </label>
            <Button disabled={pending} type="submit">
              {t('mcp.continueReview')}
            </Button>
            <Button variant="ghost" type="button" onClick={() => setResolution(undefined)}>
              {t('mcp.cancel')}
            </Button>
          </form>
        )}
      </section>
    </section>
  );
}
