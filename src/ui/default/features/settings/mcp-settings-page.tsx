import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Cable, ChevronRight, Plus, PlugZap, RefreshCw, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Workspace } from '../../../../shared/contracts/workspaces';
import { McpError, type McpRequest, type McpView } from '../../../../shared/contracts/mcp';
import { mcpErrorCode, mcpErrorKey } from '../../../../shared/mcp-errors';
import { Button } from '../../components/ui/button';
import { McpServiceConfiguration, McpImportConfiguration } from './mcp-service-configuration';
import { McpServiceDetails, McpServerStatus } from './mcp-service-details';
import { McpCallReview } from './mcp-call-review';
import '../knowledge/knowledge.css';
import './mcp-settings-page.css';

export function McpSettingsPage({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  const [view, setView] = useState<McpView>();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [editing, setEditing] = useState<McpView['servers'][number] | 'new'>();
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const busy = useRef(false);
  const page = useRef<HTMLElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const importTrigger = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const configurationReturn = useRef({ scroll: 0, target: 'add' as 'add' | 'import' | 'edit' });
  const restoringConfiguration = useRef(false);
  const listTrigger = useRef<string | undefined>(undefined);
  const serviceButtons = useRef(new Map<string, HTMLButtonElement>());
  const listScroll = useRef(0);
  const navigating = useRef(false);
  const server = view?.servers.find((item) => item.serverId === selectedId);

  useEffect(() => {
    let current = true;
    // The MCP entry waits for backend startup; workspace reads require it to be ready.
    void services.mcp
      .request({ action: 'list' })
      .then(async (data) => {
        if (!current) return;
        const scopes = await services.getWorkspaces('work');
        if (!current) return;
        setView(data);
        setWorkspaces(
          [scopes.defaultWorkspace, ...scopes.recent, ...scopes.archived].filter(
            (item, index, all) =>
              all.findIndex((other) => other.workspaceId === item.workspaceId) === index,
          ),
        );
        setWorkspaceId(scopes.defaultWorkspace.workspaceId);
      })
      .catch(() => {
        if (current) setMessage('mcp-load-failed');
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [services]);

  useLayoutEffect(() => {
    if (editing || importing) {
      if (page.current) page.current.scrollTop = 0;
      return;
    }
    if (restoringConfiguration.current) {
      restoringConfiguration.current = false;
      navigating.current = false;
      if (page.current) page.current.scrollTop = configurationReturn.current.scroll;
      const target = configurationReturn.current.target;
      (target === 'edit'
        ? editTrigger
        : target === 'import'
          ? importTrigger
          : addTrigger
      ).current?.focus({ preventScroll: true });
      return;
    }
    if (!navigating.current) return;
    navigating.current = false;
    if (selectedId) {
      detailHeading.current?.scrollIntoView({ block: 'start' });
      detailHeading.current?.focus({ preventScroll: true });
    } else {
      if (page.current) page.current.scrollTop = listScroll.current;
      const target =
        (listTrigger.current && serviceButtons.current.get(listTrigger.current)) ||
        addTrigger.current;
      target?.focus({ preventScroll: true });
    }
  }, [selectedId, editing, importing]);

  async function request(input: McpRequest): Promise<McpView> {
    if (busy.current) throw new McpError('mcp-operation-failed');
    busy.current = true;
    setPending(true);
    setMessage('');
    try {
      const data = await services.mcp.request(input);
      setView(data);
      if (selectedId && !data.servers.some((item) => item.serverId === selectedId)) {
        navigating.current = true;
        setSelectedId(undefined);
      }
      return data;
    } catch (error) {
      try {
        setView(await services.mcp.request({ action: 'list' }));
      } catch {
        /* Keep the last confirmed view. */
      }
      throw new McpError(mcpErrorCode(error));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  function perform(input: McpRequest) {
    void request(input).catch((error: unknown) => setMessage(mcpErrorCode(error)));
  }
  async function refresh() {
    if (busy.current) return;
    try {
      await request({ action: 'list' });
      const scopes = await services.getWorkspaces('work');
      setWorkspaces(
        [scopes.defaultWorkspace, ...scopes.recent, ...scopes.archived].filter(
          (item, index, all) =>
            all.findIndex((other) => other.workspaceId === item.workspaceId) === index,
        ),
      );
      setWorkspaceId((current) => current || scopes.defaultWorkspace.workspaceId);
    } catch (error) {
      setMessage(mcpErrorCode(error));
    }
  }
  function returnToList() {
    navigating.current = true;
    setSelectedId(undefined);
  }
  function rememberConfigurationReturn(target: 'add' | 'import' | 'edit') {
    configurationReturn.current = { scroll: page.current?.scrollTop ?? 0, target };
  }
  function closeConfiguration(saved = false) {
    if (saved && (editing === 'new' || importing) && selectedId) {
      configurationReturn.current.scroll = listScroll.current;
      setSelectedId(undefined);
    }
    restoringConfiguration.current = true;
    setEditing(undefined);
    setImporting(false);
  }

  if (editing || importing) {
    const configurationProps = {
      request,
      onBack: () => closeConfiguration(),
      onSaved: () => closeConfiguration(true),
      backLabel: t(server ? 'mcp.backToService' : 'mcp.backToServices'),
    };
    return (
      <section
        ref={page}
        className="settings-page mcp-settings mcp-configuration-page"
        aria-busy={pending}
      >
        {editing ? (
          <McpServiceConfiguration
            {...configurationProps}
            server={editing === 'new' ? undefined : editing}
          />
        ) : (
          <McpImportConfiguration {...configurationProps} />
        )}
      </section>
    );
  }

  return (
    <section ref={page} className="settings-page mcp-settings" aria-busy={pending || loading}>
      <div className="settings-page-content">
        <header className="settings-page-header knowledge-page-header">
          <div>
            <h1>
              <ScrapbookIcon name="mcp" fallback={Cable} />
              {t('mcp.title')}
            </h1>
            <p>{t('mcp.description')}</p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('mcp.refresh')}
            title={t('mcp.refresh')}
            disabled={pending || loading}
            onClick={() => void refresh()}
          >
            <ScrapbookIcon name="retry-reply" fallback={RefreshCw} className="size-icon-sm" />
          </Button>
        </header>
        <div className="knowledge-welcome mcp-welcome">
          <div className="knowledge-welcome-main">
            <div className="knowledge-welcome-icon" aria-hidden="true">
              <ScrapbookIcon name="plug" fallback={PlugZap} strokeWidth={1.4} />
            </div>
            <h2>{t('mcp.welcomeTitle')}</h2>
            <p>{t('mcp.welcomeDescription')}</p>
            <div className="mcp-actions">
              <Button
                ref={addTrigger}
                disabled={pending || loading}
                onClick={() => {
                  rememberConfigurationReturn('add');
                  setEditing('new');
                }}
              >
                <Plus aria-hidden="true" className="size-icon-md" />
                {t('mcp.addService')}
              </Button>
              <Button
                ref={importTrigger}
                variant="outline"
                disabled={pending || loading}
                onClick={() => {
                  rememberConfigurationReturn('import');
                  setImporting(true);
                }}
              >
                <ScrapbookIcon name="upload-file" fallback={Upload} className="size-icon-sm" />
                {t('mcp.importJson')}
              </Button>
            </div>
          </div>
        </div>
        {message && (
          <p role="alert" className="mcp-feedback">
            {t('mcp.operationFailed', { message: t(mcpErrorKey(message)) })}
          </p>
        )}
        {loading && (
          <p role="status" className="mcp-note">
            {t('mcp.loading')}
          </p>
        )}
        {view && <McpCallReview calls={view.calls} pending={pending} request={request} />}
        {server ? (
          <McpServiceDetails
            server={server}
            binding={view?.bindings.find(
              (item) => item.serverId === server.serverId && item.workspaceId === workspaceId,
            )}
            workspaces={workspaces}
            workspaceId={workspaceId}
            onWorkspaceChange={setWorkspaceId}
            pending={pending}
            headingRef={detailHeading}
            editRef={editTrigger}
            onBack={returnToList}
            onRequest={perform}
            onEdit={() => {
              rememberConfigurationReturn('edit');
              setEditing(server);
            }}
          />
        ) : (
          Boolean(view?.servers.length) && (
            <section className="mcp-service-list" aria-label={t('mcp.servicesLabel')}>
              <h2 className="settings-profile-list-heading">
                {t('mcp.servicesLabel')}
                <span>{view!.servers.length}</span>
              </h2>
              <div className="mcp-service-cards">
                {view!.servers.map((item) => (
                  <article key={item.serverId} className="mcp-service-card">
                    <div className="mcp-service-icon" aria-hidden="true">
                      <ScrapbookIcon name="mcp" fallback={Cable} strokeWidth={1.6} />
                    </div>
                    <div className="mcp-service-copy">
                      <h3>{item.name}</h3>
                      <p title={item.url}>{item.url.replace(/^https:\/\//, '')}</p>
                      {item.error && (
                        <p className="mcp-service-error">{t(mcpErrorKey(item.error))}</p>
                      )}
                    </div>
                    <div className="mcp-service-facts">
                      <McpServerStatus server={item} />
                      <span>{t('mcp.toolCount', { count: item.tools.length })}</span>
                    </div>
                    <Button
                      variant="ghost"
                      disabled={pending}
                      aria-label={t('mcp.manageService', { name: item.name })}
                      ref={(node) => {
                        if (node) serviceButtons.current.set(item.serverId, node);
                        else serviceButtons.current.delete(item.serverId);
                      }}
                      onClick={() => {
                        listScroll.current = page.current?.scrollTop ?? 0;
                        listTrigger.current = item.serverId;
                        navigating.current = true;
                        setSelectedId(item.serverId);
                      }}
                    >
                      {t('mcp.manage')}
                      <ChevronRight aria-hidden="true" className="size-icon-sm" />
                    </Button>
                  </article>
                ))}
              </div>
            </section>
          )
        )}
      </div>
    </section>
  );
}
