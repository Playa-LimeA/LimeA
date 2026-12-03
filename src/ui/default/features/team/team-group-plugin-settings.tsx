import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { TeamGroupPluginTool, TeamGroupResult } from '../../../../shared/contracts/team-group';
import { Switch } from '../../components/ui/switch';

export function TeamGroupPluginSettings({
  roomId,
  services,
}: {
  roomId: string;
  services: DesktopApi;
}) {
  const { t } = useTranslation('shell');
  const heading = useId();
  const [tools, setTools] = useState<TeamGroupPluginTool[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const working = useRef(false);

  const apply = useCallback((result: TeamGroupResult, revision: number) => {
    if (request.current !== revision) return;
    setFailed(result.kind !== 'plugin-tools');
    if (result.kind === 'plugin-tools') setTools(result.tools);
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
      {tools && !tools.some((tool) => tool.available) && (
        <p>{t('chat.team.groupChat.pluginToolsUnavailable')}</p>
      )}
      {failed && <p role="alert">{t('chat.team.groupChat.pluginToolsError')}</p>}
      {Boolean(tools?.length) && (
        <ul className="team-follow-up-list">
          {tools?.map((tool) => (
            <li key={tool.toolName}>
              <span>{tool.title}</span>
              <Switch
                aria-label={tool.title}
                checked={tool.allowed}
                disabled={saving || !tool.available}
                onCheckedChange={(allowed) => void toggle(tool, allowed)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
