import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { StartChatRunInput } from '../../shared/contracts/chat.ts';
import type { BackendModelContext } from '../../shared/protocol/backend.ts';
import {
  teamWorkDispatchInputSchema,
  teamWorkStatusInputSchema,
  type TeamWorkPending,
} from '../../shared/contracts/team-work.ts';
import type { TeamWorkStore } from '../ports/team-work-store.ts';
import { errorCode } from './session-input-service.ts';

export function createTeamWorkService(options: {
  store: TeamWorkStore;
  resolveModel: (selection?: {
    profileId: string;
    offeringId: string;
  }) => Promise<BackendModelContext | null>;
  startWork: (
    taskId: string,
    input: StartChatRunInput,
    model: BackendModelContext,
    projectBinding?: import('../../shared/contracts/workspaces.ts').ProjectBinding,
  ) => Promise<unknown>;
  startExternalWork?: (task: TeamWorkPending) => Promise<unknown>;
  changed: (sessionId: string) => void;
  wake: (sessionId: string) => void;
}) {
  const launches = new Map<string, Promise<void>>();
  let closed = false;

  async function deliverNotices() {
    if (closed) return;
    for (const sessionId of await options.store.enqueueTeamWorkNotices()) {
      options.changed(sessionId);
      options.wake(sessionId);
    }
  }

  async function start(task: TeamWorkPending, prepared?: BackendModelContext | null) {
    const current = await options.store.teamWorkForRun(task.sourceRunId);
    if (!current || current.taskId !== task.taskId || current.status !== 'queued') return;
    try {
      if (current.external) {
        if (closed) return;
        if (!options.startExternalWork) {
          await options.store.failTeamWork(task.taskId, 'external-work-unavailable');
          return;
        }
        await options.startExternalWork(current);
        return;
      }
      const model =
        prepared === undefined
          ? await options.resolveModel(
              task.profileId && task.offeringId
                ? { profileId: task.profileId, offeringId: task.offeringId }
                : undefined,
            )
          : prepared;
      if (
        !model ||
        model.connection.offeringId !== task.offeringId ||
        (task.profileId && model.selection?.profileId !== task.profileId)
      ) {
        await options.store.failTeamWork(task.taskId, 'model-unavailable');
        return;
      }
      if (closed) return;
      await options.startWork(
        task.taskId,
        {
          sessionId: null,
          conversationMode: 'work',
          content: task.instructions,
          requestKey: task.requestKey,
          workspaceId: task.workspaceId,
          permissionMode: task.permissionMode,
        },
        model,
        current.projectBinding,
      );
    } catch (error) {
      // A returned error after admission must not replace the persisted Work run.
      const code = errorCode(error);
      const reason =
        code === 'team-work-project' || code === 'workspace-missing' || code === 'workspace-invalid'
          ? 'project-unavailable'
          : code === 'model-not-configured' || code === 'model-unavailable'
            ? 'model-unavailable'
            : code.startsWith('external-work-')
              ? code
              : 'dispatch-failed';
      await options.store.failTeamWork(task.taskId, reason);
    } finally {
      options.changed(task.sourceSessionId);
      await deliverNotices();
    }
  }

  function launch(task: TeamWorkPending, model?: BackendModelContext | null) {
    if (closed) return Promise.resolve();
    const current = launches.get(task.taskId);
    if (current) return current;
    const promise = start(task, model).finally(() => launches.delete(task.taskId));
    launches.set(task.taskId, promise);
    return promise;
  }

  const tools: ToolDefinition[] = [
    {
      name: 'TeamWorkDispatch',
      inputSchema: teamWorkDispatchInputSchema,
      effectSource: 'team-work-dispatch',
      requiresWriteOutcomeConfirmation: true,
      description:
        'Dispatch one explicit user assignment to the selected Work project. Describe the goal and completion criteria. If the user requests a different permission mode for this task, ask them to select it in the composer and supply the requested permissionMode for the host to verify. A text request is not a permission selection. Omit permissionMode only when the user has not requested an override. A receipt registers the work; use TeamWorkStatus for its actual state.',
      async execute(raw, scope) {
        if (!scope.executionId) throw new Error('team-work-execution-missing');
        scope.signal.throwIfAborted();
        const input = teamWorkDispatchInputSchema.parse(raw);
        const external = scope.runId
          ? await options.store.getTeamWorkExternalSelection(scope.runId)
          : null;
        const model = external ? null : await options.resolveModel().catch(() => null);
        scope.signal.throwIfAborted();
        const task = await options.store.registerTeamWork(scope.executionId, input, {
          profileId: model?.selection?.profileId ?? null,
          offeringId: model?.connection.offeringId ?? null,
        });
        options.changed(task.sourceSessionId);
        await launch(task, model);
        return { type: 'team-work-task', taskId: task.taskId };
      },
    },
    {
      name: 'TeamWorkStatus',
      inputSchema: teamWorkStatusInputSchema,
      description:
        'Read actual progress, outstanding questions or approvals, and outcomes of Work tasks dispatched from this private chat. Use taskId from a dispatch receipt when known. This does not start any work.',
      async execute(raw, scope) {
        if (!scope.sessionId) throw new Error('team-work-session-missing');
        const { taskId } = teamWorkStatusInputSchema.parse(raw);
        const tasks = await options.store.listTeamWorkTasks(scope.sessionId);
        return {
          type: 'team-work-status',
          tasks: tasks
            .filter((task) => !taskId || task.taskId === taskId)
            .slice(0, 12)
            .map((task) => ({ ...task, result: task.result?.slice(0, 1200) ?? null })),
        };
      },
    },
  ];

  return {
    tools,
    deliverNotices,
    async recover() {
      if (closed) return;
      for (const task of await options.store.pendingTeamWork()) await launch(task);
      await deliverNotices();
    },
    async dispose() {
      closed = true;
      await Promise.allSettled(launches.values());
    },
  };
}
