import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useId, type Ref } from 'react';
import { ArrowLeft, Cable, FolderOpen, KeyRound, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  McpBinding,
  McpBindingWrite,
  McpRequest,
  McpView,
} from '../../../../shared/contracts/mcp';
import type { Workspace } from '../../../../shared/contracts/workspaces';
import { mcpErrorKey } from '../../../../shared/mcp-errors';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';

type Server = McpView['servers'][number];

export function McpServerStatus({ server }: { server: Server }) {
  const { t } = useTranslation('shell');
  return (
    <span className="mcp-connection-status" data-state={server.state}>
      <span aria-hidden="true" />
      {t(
        server.state === 'connected'
          ? 'mcp.connected'
          : server.state === 'connecting'
            ? 'mcp.connecting'
            : 'mcp.disconnected',
      )}
    </span>
  );
}

export function McpServiceDetails({
  server,
  binding,
  workspaces,
  workspaceId,
  pending,
  headingRef,
  editRef,
  onWorkspaceChange,
  onRequest,
  onBack,
  onEdit,
}: {
  server: Server;
  binding: McpBinding | undefined;
  workspaces: Workspace[];
  workspaceId: string;
  pending: boolean;
  headingRef: Ref<HTMLHeadingElement>;
  editRef: Ref<HTMLButtonElement>;
  onWorkspaceChange(value: string): void;
  onRequest(input: McpRequest): void;
  onBack(): void;
  onEdit(): void;
}) {
  const { t } = useTranslation('shell');
  const id = useId();
  const selectedWorkspace = workspaces.find((item) => item.workspaceId === workspaceId);
  const selected: McpBindingWrite = {
    ...(binding ?? {
      serverId: server.serverId,
      workspaceId,
      revision: 0,
      enabled: false,
      tools: [],
    }),
    serverRevision: server.revision,
  };
  return (
    <section className="mcp-service-details">
      <Button variant="ghost" className="mcp-back" disabled={pending} onClick={onBack}>
        <ArrowLeft aria-hidden="true" className="size-icon-sm" />
        {t('mcp.backToServices')}
      </Button>
      <div className="mcp-detail-heading">
        <div className="mcp-service-icon" aria-hidden="true">
          <ScrapbookIcon name="mcp" fallback={Cable} strokeWidth={1.6} />
        </div>
        <div>
          <h2 ref={headingRef} tabIndex={-1}>
            {server.name}
          </h2>
          <McpServerStatus server={server} />
        </div>
      </div>
      <section className="mcp-detail-section" aria-labelledby={`${id}-connection`}>
        <div className="mcp-section-heading">
          <div>
            <h3 id={`${id}-connection`}>{t('mcp.connectionTitle')}</h3>
            <p>{t('mcp.connectionHint')}</p>
          </div>
          <div className="mcp-actions">
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => onRequest({ action: 'test', serverId: server.serverId })}
            >
              <ScrapbookIcon name="retry-reply" fallback={RefreshCw} className="size-icon-sm" />
              {t('mcp.testConnection')}
            </Button>
            <Button variant="ghost" disabled={pending} ref={editRef} onClick={onEdit}>
              <ScrapbookIcon name="edit-file" fallback={Pencil} className="size-icon-sm" />
              {t('mcp.edit')}
            </Button>
          </div>
        </div>
        <p className="mcp-endpoint">{server.url}</p>
        <p className="mcp-credentials">
          <ScrapbookIcon name="api-key" fallback={KeyRound} className="size-icon-sm" />
          {t(server.hasCredentials ? 'mcp.credentialsSaved' : 'mcp.noCredentials')}
        </p>
        {server.error && <p className="mcp-service-error">{t(mcpErrorKey(server.error))}</p>}
      </section>
      <section className="mcp-detail-section" aria-labelledby={`${id}-workspace-heading`}>
        <div className="mcp-section-heading">
          <div>
            <h3 id={`${id}-workspace-heading`}>{t('mcp.workspaceTitle')}</h3>
            <p>{t('mcp.workspaceHint')}</p>
          </div>
        </div>
        <div className="mcp-workspace-picker">
          <label htmlFor={`${id}-workspace`}>{t('mcp.workspace')}</label>
          <Select
            id={`${id}-workspace`}
            value={workspaceId}
            disabled={pending || !workspaces.length}
            title={selectedWorkspace?.root ?? ''}
            icon={<FolderOpen aria-hidden="true" className="size-icon-sm" />}
            options={workspaces.map((item) => {
              const name =
                item.kind === 'conversation'
                  ? t('mcp.defaultWorkspace')
                  : item.root.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) || item.root;
              return {
                value: item.workspaceId,
                label: item.archivedAt ? t('mcp.archivedWorkspace', { name }) : name,
                description: item.root,
              };
            })}
            onValueChange={onWorkspaceChange}
          />
          {selectedWorkspace && <p className="mcp-note">{selectedWorkspace.root}</p>}
        </div>
        <div className="mcp-enable-row">
          <label htmlFor={`${id}-enabled`}>{t('mcp.enableWorkspace')}</label>
          <Switch
            id={`${id}-enabled`}
            checked={selected.enabled}
            disabled={pending || !workspaceId}
            onCheckedChange={(enabled) =>
              onRequest({ action: 'bind', input: { ...selected, enabled } })
            }
          />
        </div>
        <div className="mcp-tools-heading">
          <h4>{t('mcp.toolsTitle')}</h4>
          <span>
            {t('mcp.selectedTools', {
              selected: selected.tools.length,
              total: server.tools.length,
            })}
          </span>
        </div>
        {server.tools.length === 0 ? (
          <p className="mcp-note">{t('mcp.noTools')}</p>
        ) : (
          <>
            <p className="mcp-note">{t('mcp.trustHint')}</p>
            <div className="mcp-tools">
              {server.tools.map((tool) => {
                const enabledTool = selected.tools.find(
                  (item) => item.name === tool.name && item.hash === tool.hash,
                );
                return (
                  <div className="mcp-tool" key={tool.name}>
                    <div className="mcp-tool-heading">
                      <label className="mcp-choice">
                        <input
                          type="checkbox"
                          checked={Boolean(enabledTool)}
                          disabled={pending || !workspaceId}
                          onChange={(event) =>
                            onRequest({
                              action: 'bind',
                              input: {
                                ...selected,
                                tools: event.target.checked
                                  ? [
                                      ...selected.tools,
                                      { name: tool.name, hash: tool.hash, readOnly: false },
                                    ]
                                  : selected.tools.filter((item) => item.name !== tool.name),
                              },
                            })
                          }
                        />
                        <strong>{tool.name}</strong>
                      </label>
                      <label className="mcp-choice mcp-tool-trust">
                        <input
                          type="checkbox"
                          checked={enabledTool?.readOnly ?? false}
                          disabled={pending || !enabledTool}
                          onChange={(event) =>
                            onRequest({
                              action: 'bind',
                              input: {
                                ...selected,
                                tools: selected.tools.map((item) =>
                                  item.name === tool.name
                                    ? { ...item, readOnly: event.target.checked }
                                    : item,
                                ),
                              },
                            })
                          }
                        />
                        {t('mcp.trustReadOnly')}
                      </label>
                    </div>
                    <details>
                      <summary>{t('mcp.toolDetails')}</summary>
                      <p>{tool.description}</p>
                      <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                    </details>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
      <div className="mcp-remove-row">
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() =>
            onRequest({
              action: 'remove',
              serverId: server.serverId,
              expectedRevision: server.revision,
            })
          }
        >
          <ScrapbookIcon name="delete-file" fallback={Trash2} className="size-icon-sm" />
          {t('mcp.remove')}
        </Button>
      </div>
    </section>
  );
}
