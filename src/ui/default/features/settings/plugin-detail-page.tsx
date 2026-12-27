import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Blocks,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  Puzzle,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PageConnections } from '@limea/plugin-api';
import type {
  PluginView,
  PluginManagementApi,
  SetPluginTeamDirectEnabledInput,
} from '../../../../shared/contracts/plugin-management';
import type {
  ConnectionAction,
  ConnectionApi,
  ConnectionView,
} from '../../../../shared/contracts/connections';
import { PluginWindowButton } from './plugin-window-button';
import { PluginSurface } from '../../../../plugins/renderer/plugin-surface';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import { PluginTierBadge } from './plugin-tier-badge';
import { TownResidentsSection } from './town-residents-section';
import { TownEventsSection } from './town-events-section';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Switch } from '../../components/ui/switch';
import './plugin-detail-page.css';

export function PluginDetailPage({
  plugin,
  services,
  pending,
  message,
  failed,
  onBack,
  onToggle,
  onToggleTeamDirect,
  onRefreshPluginSettings,
  onImport,
  onRemove,
}: {
  plugin: PluginView;
  services: PluginManagementApi & ConnectionApi & Pick<CharacterLibraryApi, 'characterLibrary'>;
  pending: boolean;
  message: string;
  failed: boolean;
  onBack(): void;
  onToggle(pluginId: string, enabled: boolean): void;
  onToggleTeamDirect(input: SetPluginTeamDirectEnabledInput): void;
  onRefreshPluginSettings(): void;
  onImport(pluginId: string): void;
  onRemove(pluginId: string): void;
}) {
  const { t } = useTranslation('shell');
  // 写入级别只做事实描述：具体是否弹审批由会话档位决定，不能在文案里承诺。
  const accessLabel = (access: 'read' | 'write' | 'local' | undefined): string =>
    access === 'write'
      ? t('pluginDetail.accessWrite')
      : access === 'local'
        ? t('pluginDetail.accessLocal')
        : access === 'read'
          ? t('pluginDetail.accessRead')
          : t('pluginDetail.accessUnknown');
  const [menuOpen, setMenuOpen] = useState(false);
  const [failedIcon, setFailedIcon] = useState('');
  const [failedIllustration, setFailedIllustration] = useState('');
  const [view, setView] = useState<ConnectionView>();
  const [grantPending, setGrantPending] = useState(false);
  const [grantError, setGrantError] = useState(false);
  const [unknownWrites, setUnknownWrites] = useState<NonNullable<ConnectionView['unknownWrites']>>(
    [],
  );
  const [reviewPending, setReviewPending] = useState(false);
  const [reviewError, setReviewError] = useState(false);
  const reviewRequest = useRef(0);
  const resolvingUnknown = useRef(false);
  const latest = useRef<ConnectionView>(undefined);
  const listeners = useRef(new Set<(value: ConnectionView) => void>());
  const alive = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const currentListeners = listeners.current;
    alive.current = true;
    heading.current?.focus();
    return () => {
      alive.current = false;
      currentListeners.clear();
    };
  }, []);
  const digest = plugin.connectionAccess?.digest;
  const installationId = plugin.connectionAccess?.installationId;
  const connectionRevision = view?.revision;
  useEffect(() => {
    if (connectionRevision !== undefined && !pending) onRefreshPluginSettings();
  }, [connectionRevision, onRefreshPluginSettings, pending]);
  const request = useCallback(
    async (input: ConnectionAction) => {
      if (!alive.current || !digest || !installationId || plugin.status !== 'active')
        throw new Error('connection-access-denied');
      const next = await services.connectionRequest({
        pluginId: plugin.id,
        installationId,
        digest,
        request: input,
      });
      if (!alive.current) throw new Error('connection-page-closed');
      if (!latest.current || next.revision >= latest.current.revision) {
        latest.current = next;
        setView(next);
        for (const listener of listeners.current) {
          try {
            listener(next);
          } catch {
            /* isolate UI observers */
          }
        }
      }
      return latest.current;
    },
    [digest, installationId, plugin.id, plugin.status, services],
  );
  useEffect(() => {
    if (failed && !pending && digest && installationId && plugin.status === 'active')
      void request({ action: 'view' }).catch(() => {});
  }, [digest, failed, installationId, pending, plugin.status, request]);
  const connectionApi = useMemo<PageConnections | undefined>(
    () =>
      digest
        ? {
            request,
            subscribe(listener) {
              listeners.current.add(listener);
              if (latest.current) listener(latest.current);
              return () => {
                listeners.current.delete(listener);
              };
            },
          }
        : undefined,
    [digest, request],
  );
  async function grant() {
    setGrantPending(true);
    setGrantError(false);
    try {
      await request({ action: 'grant', allowed: !view?.plugin.allowed });
    } catch {
      if (alive.current) setGrantError(true);
    } finally {
      if (alive.current) setGrantPending(false);
    }
  }
  const reviewUnknown = useCallback(
    async (action: Extract<ConnectionAction, { action: 'review-unknown' | 'resolve-unknown' }>) => {
      if (!digest || !installationId || plugin.status !== 'active') return;
      if (resolvingUnknown.current) return;
      if (action.action === 'resolve-unknown') resolvingUnknown.current = true;
      const current = ++reviewRequest.current;
      setReviewPending(true);
      setReviewError(false);
      try {
        const response = await services.connectionRequest({
          pluginId: plugin.id,
          installationId,
          digest,
          request: action,
        });
        if (alive.current && current === reviewRequest.current)
          setUnknownWrites(response.unknownWrites ?? []);
      } catch (error) {
        if (
          alive.current &&
          current === reviewRequest.current &&
          !(
            error &&
            typeof error === 'object' &&
            'code' in error &&
            error.code === 'connection-resolution-cancelled'
          )
        )
          setReviewError(true);
      } finally {
        if (action.action === 'resolve-unknown') resolvingUnknown.current = false;
        if (alive.current && current === reviewRequest.current) setReviewPending(false);
      }
    },
    [digest, installationId, plugin.id, plugin.status, services],
  );
  useEffect(() => {
    if (!digest || !installationId || plugin.status !== 'active') return;
    void request({ action: 'view' }).catch(() => {});
    void reviewUnknown({ action: 'review-unknown' });
    const refresh = () => {
      void request({ action: 'view' }).catch(() => {});
      void reviewUnknown({ action: 'review-unknown' });
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [digest, installationId, plugin.status, request, reviewUnknown]);
  const page = plugin.page!;
  return (
    <section className="settings-page plugin-detail-page">
      <nav className="plugin-detail-breadcrumb" aria-label={t('pluginDetail.breadcrumb')}>
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          {t('settings.plugins')}
        </Button>
        <ChevronRight aria-hidden="true" />
        <span>{plugin.name}</span>
      </nav>
      <div className="plugin-detail-content">
        <header className="plugin-detail-header">
          <span className="plugin-detail-icon">
            {plugin.iconUrl && failedIcon !== plugin.iconUrl ? (
              <img src={plugin.iconUrl} alt="" onError={() => setFailedIcon(plugin.iconUrl!)} />
            ) : (
              <ScrapbookIcon name="plugins" fallback={Blocks} />
            )}
          </span>
          <div className="plugin-detail-identity">
            <div className="plugin-detail-title">
              <h1 ref={heading} tabIndex={-1}>
                {plugin.name}
              </h1>
              <PluginTierBadge tier={plugin.tier} />
            </div>
            <p>
              {page.author ?? plugin.id} <span aria-hidden="true">·</span> v{plugin.version}
            </p>
          </div>
          <PluginWindowButton plugin={plugin} services={services} pending={pending} />
          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline">
                <ScrapbookIcon name="preferences" fallback={Settings2} />
                {t('pluginDetail.manage')}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="plugin-detail-menu" align="end">
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  setMenuOpen(false);
                  onToggle(plugin.id, !plugin.enabled);
                }}
              >
                {t(plugin.enabled ? 'pluginDetail.disable' : 'pluginDetail.enable')}
              </Button>
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  setMenuOpen(false);
                  onImport(plugin.id);
                }}
              >
                {t('webSearch.updatePlugin')}
              </Button>
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  setMenuOpen(false);
                  onRemove(plugin.id);
                }}
              >
                {t('webSearch.remove')}
              </Button>
            </PopoverContent>
          </Popover>
        </header>
        {message && failed && (
          <p className="plugin-detail-feedback" role="alert">
            {message}
          </p>
        )}
        {page.illustrationUrl && failedIllustration !== page.illustrationUrl && (
          <img
            className="plugin-detail-illustration"
            src={page.illustrationUrl}
            alt=""
            onError={() => setFailedIllustration(page.illustrationUrl!)}
          />
        )}
        <p className="plugin-detail-description">{page.description}</p>
        {plugin.status === 'active' ? (
          <>
            <PluginSurface
              windows={plugin.windows}
              pluginId={plugin.id}
              entry={page.entry}
              resourceBase={page.resourceBase}
              services={services}
              connections={connectionApi}
            />
            {plugin.id === 'chat.town' &&
              plugin.permissions?.includes('character:town-residents') && (
                <TownResidentsSection services={services} />
              )}
            {plugin.supportsTownEvents && <TownEventsSection services={services} />}
            {plugin.tools && plugin.tools.length > 0 && (
              <section className="plugin-detail-permission" aria-labelledby="plugin-tools-title">
                <h2 id="plugin-tools-title">
                  <ScrapbookIcon name="approval" fallback={ShieldCheck} />
                  {t('pluginDetail.tools')}
                </h2>
                <ul className="plugin-detail-tools">
                  {plugin.tools.map((tool) => (
                    <li key={tool.name}>
                      <span className="plugin-detail-tool-title">{tool.title}</span>
                      <span
                        className="plugin-detail-tool-access"
                        data-access={tool.access ?? 'unknown'}
                      >
                        {accessLabel(tool.access)}
                      </span>
                    </li>
                  ))}
                </ul>
                <p>{t('pluginDetail.toolsHint')}</p>
              </section>
            )}
            {plugin.connectionAccess && (
              <section
                className="plugin-detail-permission"
                aria-labelledby="plugin-permission-title"
              >
                <h2 id="plugin-permission-title">
                  <ScrapbookIcon name="approval" fallback={ShieldCheck} />
                  {t('pluginDetail.access')}
                </h2>
                <p>
                  {t(
                    plugin.connectionAccess.permissionLabel === 'github-repository'
                      ? 'pluginDetail.githubScope'
                      : plugin.connectionAccess.permissionLabel === 'gmail-modify'
                        ? 'pluginDetail.gmailScope'
                        : plugin.connectionAccess.permissionLabel === 'todoist-read-write'
                          ? 'pluginDetail.todoistScope'
                          : plugin.connectionAccess.permissionLabel === 'dida365-read-write'
                            ? 'pluginDetail.dida365Scope'
                            : plugin.connectionAccess.permissionLabel === 'baidu-netdisk-read-write'
                              ? 'pluginDetail.baiduNetdiskScope'
                              : plugin.connectionAccess.permissionLabel === 'notion-read-write'
                                ? 'pluginDetail.writeScope'
                                : 'pluginDetail.readScope',
                  )}
                </p>
                <div className="plugin-detail-permission-action">
                  <span className="plugin-detail-permission-status">
                    {view?.plugin.allowed ? (
                      <CircleCheck aria-hidden="true" />
                    ) : (
                      <CircleDashed aria-hidden="true" />
                    )}
                    {t(view?.plugin.allowed ? 'pluginDetail.allowed' : 'pluginDetail.notAllowed')}
                  </span>
                  <Button
                    variant={view?.plugin.allowed ? 'outline' : 'default'}
                    disabled={grantPending || pending || view?.connection?.status !== 'connected'}
                    onClick={() => void grant()}
                  >
                    {t(view?.plugin.allowed ? 'pluginDetail.revoke' : 'pluginDetail.allow')}
                  </Button>
                </div>
                {grantError && <p role="alert">{t('pluginDetail.accessFailed')}</p>}
                <p className="plugin-detail-note">{t('pluginDetail.accessHint')}</p>
                {(() => {
                  const teamDirectEnabled = Boolean(plugin.connectionAccess.teamDirectEnabled);
                  const connection = view?.connection;
                  const canEnableTeamDirect =
                    connection?.status === 'connected' && view?.plugin.allowed === true;
                  return (
                    <div className="plugin-detail-permission-toggle">
                      <div className="plugin-detail-permission-toggle-copy">
                        <h3 id="plugin-team-direct-title">{t('pluginDetail.teamDirectAccess')}</h3>
                        <p className="plugin-detail-note">
                          {t('pluginDetail.teamDirectAccessHint')}
                        </p>
                        {!teamDirectEnabled && !canEnableTeamDirect && (
                          <p className="plugin-detail-note">
                            {t('pluginDetail.teamDirectAccessRequiresGrant')}
                          </p>
                        )}
                      </div>
                      <Switch
                        aria-labelledby="plugin-team-direct-title"
                        checked={teamDirectEnabled}
                        disabled={pending || (!teamDirectEnabled && !canEnableTeamDirect)}
                        onCheckedChange={(enabled) => {
                          if (!enabled) onToggleTeamDirect({ pluginId: plugin.id, enabled: false });
                          else if (canEnableTeamDirect && digest && installationId)
                            onToggleTeamDirect({
                              pluginId: plugin.id,
                              enabled: true,
                              expected: {
                                connectionId: connection.id,
                                generation: connection.generation,
                                digest,
                                installationId,
                              },
                            });
                        }}
                      />
                    </div>
                  );
                })()}
              </section>
            )}
            {plugin.connectionAccess && (unknownWrites.length > 0 || reviewError) && (
              <section className="plugin-detail-review" aria-labelledby="plugin-review-title">
                <h2 id="plugin-review-title">{t('pluginDetail.unknownWrites')}</h2>
                <p>{t('pluginDetail.unknownWritesHint')}</p>
                {reviewError && <p role="alert">{t('pluginDetail.unknownWritesError')}</p>}
                {unknownWrites.map((item) => (
                  <div key={item.executionId} className="plugin-detail-review-entry">
                    <p>
                      {item.workspaceName ?? t('pluginDetail.unknownWorkspace')}
                      {item.workspaceId ? ` (${item.workspaceId})` : ''}
                    </p>
                    <time dateTime={new Date(item.createdAt).toISOString()}>
                      {new Date(item.createdAt).toLocaleString()}
                    </time>
                    <pre tabIndex={0} aria-label={t('pluginDetail.unknownWritesRequest')}>
                      {item.inputJson}
                    </pre>
                    <Button
                      variant="outline"
                      disabled={reviewPending || pending}
                      onClick={() =>
                        void reviewUnknown({
                          action: 'resolve-unknown',
                          executionId: item.executionId,
                        })
                      }
                    >
                      {t('pluginDetail.unknownWritesResolve')}
                    </Button>
                  </div>
                ))}
              </section>
            )}
          </>
        ) : (
          <div className="plugin-detail-unavailable" role="status">
            <p>{t(`pluginManager.status.${plugin.status}`)}</p>
            <p>
              {t(
                plugin.status === 'pending-restart'
                  ? 'pluginManager.restartNotice'
                  : 'pluginDetail.enableHint',
              )}
            </p>
            {!plugin.enabled && (
              <Button disabled={pending} onClick={() => onToggle(plugin.id, true)}>
                {t('pluginDetail.enable')}
              </Button>
            )}
          </div>
        )}
        {!!plugin.skills?.length && (
          <section className="plugin-detail-skills" aria-labelledby="plugin-skills-title">
            <h2 id="plugin-skills-title">
              <ScrapbookIcon name="skill" fallback={Puzzle} aria-hidden="true" />
              {t('skills.pluginSection')}
            </h2>
            <ul>
              {plugin.skills.map((skill) => (
                <li key={skill.name}>
                  <ScrapbookIcon name="skill" fallback={Puzzle} aria-hidden="true" />
                  <span>{skill.title}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <footer className="plugin-detail-footer">
          <span>{plugin.id}</span>
          <span>{t('pluginDetail.localPlugin')}</span>
        </footer>
      </div>
    </section>
  );
}
