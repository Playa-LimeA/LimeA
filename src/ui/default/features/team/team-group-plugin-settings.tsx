import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  TeamGroupPluginGroup,
  TeamGroupPluginGroupStatus,
  TeamGroupPluginTool,
  TeamGroupResult,
} from '../../../../shared/contracts/team-group';
import { Switch } from '../../components/ui/switch';

const statusTextKeys = {
  'not-installed-or-disabled': 'chat.team.groupChat.pluginToolsNotInstalledOrDisabled',
  'not-connected': 'chat.team.groupChat.pluginToolsNotConnected',
  'ordinary-grant-required': 'chat.team.groupChat.pluginToolsOrdinaryGrantRequired',
  'pending-restart': 'chat.team.groupChat.pluginToolsPendingRestart',
  'load-failed': 'chat.team.groupChat.pluginToolsLoadFailed',
  'reauthorization-required': 'chat.team.groupChat.pluginToolsReauthorizationRequired',
} as const satisfies Record<Exclude<TeamGroupPluginGroupStatus, 'available'>, string>;

const scopeNoteKeys = {
  'github-write': 'chat.team.groupChat.pluginToolGithubWriteScope',
  'dida365-list-tasks': 'chat.team.groupChat.pluginToolDida365ListTasksScope',
  'notion-request-write': 'chat.team.groupChat.pluginToolNotionRequestWriteScope',
} as const satisfies Record<NonNullable<TeamGroupPluginTool['scopeNote']>, string>;

export function TeamGroupPluginSettings({
  roomId,
  services,
}: {
  roomId: string;
  services: DesktopApi;
}) {
  const { t } = useTranslation('shell');
  const heading = useId();
  const [groups, setGroups] = useState<TeamGroupPluginGroup[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const working = useRef(false);

  const apply = useCallback((result: TeamGroupResult, revision: number) => {
    if (request.current !== revision) return;
    setFailed(result.kind !== 'plugin-tools');
    if (result.kind === 'plugin-tools') setGroups(result.groups);
  }, []);

  const refresh = useCallback(async () => {
    if (working.current) return;
    const revision = ++request.current;
    try {
      apply(await services.teamGroup({ op: 'pluginTools', roomId }), revision);
    } catch {
      if (request.current === revision) setFailed(true);
    }
  }, [apply, roomId, services]);

  useEffect(() => {
    void refresh();
    const unsubscribe = services.onTeamGroupChanged((change) => {
      if (change.roomId === roomId && change.pluginTools) void refresh();
    });
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      request.current += 1;
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh, roomId, services]);

  async function toggle(tool: TeamGroupPluginTool, allowed: boolean) {
    if (working.current) return;
    working.current = true;
    const revision = ++request.current;
    setSaving(true);
    setFailed(false);
    try {
      const result = await services.teamGroup({
        op: 'setPluginTool',
        roomId,
        toolName: tool.toolName,
        allowed,
        expectedConnection: tool.consentRevision,
      });
      if (result.kind === 'error') {
        const current = await services.teamGroup({ op: 'pluginTools', roomId });
        apply(current, revision);
        if (request.current === revision) setFailed(true);
      } else apply(result, revision);
    } catch {
      if (request.current === revision) setFailed(true);
    } finally {
      working.current = false;
      if (request.current === revision) setSaving(false);
    }
  }

  return (
    <section className="team-group-plugin-settings" aria-labelledby={heading}>
      <h3 id={heading}>{t('chat.team.groupChat.pluginToolsTitle')}</h3>
      <p>{t('chat.team.groupChat.pluginToolsScope')}</p>
      {failed && <p role="alert">{t('chat.team.groupChat.pluginToolsError')}</p>}
      {groups?.map((group) => (
        <div key={group.pluginId} className="team-group-plugin-group">
          <h4>{group.pluginName}</h4>
          {group.status !== 'available' ? (
            <p className="team-group-plugin-status">
              {t(statusTextKeys[group.status], { name: group.pluginName })}
            </p>
          ) : (
            <ul className="team-follow-up-list">
              {group.tools.map((tool) => (
                <li key={tool.toolName}>
                  <div className="team-group-plugin-tool-meta">
                    <span>{tool.title}</span>
                    {tool.scopeNote && (
                      <p className="team-group-plugin-tool-note">
                        {t(scopeNoteKeys[tool.scopeNote])}
                      </p>
                    )}
                  </div>
                  <Switch
                    aria-label={`${group.pluginName} · ${tool.title}`}
                    checked={tool.allowed}
                    disabled={saving || !tool.available}
                    onCheckedChange={(allowed) => void toggle(tool, allowed)}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  );
}
