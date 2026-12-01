import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BriefcaseBusiness, ShieldCheck, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  EXTERNAL_AGENTS,
  type ExternalAgentId,
  type ExternalAgentStatus,
} from '../../../../shared/contracts/external-agents';
import type { SetTeamWorkProject, TeamWorkTask } from '../../../../shared/contracts/team-work';
import {
  permissionModeSchema,
  type PermissionMode,
  type Workspace,
  type WorkspaceSelection,
} from '../../../../shared/contracts/workspaces';
import { Select } from '../../components/ui/select';
import { WorkspaceSelector } from '../chat/workspace-selector';
import { TeamReadPermission, useTeamReadSettings } from './team-read-settings';

export function useTeamWorkAgent(services: DesktopApi, characterId: string, active: boolean) {
  const [agentId, setAgentId] = useState<ExternalAgentId | null>();
  const [activity, setActivity] = useState<'load' | 'save' | null>(null);
  const [failed, setFailed] = useState(false);
  const [changed, setChanged] = useState(0);
  const inFlight = useRef<'load' | 'save' | null>(null);
  const request = useCallback(
    async (operation: 'load' | 'save', next?: ExternalAgentId | null) => {
      if (inFlight.current) return;
      inFlight.current = operation;
      setActivity(operation);
      setFailed(false);
      try {
        const result =
          operation === 'save'
            ? await services.setTeamWorkAgent({ characterId, agentId: next ?? null })
            : await services.getTeamWorkAgent(characterId);
        setAgentId(result);
        if (operation === 'save') setChanged((revision) => revision + 1);
      } catch {
        setFailed(true);
      } finally {
        inFlight.current = null;
        setActivity(null);
      }
    },
    [characterId, services],
  );
  useEffect(() => {
    if (active) void request('load');
  }, [active, request]);
  return {
    agentId,
    busy: activity !== null,
    saving: activity === 'save',
    failed,
    changed,
    isSaving: () => inFlight.current === 'save',
    retry: () => void request('load'),
    select: (value: ExternalAgentId | null) => void request('save', value),
  };
}

export function TeamWorkControls({
  services,
  characterId,
  active,
  disabled,
  workspaceDisabled,
  workspace,
  permissionMode,
  projectError,
  onSelect,
  onPermissionChange,
  onRetry,
  agent,
}: {
  services: DesktopApi;
  characterId: string;
  active: boolean;
  disabled: boolean;
  workspaceDisabled: boolean;
  workspace: Workspace | null;
  permissionMode: PermissionMode | null;
  projectError: 'load' | 'save' | null;
  onSelect: (input: SetTeamWorkProject) => Promise<void>;
  onPermissionChange: (mode: PermissionMode | null) => void;
  onRetry: () => Promise<void>;
  agent: ReturnType<typeof useTeamWorkAgent>;
}) {
  const { t } = useTranslation('shell');
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null);
  const [failed, setFailed] = useState(false);
  const [agents, setAgents] = useState<ExternalAgentStatus[]>([]);
  const read = useTeamReadSettings(services, characterId);
  const readSettings = read.settings?.supported && !read.failed ? read.settings : null;
  const needsReadGrant = Boolean(workspace && readSettings && !readSettings.directory);
  const choices =
    workspace &&
    selection &&
    !selection.recent.some((item) => item.workspaceId === workspace.workspaceId)
      ? { ...selection, recent: [workspace, ...selection.recent] }
      : selection;
  const refresh = useCallback(async () => {
    try {
      setSelection(await services.getWorkspaces('work'));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [services]);
  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void services.getExternalAgents().then(
      (result) => {
        if (current) setAgents(result);
      },
      () => {
        if (current) setAgents([]);
      },
    );
    return () => {
      current = false;
    };
  }, [active, services]);

  async function selectWorkspace(project: Workspace | null) {
    const workspaceId = project?.workspaceId ?? null;
    if (
      workspace?.workspaceId === workspaceId &&
      projectError !== 'save' &&
      !(project && readSettings)
    )
      return;
    await onSelect({
      characterId,
      workspaceId,
      ...(project && readSettings
        ? {
            readProject: {
              root: project.root,
              revision: project.revision ?? 0,
              accessRevision: readSettings.revision,
            },
          }
        : {}),
    });
    await read.refresh();
  }
  return (
    <>
      <div className="team-settings-row">
        <span>{t('chat.team.dispatchProject')}</span>
        <WorkspaceSelector
          selection={choices}
          selected={workspace}
          disabled={workspaceDisabled || read.pending || (!read.settings && !read.failed)}
          onSelect={(_id, project) => selectWorkspace(project)}
          onRefresh={refresh}
          projectsOnly
          onClear={() => void selectWorkspace(null)}
          menuDescription={
            readSettings
              ? t(
                  needsReadGrant
                    ? 'chat.team.readWorkspaceReconfirm'
                    : 'chat.team.readWorkspaceScope',
                )
              : undefined
          }
        />
      </div>
      {failed && (
        <button className="cy-composer__footer-button" type="button" onClick={() => void refresh()}>
          {t('chat.team.retryWorkProjects')}
        </button>
      )}
      {projectError === 'load' && (
        <button className="cy-composer__footer-button" type="button" onClick={() => void onRetry()}>
          {t('chat.team.retryWorkProjectPreference')}
        </button>
      )}
      {projectError === 'save' && <span role="status">{t('chat.team.workProjectSaveFailed')}</span>}
      <TeamReadPermission read={read} disabled={workspaceDisabled} />
      {workspace && agent.agentId === null && (
        <div className="team-settings-row">
          <span>{t('chat.team.workPermission')}</span>
          <div className="chat-composer-select" data-permission-mode={permissionMode ?? undefined}>
            <Select<PermissionMode | 'default'>
              aria-label={t('chat.team.workPermission')}
              className="chat-composer-select-trigger"
              contentClassName="chat-permission-select-content"
              value={permissionMode ?? 'default'}
              disabled={disabled}
              icon={<ShieldCheck aria-hidden="true" className="size-icon-md" />}
              options={[
                {
                  value: 'default',
                  label: selection
                    ? t('chat.team.defaultWorkPermissionWithMode', {
                        mode: t(`chat.permission_${selection.defaultPermissionMode ?? 'auto'}`),
                      })
                    : t('chat.team.defaultWorkPermission'),
                },
                ...permissionModeSchema.options.map((mode) => ({
                  value: mode,
                  label: t(`chat.permission_${mode}`),
                  ...(mode === 'full' ? { className: 'ui-select-item-full-access' } : {}),
                })),
              ]}
              onValueChange={(mode) => onPermissionChange(mode === 'default' ? null : mode)}
            />
          </div>
        </div>
      )}
      <div className="team-settings-row">
        <span>{t('chat.team.dispatchAgent')}</span>
        <div className="chat-composer-select">
          <Select<ExternalAgentId | 'limea'>
            aria-label={t('chat.team.dispatchAgent')}
            className="chat-composer-select-trigger"
            contentClassName="chat-permission-select-content"
            value={agent.agentId === null ? 'limea' : agent.agentId}
            placeholder={t(
              agent.failed ? 'chat.team.externalAgents.unknownSelection' : 'chat.team.loading',
            )}
            disabled={disabled || agent.busy || agent.agentId === undefined}
            icon={<Terminal aria-hidden="true" className="size-icon-md" />}
            options={[
              { value: 'limea', label: 'LimeA' },
              ...EXTERNAL_AGENTS.map(({ id, name }) => {
                const status = agents.find((item) => item.engine === id);
                return {
                  value: id,
                  label: name,
                  description:
                    status?.availability === 'available'
                      ? t(`chat.team.externalAgents.authentication.${status.authentication}`)
                      : t(
                          `chat.team.externalAgents.availability.${status?.availability ?? 'unchecked'}`,
                        ),
                };
              }),
            ]}
            onValueChange={(value) => agent.select(value === 'limea' ? null : value)}
          />
        </div>
      </div>
      {agent.failed ? (
        <button className="cy-composer__footer-button" type="button" onClick={agent.retry}>
          {t('chat.team.externalAgents.retrySelection')}
        </button>
      ) : agent.agentId ? (
        <p className="team-settings-agent-note">{t('chat.team.externalAgents.requiresFull')}</p>
      ) : null}
    </>
  );
}

const terminalStatuses: readonly TeamWorkTask['status'][] = [
  'completed',
  'failed',
  'cancelled',
  'interrupted',
];

export function useTeamWorkTasks(
  services: DesktopApi,
  characterId: string,
  sessionId: string | null,
  active: boolean,
  running: boolean,
) {
  const [tasks, setTasks] = useState<TeamWorkTask[]>([]);
  useEffect(() => {
    if (!active || !sessionId) return;
    let closed = false;
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hasActiveTasks = true;
    const refresh = async () => {
      const request = ++revision;
      clearTimeout(timer);
      try {
        const snapshot = await services.listTeamWorkTasks(characterId);
        if (closed || request !== revision) return;
        setTasks(snapshot);
        hasActiveTasks = snapshot.some((task) => !terminalStatuses.includes(task.status));
      } catch {
        // 保留上次确认的回执，后台短暂不可用时继续等候活动任务的状态。
      }
      if (!closed && request === revision && (running || hasActiveTasks))
        timer = setTimeout(() => void refresh(), 1000);
    };
    const unsubscribe = services.onChatEvent((event) => {
      if (event.type === 'session-inputs-changed' && event.sessionId === sessionId) void refresh();
    });
    void refresh();
    return () => {
      closed = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [active, characterId, running, services, sessionId]);
  return tasks.filter(
    (task) => task.sourceSessionId === sessionId && task.characterId === characterId,
  );
}

export function TeamWorkReceipt({
  task,
  onOpenWork,
}: {
  task: TeamWorkTask;
  onOpenWork: (sessionId: string) => void;
}) {
  const { t } = useTranslation('shell');
  const sessionId = task.workSessionId;
  const launchFailure =
    !sessionId &&
    task.status === 'failed' &&
    (task.result === 'project-unavailable' ||
      task.result === 'model-unavailable' ||
      task.result === 'dispatch-failed')
      ? t(`chat.team.workLaunchFailure.${task.result}`)
      : null;
  return (
    <article className="team-bubble team-work-receipt" aria-label={task.title}>
      <header>
        <BriefcaseBusiness aria-hidden="true" />
        <strong>{task.title}</strong>
      </header>
      <p className="team-work-receipt-status">
        <span>{t(`chat.team.workStatus.${task.status}`)}</span>
        <span>{t(`chat.permission_${task.permissionMode}`)}</span>
        {task.externalAgentId && (
          <span>{EXTERNAL_AGENTS.find(({ id }) => id === task.externalAgentId)?.name}</span>
        )}
      </p>
      {task.progress && (
        <p className="team-work-receipt-status">
          {t('chat.team.workProgress', {
            completed: task.progress.done,
            total: task.progress.total,
          })}
        </p>
      )}
      {task.deliveryIssue && (
        <p className="team-work-receipt-status">
          {t(`chat.team.workDeliveryIssue.${task.deliveryIssue}`)}
        </p>
      )}
      {task.result && <p className="team-work-receipt-result">{launchFailure ?? task.result}</p>}
      {sessionId && (
        <button type="button" className="team-member-mention" onClick={() => onOpenWork(sessionId)}>
          {t('chat.team.openWorkTask')}
          <ArrowUpRight aria-hidden="true" />
        </button>
      )}
    </article>
  );
}
