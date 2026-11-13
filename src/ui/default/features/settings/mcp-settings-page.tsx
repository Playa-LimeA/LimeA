import { mcpErrorText } from '../../../../shared/mcp-errors';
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
  const { i18n } = useTranslation();
  const en = i18n.resolvedLanguage?.startsWith('en');
  const label = (zh: string, english: string) => (en ? english : zh);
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
      setMessage(error instanceof Error ? error.message : 'mcp-operation-failed');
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
          <h2>{label('MCP 服务', 'MCP services')}</h2>
          <p>
            {label(
              '连接远程工具，按工作区启用。仅支持加密的公共网络服务。',
              'Connect remote tools per workspace. Public HTTPS services only.',
            )}
          </p>
        </div>
        <Button disabled={pending} onClick={() => setDraft(blank())}>
          {label('添加服务', 'Add service')}
        </Button>
        <Button variant="outline" disabled={pending} onClick={() => setImporting(!importing)}>
          {label('导入 JSON', 'Import JSON')}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={() => void request({ action: 'list' })}>
          {label('刷新', 'Refresh')}
        </Button>
      </header>
      {message && (
        <p role="alert">
          {label('操作未完成：', 'Operation failed: ')}
          {mcpErrorText(message, en)}
        </p>
      )}
      {!view && !message && <p role="status">{label('加载中…', 'Loading…')}</p>}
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
          <h3>
            {draft.expectedRevision
              ? label('编辑服务', 'Edit service')
              : label('新服务', 'New service')}
          </h3>
          <label>
            {label('名称', 'Name')}
            <input
              required
              maxLength={128}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            {label('服务地址', 'Endpoint')}
            <input
              required
              type="url"
              placeholder="https://example.com/mcp"
              value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })}
            />
          </label>
          <label>
            {label('调用超时（秒）', 'Call timeout (seconds)')}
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
            {label('认证请求头', 'Authentication headers')}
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
              <option value="keep">{label('保留已保存凭据', 'Keep saved credentials')}</option>
              <option value="replace">{label('替换凭据', 'Replace credentials')}</option>
              <option value="clear">{label('清除凭据', 'Clear credentials')}</option>
            </select>
          </label>
          {draft.credentials === 'replace' && (
            <label>
              {label('请求头 JSON（加密保存）', 'Headers JSON (encrypted storage)')}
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
          <p>
            {label(
              '修改地址会清除旧凭据；保存配置会撤销原只读信任。',
              'Changing the endpoint clears old credentials. Saving revokes previous read-only trust.',
            )}
          </p>
          <div className="mcp-actions">
            <Button type="submit" disabled={pending}>
              {label('保存', 'Save')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => setDraft(undefined)}
            >
              {label('取消', 'Cancel')}
            </Button>
          </div>
        </form>
      )}
      {importing && (
        <div className="mcp-editor">
          <label>
            {label('粘贴 mcpServers 配置', 'Paste mcpServers configuration')}
            <textarea
              rows={6}
              autoComplete="off"
              spellCheck={false}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
            />
          </label>
          <p>
            {label(
              '每个条目新建一个服务；保存后仍需测试连接并选择工具。标准输入输出及旧 SSE 配置会明确拒绝。',
              'Each entry creates a service. Test the connection and select tools after saving. stdio and legacy SSE are rejected.',
            )}
          </p>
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
            {label('导入', 'Import')}
          </Button>
        </div>
      )}
      <label>
        {label('启用范围：工作区', 'Enable for workspace')}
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
      {view?.servers.length === 0 && (
        <p>
          {label(
            '还没有服务。添加服务后测试连接，再选择要开放的工具。',
            'No services yet. Add a service, test it, then select the tools to expose.',
          )}
        </p>
      )}
      {view?.servers.map((server) => {
        const binding = bind(server.serverId);
        return (
          <article key={server.serverId} className="mcp-server">
            <header>
              <div>
                <h3>{server.name}</h3>
                <p>{server.url}</p>
                <p>
                  {server.state === 'connected'
                    ? label('已连接', 'Connected')
                    : label('未连接', 'Disconnected')}{' '}
                  ·{' '}
                  {server.hasCredentials
                    ? label('已保存凭据', 'Credentials saved')
                    : label('无凭据', 'No credentials')}
                  {server.error && ` · ${mcpErrorText(server.error, en)}`}
                </p>
              </div>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => void request({ action: 'test', serverId: server.serverId })}
              >
                {label('测试连接 / 刷新工具', 'Test / Refresh tools')}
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
                {label('编辑', 'Edit')}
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
                {label('移除', 'Remove')}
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
              {label('在所选工作区启用', 'Enable in selected workspace')}
            </label>
            <p>
              {label(
                '只读信任由你明确确认。未信任的工具可能写入外部数据；新增或变化的工具需重新选择。',
                'Read-only trust requires your confirmation. Other tools may change external data. New or changed tools need explicit selection.',
              )}
            </p>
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
                    {label('我信任其只读', 'I trust this as read-only')}
                  </label>
                  <details>
                    <summary>{label('说明与参数', 'Description and parameters')}</summary>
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
        <h3>{label('待核对调用', 'Calls awaiting review')}</h3>
        <p>
          {label(
            '可能已生效的调用会暂停所有 MCP 写操作。核对后记录结论，不会自动重发。',
            'Uncertain calls pause all MCP writes. Recording a verified outcome never resends the request.',
          )}
        </p>
        {view?.calls.length === 0 && (
          <p>{label('没有待核对的调用。', 'No calls awaiting review.')}</p>
        )}
        {view?.calls.map((call) => (
          <article className="mcp-server" key={call.executionId}>
            <h4>
              {call.snapshot.serverName} / {call.snapshot.toolName}
            </h4>
            <p>
              {call.status} · {new Date(call.createdAt).toLocaleString()} · {call.snapshot.url}
            </p>
            <details>
              <summary>{label('查看原请求', 'View original request')}</summary>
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
              {label('核对结果', 'Review outcome')}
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
              {label('核对结论', 'Verified outcome')}
              <select
                value={resolution.conclusion}
                onChange={(e) =>
                  setResolution({
                    ...resolution,
                    conclusion: e.target.value as 'applied' | 'not-applied',
                  })
                }
              >
                <option value="applied">{label('已生效', 'Applied')}</option>
                <option value="not-applied">{label('未生效', 'Not applied')}</option>
              </select>
            </label>
            <label>
              {label('核对说明', 'Review notes')}
              <textarea
                required
                maxLength={2000}
                value={resolution.note}
                onChange={(e) => setResolution({ ...resolution, note: e.target.value })}
              />
            </label>
            <Button disabled={pending} type="submit">
              {label('继续核对', 'Continue review')}
            </Button>
            <Button variant="ghost" type="button" onClick={() => setResolution(undefined)}>
              {label('取消', 'Cancel')}
            </Button>
          </form>
        )}
      </section>
    </section>
  );
}
