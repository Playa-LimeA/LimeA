import { explicitDesktopIntent } from '../computer-use/discovery.ts';
import { pluginPromptDisplayText } from '../../shared/plugin-prompt.ts';
import {
  isTeamHostInput,
  isTeamOnboardingInput,
  isTeamScheduleInput,
  teamNoticeKind,
} from '../../shared/contracts/team-notice.ts';
import {
  externalWorkBindingSchema,
  isTeamWorkInput,
  isTeamWorkQuestion,
  type ExternalTeamWorkSelection,
  type ExternalWorkBinding,
  type TeamWorkPending,
} from '../../shared/contracts/team-work.ts';
import type { ExternalWorkStore } from '../ports/external-work-store.ts';
import type { StartExternalRun } from '../../harness/core/run-types.ts';
import {
  isTeamDirectSession,
  teamDirectInputSchema,
  type TeamDirectInput,
} from '../../shared/contracts/team-direct.ts';
import { teamDirectSessionId } from './team-direct-session.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import type { TeamGroupRunRef } from '../../shared/contracts/team-group.ts';
import type { TeamGroupClaim } from '../ports/team-group-store.ts';
import {
  teamGroupHistory,
  teamGroupModelContent,
  requiredGroupInputTokens,
  type GroupSchedulePromptContext,
} from './team-group-history.ts';
import { messageInputContextSchema } from '../../shared/contracts/message-input-context.ts';
import { modelInputContent } from './message-input-context.ts';
import { pluginToolNameSchema } from '../../shared/contracts/tools/plugin.ts';
import {
  ACTIVE_CONVERSATION_MODES,
  modeAllowsTool,
  type ActiveConversationMode,
} from '../../shared/conversation-modes.ts';
import type { CommandService } from '../commands/command-service.ts';
import type { ShellSnapshot } from '../../shared/contracts/commands.ts';
import { randomUUID } from 'node:crypto';
import { sessionIdForRequest } from './request-session-id.ts';
import { z } from 'zod';
import type { ModelDriver, RunController } from '../../harness/index.ts';
import type {
  ChatMessage,
  ModelReasoningOverride,
  StartChatRunInput,
  StartChatRunResult,
} from '../../shared/contracts/chat.ts';
import type { ModelConnection } from '../../integrations/models/model-factory.ts';
import { listModelServices } from '../models/model-service-catalog.ts';
import type { ConversationStream } from './conversation-stream.ts';
import {
  MAX_CONTEXT_COMPACTION_REQUESTS,
  type ContextCompactionBudget,
} from './context-compaction.ts';
import {
  createHistoryReader,
  createManualHistoryCompactor,
  type HistoryReaderOptions,
} from './chat-history.ts';
import { maintainRunContext } from './context-maintenance.ts';
import { createConversationCommandRunStage } from './conversation-command-run.ts';

import type { WorkspaceService } from '../projects/workspaces.ts';
import {
  permissionModeSchema,
  projectRevisionSchema,
  type ProjectBinding,
} from '../../shared/contracts/workspaces.ts';
import { DEFAULT_USER_PROFILE, type UserProfile } from '../../shared/contracts/user-profile.ts';

const startInputSchema = z
  .object({
    pluginTool: pluginToolNameSchema.optional(),
    inputContext: messageInputContextSchema.optional(),
    sessionId: z.string().min(1).max(128).nullable(),
    conversationMode: z.enum(ACTIVE_CONVERSATION_MODES).optional(),
    requestKey: z.string().min(1).max(128),
    computerTicket: z.string().uuid().optional(),
    characterId: z.string().min(1).max(128).optional(),
    workspaceId: z.string().min(1).max(128).optional(),
    projectRevision: projectRevisionSchema.optional(),
    permissionMode: permissionModeSchema.optional(),
    content: z.string().refine((value) => bytes(value) <= 1_048_576),
    attachmentDraftId: z.string().uuid().optional(),
    attachmentIds: attachmentIdsSchema.optional(),
    // 隐式不变式：只有 UI 提交路径会携带 reasoningLevel；程序化调用方（命令通知
    // 续跑、定时任务派发）一律不传、回落会话活值。这是「无效档位静默回退」决议
    // 成立的前提——若将来开放显式传参的 API/插件入口，须同步引入档位来源标记
    // （显式传参拒绝 / 会话携带回退），否则调用方会被静默改写而不自知。
    reasoningLevel: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
      .optional(),
  })
  .strict()
  .refine((value) => !value.attachmentDraftId || Boolean(value.attachmentIds?.length));

// 普通消息需要正文或附件。已受理的纯压缩命令允许空正文。
const startMessageInputSchema = startInputSchema.refine(
  (value) => value.content.trim().length > 0 || (value.attachmentIds?.length ?? 0) > 0,
);

import { ChatServiceError } from './errors.ts';
import { attachmentIdsSchema } from '../../shared/contracts/attachments.ts';
import { userModelContent } from './user-model-content.ts';
import { runVisibleToSession } from './branch-access.ts';
import { sideChatReferenceMessages } from './side-chat.ts';
import type { SideChatTurnReference } from '../ports/side-chat-store.ts';
import { estimateContextTokens } from '../../shared/context-usage.ts';
export { ChatServiceError } from './errors.ts';

export type ChatModelConnection = ModelConnection & {
  reasoningOverride?: ModelReasoningOverride;
  contextWindow?: number;
};

/** 纯附件消息没有正文时，用占位标题；界面随后可按会话改名。 */
function attachmentTitle(input: StartChatRunInput): string {
  return input.attachmentIds?.length ? '附件' : '';
}

function titleFrom(content: string): string {
  const firstLine = pluginPromptDisplayText(content).split(/\r?\n/, 1)[0]?.trim() ?? '';
  return [...firstLine].slice(0, 72).join('') || '新会话';
}

function bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

/** 逐字段比对连接快照；settings/映射是 IPC 传输的同构对象，序列化比对足够。 */
export function sameConnection(left: ChatModelConnection, right: ChatModelConnection): boolean {
  return (
    left.offeringId === right.offeringId &&
    left.apiKey === right.apiKey &&
    left.protocol === right.protocol &&
    left.baseURL === right.baseURL &&
    left.nativeWebSearch === right.nativeWebSearch &&
    left.imageInputEnabled === right.imageInputEnabled &&
    left.contextWindow === right.contextWindow &&
    JSON.stringify(left.settings ?? null) === JSON.stringify(right.settings ?? null) &&
    JSON.stringify(left.reasoningOverride ?? null) ===
      JSON.stringify(right.reasoningOverride ?? null) &&
    JSON.stringify(left.userDisabled ?? null) === JSON.stringify(right.userDisabled ?? null) &&
    JSON.stringify(left.dynamicModel ?? null) === JSON.stringify(right.dynamicModel ?? null)
  );
}

export interface InternalRunContext {
  projectBinding?: ProjectBinding;
  teamDirect?: true;
  teamWorkSelection?: import('../../shared/contracts/team-work.ts').TeamWorkSelection;
  teamWorkTaskId?: string;
  externalAuthorizationId?: string;
  conversationCommand?: import('../ports/conversation-command-store.ts').ConversationCommandAttempt;
  agentTask?: import('../../shared/contracts/subagents.ts').AgentTask;
  origin?: 'automation';
  /** 侧聊运行：本轮引用的主聊范围。侧聊不开放任何工具，由 Driver 变体与装配层授权共同保证。 */
  sideChat?: SideChatTurnReference;
}
/** 独立对话入口使用各自的系统提示与工具范围。 */
export type ModelDriverVariant =
  | 'computer'
  | 'side-chat'
  | 'team-direct'
  | 'team-group'
  | 'team-notice'
  | 'team-consult'
  | 'team-reply'
  | 'team-schedule'
  | 'team-work-question'
  | 'team-onboarding'
  | 'team-work-result'
  | 'team-dispatched-work';
const teamNoticeVariants = {
  note: 'team-notice',
  ask: 'team-consult',
  reply: 'team-reply',
} as const;

export interface ExternalWorkPreparation {
  selection: ExternalTeamWorkSelection;
  binding: ExternalWorkBinding | null;
  workspaceId: string;
  workspaceRoot: string;
  projectRevision: number;
}

export interface ExternalRunExecution {
  projectKey: string;
  accountId: string | null;
  execute: StartExternalRun['execute'];
}

export function createChatService(
  options: HistoryReaderOptions & {
    offerComputer?: (
      run: import('../../harness/ports/run-store.ts').RunRecord,
      content: string,
      route: string,
      vision: boolean,
    ) => boolean;
    computerState?: (id: string) => 'active' | 'denied' | undefined;
    onRunAdmitted?: (
      run: import('../../harness/ports/run-store.ts').RunRecord,
      connection: ChatModelConnection,
      profile: UserProfile,
      internal?: InternalRunContext,
      directUserSend?: boolean,
      computer?: {
        ticket: string;
        vision: boolean;
        route: string;
        signal?: AbortSignal | undefined;
      },
    ) => Promise<void>;
    prepareAutoTitle?: (
      content: string,
    ) => ((run: import('../../harness/ports/run-store.ts').RunRecord) => void) | undefined;
    onSuggestionRunAdmitted?: (run: import('../../harness/ports/run-store.ts').RunRecord) => void;
    loadProjectInstructions?: (
      workspaceRoot: string,
      signal: AbortSignal,
    ) => Promise<string | undefined>;
    isInternalSession?: (sessionId: string) => Promise<boolean>;
    canStartTeamGroupReply?: (reply: TeamGroupRunRef) => Promise<boolean>;
    /** 发送前核对本条消息的附件图片并返回快照摘要；由图片服务实现。 */
    checkAttachmentImages?: (input: {
      draftId?: string;
      inputId?: string;
      attachmentIds: readonly string[];
      imageInputSupported: boolean;
      route?: import('../../harness/ports/image-request.ts').ModelImageRoute | undefined;
      signal: AbortSignal;
    }) => Promise<Record<string, string> | undefined>;
    commands?: CommandService;
    runs: RunController;
    createModelDriver: (
      connection: ChatModelConnection,
      reasoningLevel?: string,
      userProfile?: UserProfile,
      shellSnapshot?: ShellSnapshot,
      runId?: string,
      searchPlan?: import('../../shared/contracts/web-search.ts').SearchPlan,
      conversationMode?: ActiveConversationMode,
      variant?: ModelDriverVariant,
      groupScheduleContext?: GroupSchedulePromptContext,
      groupPluginTools?: readonly import('../../harness/ports/tool.ts').ToolDefinition[],
      groupTextOnlyRetry?: true,
    ) => ModelDriver | Promise<ModelDriver>;
    characterSnapshots?: boolean;
    stream?: ConversationStream;
    workspaces?: WorkspaceService;
    externalWork?: {
      store: Pick<
        ExternalWorkStore,
        'getExternalWorkBinding' | 'findExternalWorkRun' | 'requestExternalRunStop'
      >;
      prepare(input: ExternalWorkPreparation): Promise<ExternalRunExecution>;
    };
    /** step 边界现读模型连接与会话思考档位；宿主注入，未注入时整轮复用首步 Driver。 */
    resolveStepModel?: (sessionId: string) => Promise<{
      connection: ChatModelConnection;
      reasoningLevel?: string;
    } | null>;
  },
) {
  const pendingStarts = new Set<Promise<unknown>>();
  let disposed = false;
  let disposal: Promise<void> | undefined;

  const loadMessage = async (messageId: string): Promise<ChatMessage> => {
    const value = await options.conversations.getMessage(messageId);
    if (!value) throw new ChatServiceError('message-missing', '会话消息不存在');
    return value;
  };

  const readHistory = createHistoryReader(options, loadMessage);
  const manualCompactor = createManualHistoryCompactor(options, loadMessage);

  const startTeamGroupRun = (
    claim: TeamGroupClaim,
    connection: ChatModelConnection,
    profile: UserProfile = DEFAULT_USER_PROFILE,
  ) => {
    const { canStartTeamGroupReply } = options;
    const startReply = async () => {
      if (disposed || !canStartTeamGroupReply || !isTeamGroupSessionId(claim.sessionId))
        throw new ChatServiceError('team-group-unavailable', '群回复入口不可用');
      const teamGroupReply = {
        replyId: claim.replyId,
        attempt: claim.attempt,
        generation: claim.generation,
      };
      const groupScheduleContext =
        claim.scheduleMembers && claim.scheduleAnchorAt !== undefined
          ? {
              members: claim.scheduleMembers,
              anchorAt: claim.scheduleAnchorAt,
              requiredTokens: requiredGroupInputTokens(claim),
            }
          : undefined;
      const createDriver = (
        runId?: string,
        pluginTools?: readonly import('../../harness/ports/tool.ts').ToolDefinition[],
      ) =>
        options.createModelDriver(
          connection,
          undefined,
          profile,
          undefined,
          runId,
          undefined,
          'chat',
          'team-group',
          groupScheduleContext,
          pluginTools,
          claim.textOnlyRetry,
        );
      const model = await createDriver();
      const modelContent = teamGroupModelContent(claim, model);
      return options.runs.start({
        teamGroupReply,
        allowGroupSchedule: !!groupScheduleContext,
        ...(claim.pluginToolsAllowed ? { allowGroupPlugins: true } : {}),
        sessionId: claim.sessionId,
        requestKey: claim.requestKey,
        content: claim.content,
        ...(modelContent !== claim.content ? { modelContent } : {}),
        modelRef: connection.offeringId,
        characterId: claim.characterId,
        conversationMode: 'chat',
        createSession: true,
        title: titleFrom(claim.content),
        model,
        admitted: async (run) => {
          if (!(await canStartTeamGroupReply(teamGroupReply))) options.runs.cancel(run.runId);
        },
        beforeReply: async () => ({
          kind: (await canStartTeamGroupReply(teamGroupReply)) ? 'reply' : 'cancelled',
        }),
        ...(options.characterSnapshots || claim.pluginToolsAllowed
          ? {
              prepareModel: (runId, _searchPlan, _step, pluginTools) =>
                Promise.resolve(createDriver(runId, pluginTools)),
            }
          : {}),
        loadInputMessage: async (_inputId, context) => teamGroupModelContent(claim, context.model),
        loadHistory: async (_inputId, context) => teamGroupHistory(claim, context.model),
      });
    };
    const request = startReply();
    pendingStarts.add(request);
    void request.then(
      () => pendingStarts.delete(request),
      () => pendingStarts.delete(request),
    );
    return request;
  };

  const start = async (
    input: StartChatRunInput,
    connection: ChatModelConnection,
    userProfile: UserProfile = DEFAULT_USER_PROFILE,
    notificationExecutions?: string[],
    internal?: InternalRunContext,
    queuedInput?: { inputId: string; version: number; generation: number },
    attachmentOwnerKey?: string,
    directUserSend = false,
  ): Promise<StartChatRunResult> => {
    const command = internal?.conversationCommand;
    const parsed = (command ? startInputSchema : startMessageInputSchema).safeParse(input);
    if (!parsed.success)
      throw new ChatServiceError('invalid-chat-input', '消息不能为空或超过 1 MiB');
    // 宽松空值检查下 zod 推断会把可空输入字段标成可选，断言回契约类型，运行时不变。
    input = parsed.data as StartChatRunInput;
    if (
      input.sessionId &&
      (await options.externalWork?.store.getExternalWorkBinding(input.sessionId))
    )
      throw new ChatServiceError('external-work-route-required', '该会话需要绑定的外部执行器');
    const requestAutoTitle =
      !input.sessionId && !internal && !queuedInput && !notificationExecutions && !input.pluginTool
        ? options.prepareAutoTitle?.(input.content)
        : undefined;
    if (input.inputContext) {
      if (internal || notificationExecutions || input.pluginTool)
        throw new ChatServiceError('knowledge-context-unavailable', '此入口不支持知识库任务');
    }
    const attachmentIds = input.attachmentIds ?? [];
    // 手动发送的附件来自页面草稿；普通队列派发的附件来自待发项。
    const queuedAttachments = Boolean(queuedInput) && !input.attachmentDraftId;
    if (attachmentIds.length) {
      if (
        (internal && (!internal.teamDirect || queuedInput)) ||
        notificationExecutions ||
        (!queuedAttachments && (!attachmentOwnerKey || !input.attachmentDraftId))
      )
        throw new ChatServiceError('attachment-unavailable', '此入口不支持附件');
    }
    const modelContent = modelInputContent(input.content, input.inputContext);
    if (new TextEncoder().encode(modelContent).byteLength > 1_048_576)
      throw new ChatServiceError('invalid-chat-input', '消息与任务信息不能超过 1 MiB');
    // 工厂只校验和创建适配器；网络请求由内核在运行记录提交后发起。
    const existingSession = input.sessionId
      ? await options.conversations.getSession(input.sessionId)
      : null;
    if (
      input.sessionId &&
      !internal?.agentTask &&
      !internal?.sideChat &&
      !internal?.teamDirect &&
      (isTeamGroupSessionId(input.sessionId) ||
        (await options.isInternalSession?.(input.sessionId)))
    )
      throw new ChatServiceError('session-missing', '内部会话不接受直接运行');
    const conversationMode = input.conversationMode ?? existingSession?.conversationMode ?? 'work';
    if (existingSession && conversationMode !== (existingSession.conversationMode ?? 'work'))
      throw new ChatServiceError('conversation-mode-conflict', '会话模式不能更改');
    // 档位取值：本次提交值优先（用户刚改完滑块立即发送时，提交 IPC 与保存 IPC 无顺序
    // 保证，提交值是更新的真相），未携带档位时回落会话活值（通知续跑等无界面路径）。
    // 提交值会随运行固化进会话：模型 A 切到 B 再切回 A 时，A 下原有的档位不自动恢复
    // （活值跟随最后一次提交），这是「界面显示的就是当前生效值」的既定取舍。
    const reasoningLevel =
      input.reasoningLevel ??
      (internal?.agentTask ? undefined : (existingSession?.reasoningLevel ?? undefined));
    const snapshotMode =
      existingSession?.workspaceBoundAt != null
        ? (existingSession.permissionMode ?? 'request')
        : (input.permissionMode ??
          (await options.conversations.getDefaultPermission?.()) ??
          'auto');
    const sideChat = internal?.sideChat;
    if (sideChat && input.pluginTool)
      throw new ChatServiceError('side-chat-tools-unavailable', '侧边对话不开放工具');
    if (
      input.computerTicket &&
      (!directUserSend ||
        !input.sessionId ||
        isTeamDirectSession(input.sessionId) ||
        internal ||
        queuedInput ||
        notificationExecutions ||
        input.pluginTool ||
        input.inputContext ||
        attachmentIds.length ||
        conversationMode !== 'work' ||
        !input.content.trim() ||
        !options.onRunAdmitted ||
        !options.characterSnapshots)
    )
      throw new ChatServiceError('invalid-chat-input', '请在工作区主会话中直接发送电脑任务');
    const variant: ModelDriverVariant | undefined = input.computerTicket
      ? 'computer'
      : internal?.teamDirect
        ? queuedInput
          ? isTeamWorkInput(queuedInput.inputId)
            ? isTeamWorkQuestion(queuedInput.inputId)
              ? 'team-work-question'
              : 'team-work-result'
            : isTeamOnboardingInput(queuedInput.inputId)
              ? 'team-onboarding'
              : isTeamScheduleInput(queuedInput.inputId)
                ? 'team-schedule'
                : teamNoticeVariants[teamNoticeKind(queuedInput.inputId)]
          : 'team-direct'
        : internal?.teamWorkTaskId
          ? 'team-dispatched-work'
          : sideChat
            ? 'side-chat'
            : undefined;
    // A foreground gesture can expire between Enter and admission. Never fall back to shell.
    const desktopRequested =
      !input.computerTicket &&
      !internal &&
      !notificationExecutions &&
      conversationMode === 'work' &&
      !input.pluginTool &&
      explicitDesktopIntent(input.content);
    if (
      desktopRequested &&
      (!directUserSend ||
        queuedInput ||
        command ||
        input.inputContext ||
        attachmentIds.length ||
        !options.offerComputer ||
        !options.characterSnapshots)
    )
      throw new ChatServiceError(
        'invalid-chat-input',
        '请在工作主会话前台直接发送电脑控制任务，不要排队或附加其他内容。',
      );
    const shellSnapshot =
      !sideChat && modeAllowsTool(conversationMode, 'shell')
        ? await options.commands?.snapshot(snapshotMode).catch(() => undefined)
        : undefined;
    const model = await options.createModelDriver(
      connection,
      reasoningLevel,
      userProfile,
      shellSnapshot,
      undefined,
      undefined,
      conversationMode,
      variant,
    );
    if (
      (variant === 'team-work-question' || variant === 'team-onboarding') &&
      !model.toolsSupported
    )
      throw new ChatServiceError('team-work-model-unavailable', '当前角色模型不支持回答交办提问');
    if (desktopRequested && (!model.toolsSupported || !model.computerRoute))
      throw new ChatServiceError('invalid-chat-input', '当前模型无法申请电脑控制。');
    if (input.computerTicket && !model.toolsSupported)
      throw new ChatServiceError('invalid-chat-input', '模型不支持工具调用');
    if (disposed) throw new ChatServiceError('chat-service-closed', '聊天服务正在关闭');
    const sessionId =
      input.sessionId ??
      (options.workspaces ? sessionIdForRequest(input.requestKey) : randomUUID());
    if (!input.sessionId && !options.workspaces)
      await options.conversations.createSession({
        sessionId,
        title: titleFrom(input.content),
        conversationMode,
      });
    let session = existingSession ?? (await options.conversations.getSession(sessionId));
    if (input.sessionId && !session && !internal?.teamDirect)
      throw new ChatServiceError('session-missing', '目标会话不存在');
    const projectBinding = internal?.projectBinding;
    const workspaces = internal?.teamDirect ? undefined : options.workspaces;
    const resolveWorkspace = async () => {
      if (!workspaces) return null;
      const alreadyBound = session?.workspaceBoundAt != null;
      const candidate = await workspaces.resolve(
        alreadyBound
          ? (session?.workspaceId ?? undefined)
          : (input.workspaceId ?? session?.workspaceId ?? undefined),
        !alreadyBound && !projectBinding,
      );
      if (!alreadyBound && projectBinding) await workspaces.validateDirectory(projectBinding.root);
      return candidate;
    };
    const workspace = await resolveWorkspace().catch(async (error: unknown) => {
      // A competing first send may commit while the directory is being checked.
      if (input.sessionId || session?.workspaceBoundAt != null || !workspaces) throw error;
      const accepted = await options.conversations.getSession(sessionId);
      if (accepted?.workspaceBoundAt == null) throw error;
      session = accepted;
      return resolveWorkspace();
    });
    const bound = session?.workspaceBoundAt != null;
    if (bound && input.workspaceId && input.workspaceId !== session?.workspaceId)
      throw new ChatServiceError('workspace-bound', '会话工作区已永久绑定');
    if (bound && input.permissionMode && input.permissionMode !== session?.permissionMode)
      throw new ChatServiceError('permission-conflict', '会话权限已变化，请重新提交');
    if (
      bound &&
      !input.sessionId &&
      input.projectRevision !== undefined &&
      input.projectRevision !== session?.projectRevision
    )
      throw new ChatServiceError('request-key-conflict', '重复请求的项目版本不一致');
    const mode = bound ? (session?.permissionMode ?? 'request') : snapshotMode;
    const workspaceRoot = bound
      ? session?.workspaceRoot
      : (projectBinding?.root ?? workspace?.root);
    const projectRevision = bound
      ? (session?.projectRevision ?? undefined)
      : (projectBinding?.revision ?? input.projectRevision ?? workspace?.revision);
    const loadProjectInstructions =
      conversationMode === 'work' &&
      (!variant || variant === 'computer') &&
      !internal?.agentTask &&
      !internal?.origin &&
      (!internal || command) &&
      !input.pluginTool &&
      !notificationExecutions
        ? options.loadProjectInstructions
        : undefined;
    let projectInstructionsRoot: string | undefined;
    let projectInstructions: Promise<string | undefined> | undefined;
    // step 边界重解析跟踪的首步基线：提交时的连接与档位。
    let stepConnection = connection;
    let stepLevel = reasoningLevel ?? null;
    let stepModel = model;
    const compactionBudget: ContextCompactionBudget = {
      remaining: MAX_CONTEXT_COMPACTION_REQUESTS,
    };
    // 事务外准备：按首步模型的视觉能力与图片策略核对本条消息的图片，摘要交给事务内复核。
    const attachmentDigests =
      attachmentIds.length && options.checkAttachmentImages
        ? await options.checkAttachmentImages({
            ...(queuedAttachments
              ? { inputId: queuedInput!.inputId }
              : { draftId: input.attachmentDraftId! }),
            attachmentIds,
            imageInputSupported: model.imageInputSupported === true,
            route: model.imageRoute,
            signal: AbortSignal.timeout(120_000),
          })
        : undefined;
    const readHistoryForRun = async (
      inputMessageId: string,
      context: import('./context-maintenance.ts').MaintenanceHistoryContext,
    ) => {
      // 侧聊：主聊参考按本轮截止序号现读，放在侧聊自身历史之后、本轮问题之前；
      // 其令牌计入侧聊自身历史的压缩判断。
      const reference = sideChat
        ? await sideChatReferenceMessages(options.conversations, sideChat, context.model)
        : null;
      const own = await readHistory(sessionId, inputMessageId, {
        ...context,
        ...(reference?.tokens
          ? {
              additionalTokens:
                (context.additionalTokens ?? estimateContextTokens(modelContent)) +
                reference.tokens,
            }
          : {}),
        inputContent: context.inputContent ?? modelContent,
        modelRef: connection.offeringId,
        compactionBudget,
      });
      return reference?.messages.length ? [...own, ...reference.messages] : own;
    };
    const run = await options.runs.start({
      ...(command
        ? {
            conversationCommand: command,
            beforeReply: createConversationCommandRunStage({
              command,
              conversations: options.conversations,
              compactor: manualCompactor,
              compactionBudget,
              modelRef: connection.offeringId,
              inputContent: modelContent,
            }),
          }
        : {}),
      ...(input.pluginTool ? { requiredTool: input.pluginTool } : {}),
      admitted: async (run, signal) => {
        if (
          loadProjectInstructions &&
          run.workspaceRoot &&
          run.projectRoots?.includes(run.workspaceRoot)
        )
          projectInstructionsRoot = run.workspaceRoot;
        if (command) {
          const receipt = await options.conversations.getConversationCommand(command.requestKey);
          if (receipt?.cancelRequestedAt !== null && receipt?.cancelRequestedAt !== undefined) {
            options.runs.cancel(run.runId);
            return;
          }
        }
        // 先记下本轮引用范围再组装历史；记录失败时运行不进入模型调用。
        if (sideChat && !command)
          await options.conversations.recordSideChatTurn({
            ...sideChat,
            runId: run.runId,
            sideSessionId: run.sessionId,
          });
        requestAutoTitle?.(run);
        if (
          !input.computerTicket &&
          !internal &&
          !queuedInput &&
          !notificationExecutions &&
          !input.pluginTool &&
          !input.inputContext &&
          !attachmentIds.length &&
          input.content.trim()
        )
          options.onSuggestionRunAdmitted?.(run);
        await options.onRunAdmitted?.(
          run,
          connection,
          userProfile,
          notificationExecutions ? { origin: 'automation' } : internal,
          directUserSend &&
            !notificationExecutions &&
            !internal &&
            !queuedInput &&
            !input.pluginTool &&
            (!variant || variant === 'computer') &&
            !command &&
            !!input.content.trim() &&
            !!run.workspaceId,
          input.computerTicket
            ? {
                ticket: input.computerTicket,
                route: model.computerRoute ?? '',
                signal,
                vision: !!model.imageInputSupported && !model.imageRoute?.resolveFiles,
              }
            : undefined,
        );
        const offered =
          directUserSend &&
          !input.computerTicket &&
          !internal &&
          !queuedInput &&
          !notificationExecutions &&
          !command &&
          !input.pluginTool &&
          !input.inputContext &&
          !attachmentIds.length &&
          !variant &&
          conversationMode === 'work' &&
          run.workspaceId &&
          input.content.trim() &&
          model.toolsSupported &&
          model.computerRoute &&
          options.characterSnapshots &&
          options.offerComputer?.(
            run,
            input.content,
            model.computerRoute,
            !!model.imageInputSupported && !model.imageRoute?.resolveFiles,
          );
        if (desktopRequested && !offered)
          throw new ChatServiceError('invalid-chat-input', '此入口无法申请电脑控制。');
      },
      ...(input.pluginTool
        ? { origin: 'plugin' as const }
        : internal?.origin
          ? { origin: internal.origin }
          : {}),
      ...(internal?.teamWorkSelection ? { teamWorkSelection: internal.teamWorkSelection } : {}),
      ...(internal?.teamWorkTaskId ? { teamWorkTaskId: internal.teamWorkTaskId } : {}),
      ...(internal?.externalAuthorizationId
        ? { externalAuthorizationId: internal.externalAuthorizationId }
        : {}),
      ...(internal?.agentTask ? { agentTaskId: internal.agentTask.taskId } : {}),
      // 普通用户发送不越过已有排队消息；排队派发自身携带领取条件。
      ...(queuedInput
        ? { queuedInput }
        : !internal && !notificationExecutions && !command && input.sessionId
          ? { queueGate: true as const }
          : {}),
      sessionId,
      conversationMode,
      requestKey: input.requestKey,
      ...(internal?.teamDirect ? { createSession: true } : {}),
      content: input.content,
      ...(!notificationExecutions &&
      !input.pluginTool &&
      (!variant || variant === 'computer') &&
      !internal?.origin &&
      !internal?.agentTask &&
      !internal?.externalAuthorizationId
        ? { humanInput: true as const }
        : {}),
      ...(input.inputContext ? { inputContext: input.inputContext, modelContent } : {}),
      ...(attachmentIds.length
        ? {
            attachments: queuedAttachments
              ? {
                  queued: true as const,
                  attachmentIds,
                  ...(attachmentDigests ? { sha256: attachmentDigests } : {}),
                }
              : {
                  draftId: input.attachmentDraftId!,
                  ownerKey: attachmentOwnerKey!,
                  attachmentIds,
                  ...(attachmentDigests ? { sha256: attachmentDigests } : {}),
                },
            // 附件只有在提交后才能按消息读取；首个请求与历史投影使用同一函数。
            loadInputMessage: async (inputMessageId: string) =>
              userModelContent(
                input.content,
                input.inputContext,
                await options.conversations.listMessageAttachments(inputMessageId),
              ),
          }
        : {}),
      modelRef: connection.offeringId,
      title: titleFrom(input.content || attachmentTitle(input)),
      loadHistory: async (inputMessageId, context) => {
        const messages = await readHistoryForRun(inputMessageId, context);
        if (loadProjectInstructions && projectInstructionsRoot) {
          projectInstructions ??= loadProjectInstructions(projectInstructionsRoot, context.signal);
          await projectInstructions;
        }
        return messages;
      },
      maintainContext: (context) =>
        maintainRunContext(
          {
            store: options.conversations,
            readHistory: (_sessionId, inputMessageId, historyContext) =>
              readHistoryForRun(inputMessageId, historyContext),
            modelRef: connection.offeringId,
            compactionBudget,
          },
          context,
        ),
      ...(loadProjectInstructions ? { getProjectInstructions: () => projectInstructions } : {}),
      model,
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(input.characterId ? { characterId: input.characterId } : {}),
      ...(options.characterSnapshots
        ? {
            prepareModel: async (
              runId: string,
              searchPlan?: import('../../shared/contracts/web-search.ts').SearchPlan,
              stepOrdinal = 0,
            ) => {
              if (stepOrdinal === 0)
                // 首步带运行快照重建一次（角色、技能、搜索计划在此聚合）。
                return (stepModel = await options.createModelDriver(
                  stepConnection,
                  stepLevel ?? undefined,
                  userProfile,
                  shellSnapshot,
                  runId,
                  searchPlan,
                  conversationMode,
                  variant,
                ));
              // 角色私聊整轮沿用已经选定的连接；其他会话可在下一步切换。
              const resolved =
                !internal?.agentTask && !internal?.teamDirect && options.resolveStepModel
                  ? await options.resolveStepModel(sessionId).catch(() => null)
                  : null;
              const desktop = options.computerState?.(runId);
              if (desktop === 'denied') throw Error('用户未授权电脑控制');
              if (desktop === 'active' && variant !== 'computer') {
                if (!resolved || !sameConnection(resolved.connection, connection))
                  throw Error('模型已更改，请重新授权');
                return (stepModel = await options.createModelDriver(
                  connection,
                  stepLevel ?? undefined,
                  userProfile,
                  shellSnapshot,
                  runId,
                  searchPlan?.mode === 'external' ? searchPlan : undefined,
                  conversationMode,
                  'computer',
                ));
              }
              if (variant === 'computer') {
                if (!resolved || !sameConnection(resolved.connection, stepConnection))
                  throw Error('模型已更改，请重新授权');
                return stepModel;
              }
              if (!resolved) return stepModel;
              const nextLevel = resolved.reasoningLevel ?? null;
              if (sameConnection(resolved.connection, stepConnection) && nextLevel === stepLevel)
                return stepModel;
              stepConnection = resolved.connection;
              stepLevel = nextLevel;
              // 只透传外部搜索计划：搜索方式跟随新连接重判，避免旧的托管计划被误当成
              // 外部计划展开（工具开关与系统提示词都以新 Driver 的判定为准）。新模型
              // 无托管搜索时由 Driver 端回落：已准入的外部计划优先，其次外部搜索配置，
              // 都没有才 disabled——与该模型下 WebSearch 工具开关的判定一致。
              return (stepModel = await options.createModelDriver(
                stepConnection,
                stepLevel ?? undefined,
                userProfile,
                shellSnapshot,
                runId,
                searchPlan?.mode === 'external' ? searchPlan : undefined,
                conversationMode,
                variant,
              ));
            },
          }
        : {}),
      ...(shellSnapshot ? { shellSnapshot } : {}),
      ...(notificationExecutions
        ? { source: 'command-notification' as const, notificationExecutions }
        : {}),
      ...(workspace
        ? {
            workspaceId: workspace.workspaceId,
            workspaceRoot: workspaceRoot ?? workspace.root,
            ...(projectRevision === undefined ? {} : { projectRevision }),
            ...(input.projectRevision === undefined
              ? {}
              : { selectedProjectRevision: input.projectRevision }),
            ...(projectBinding ? { pinnedProject: true as const } : {}),
            permissionMode: mode,
            createSession: !input.sessionId,
          }
        : session?.workspaceRoot && !internal?.teamDirect
          ? { workspaceRoot: session.workspaceRoot, permissionMode: mode }
          : {}),
    });
    const [inputMessage, outputMessage, currentSession] = await Promise.all([
      loadMessage(run.inputMessageId),
      loadMessage(run.outputMessageId),
      options.conversations.getSession(sessionId),
    ]);
    if (!currentSession) throw new ChatServiceError('session-missing', '目标会话不存在');
    return { session: currentSession, run, inputMessage, outputMessage };
  };

  // Completion is delivered to the originating run by command coordination.
  // Kept as a no-op for callers compiled against the previous application port.
  const notifyCommands = (_sessionId: string): void => {};

  function trackStart(run: () => Promise<StartChatRunResult>): Promise<StartChatRunResult> {
    if (disposed)
      return Promise.reject(new ChatServiceError('chat-service-closed', '聊天服务正在关闭'));
    const request = run();
    pendingStarts.add(request);
    void request.then(
      () => pendingStarts.delete(request),
      () => pendingStarts.delete(request),
    );
    return request;
  }

  function startRun(
    input: StartChatRunInput,
    connection: ChatModelConnection,
    userProfile?: UserProfile,
    internal?: InternalRunContext,
    attachmentOwnerKey?: string,
    directUserSend = false,
  ): Promise<StartChatRunResult> {
    return trackStart(() =>
      start(
        input,
        connection,
        userProfile,
        undefined,
        internal,
        undefined,
        attachmentOwnerKey,
        directUserSend,
      ),
    );
  }

  function parseExternalWorkInput(raw: StartChatRunInput) {
    const input = startMessageInputSchema.parse(raw);
    if (
      (input.conversationMode && input.conversationMode !== 'work') ||
      input.attachmentIds ||
      input.inputContext ||
      input.pluginTool ||
      input.characterId ||
      input.reasoningLevel ||
      (input.permissionMode && input.permissionMode !== 'full') ||
      !input.content.trim()
    )
      throw new ChatServiceError('external-work-text-only', '外部工作会话只支持确认后的普通文本');
    return input;
  }

  async function priorExternalRun(
    input: ReturnType<typeof parseExternalWorkInput>,
    binding: ExternalWorkBinding,
  ) {
    if (
      (input.workspaceId && input.workspaceId !== binding.workspaceId) ||
      (input.projectRevision !== undefined && input.projectRevision !== binding.projectRevision)
    )
      throw new ChatServiceError('external-work-binding', '外部执行器或项目绑定已变化');
    const runId = await options.externalWork!.store.findExternalWorkRun({
      sessionId: input.sessionId!,
      requestKey: input.requestKey,
      content: input.content,
    });
    return runId ? acceptedRunResult(runId) : null;
  }

  async function startExternalWork(
    raw: StartChatRunInput,
    authorizationId?: string,
    task?: TeamWorkPending,
  ): Promise<StartChatRunResult> {
    const service = options.externalWork;
    if (!service || !options.workspaces)
      throw new ChatServiceError('external-work-unavailable', '外部执行入口不可用');
    const input = parseExternalWorkInput(raw);
    const sessionId = task ? sessionIdForRequest(task.requestKey) : input.sessionId;
    if (!sessionId || (!task && !authorizationId))
      throw new ChatServiceError(
        'external-work-confirmation-invalid',
        '请选择工作会话并确认本轮执行权限',
      );
    const existing = await service.store.getExternalWorkBinding(sessionId);
    if (!task && authorizationId && existing) {
      const receipt = await priorExternalRun(input, existing);
      if (receipt) return receipt;
    }
    const selection = task?.external ?? existing?.selection;
    const project =
      task?.projectBinding ??
      (existing ? { root: existing.workspaceRoot, revision: existing.projectRevision } : null);
    const workspaceId = task?.workspaceId ?? existing?.workspaceId;
    if (
      !selection ||
      !project ||
      !workspaceId ||
      (input.workspaceId && input.workspaceId !== workspaceId) ||
      (input.projectRevision !== undefined && input.projectRevision !== project.revision)
    )
      throw new ChatServiceError('external-work-binding', '外部执行器或项目绑定已变化');
    if (existing?.nativeSessionId && !existing.accountId)
      throw new ChatServiceError(
        'external-work-account-unverified',
        '无法核对旧会话所属账号，请另开工作会话',
      );
    const workspace = await options.workspaces.resolve(workspaceId);
    if (workspace.root !== project.root || workspace.revision !== project.revision)
      throw new ChatServiceError('team-work-project', '项目目录或版本已变化');
    const prepared = await service.prepare({
      selection,
      binding: existing,
      workspaceId,
      workspaceRoot: project.root,
      projectRevision: project.revision,
    });
    if (
      existing &&
      (existing.projectKey !== prepared.projectKey ||
        (existing.accountId && prepared.accountId && existing.accountId !== prepared.accountId))
    )
      throw new ChatServiceError('external-work-binding', '工作目录身份或执行账号已变化');
    const binding =
      existing ??
      externalWorkBindingSchema.parse({
        selection,
        workspaceId,
        workspaceRoot: project.root,
        projectRevision: project.revision,
        projectKey: prepared.projectKey,
        accountId: prepared.accountId,
        nativeSessionId: null,
      });
    const run = await options.runs.startExternal({
      sessionId,
      requestKey: input.requestKey,
      content: input.content,
      ...(task
        ? { teamWorkTaskId: task.taskId, createSession: true, title: titleFrom(task.title) }
        : {}),
      ...(authorizationId ? { externalAuthorizationId: authorizationId } : {}),
      externalWorkBinding: binding,
      requestStop: service.store.requestExternalRunStop,
      execute: prepared.execute,
    });
    return externalRunResult(run);
  }

  async function externalRunResult(run: import('../../harness/ports/run-store.ts').RunRecord) {
    const [inputMessage, outputMessage, currentSession] = await Promise.all([
      loadMessage(run.inputMessageId),
      loadMessage(run.outputMessageId),
      options.conversations.getSession(run.sessionId),
    ]);
    if (!currentSession) throw new ChatServiceError('session-missing', '目标会话不存在');
    return { session: currentSession, run, inputMessage, outputMessage };
  }

  async function acceptedRunResult(runId: string) {
    const run = await options.conversations.getRun(runId);
    if (!run) throw new ChatServiceError('run-missing', '运行不存在');
    return externalRunResult(run);
  }

  return {
    notifyCommands,
    acceptedRunResult,
    async getExternalWorkReceipt(raw: StartChatRunInput) {
      const sessionId = z.string().min(1).max(128).parse(raw.sessionId);
      const binding = await options.externalWork?.store.getExternalWorkBinding(sessionId);
      return binding
        ? {
            external: true as const,
            receipt: await priorExternalRun(parseExternalWorkInput(raw), binding),
          }
        : { external: false as const, receipt: null };
    },
    getWorkspaces(mode: ActiveConversationMode) {
      return options.workspaces!.getSelection(mode);
    },
    listWorkspaceRoots() {
      return options.workspaces!.roots();
    },
    registerWorkspace(path: string, mode: ActiveConversationMode) {
      return options.workspaces!.register(path, mode);
    },
    getProject(projectId: string) {
      return options.workspaces!.resolve(projectId, false);
    },
    findProjectByPrimary(root: string) {
      return options.workspaces!.findProjectByPrimary(root);
    },
    async getBoundWorkspace(sessionId: string) {
      const binding = await options.conversations.getBoundWorkspace(sessionId);
      if (binding && options.workspaces)
        return options.workspaces.validateDirectory(binding.root).then(
          () => binding,
          () => null,
        );
      return binding;
    },
    saveProject(
      input: import('../../shared/contracts/workspaces.ts').ProjectEditorInput,
      mode: ActiveConversationMode,
    ) {
      return options.workspaces!.saveProject(input, mode);
    },
    selectWorkspace(workspaceId: string, mode: ActiveConversationMode) {
      return options.workspaces!.select(workspaceId, mode);
    },
    removeWorkspace(workspaceId: string, mode: ActiveConversationMode) {
      return options.workspaces!.remove(workspaceId, mode);
    },
    setWorkspaceArchived(
      input: { workspaceId: string; archived: boolean },
      mode: ActiveConversationMode,
    ) {
      return options.workspaces!.setArchived(input, mode);
    },
    setWorkspaceOrder(workspaceIds: string[], mode: ActiveConversationMode) {
      return options.workspaces!.setOrder(workspaceIds, mode);
    },
    setPermission(input: {
      sessionId: string;
      mode: import('../../shared/contracts/workspaces.ts').PermissionMode;
    }) {
      return options.conversations.setPermission(input);
    },
    setReasoningLevel(input: { sessionId: string; level: string }) {
      return options.conversations.setReasoningLevel(input);
    },
    async saveDefaultPermission(
      mode: import('../../shared/contracts/workspaces.ts').PermissionMode,
    ) {
      const parsed = permissionModeSchema.parse(mode);
      await options.conversations.saveDefaultPermission(parsed);
      return parsed;
    },
    async getToolResult(value: { sessionId: string; executionId: string }) {
      const input = z
        .object({ sessionId: z.string().min(1).max(128), executionId: z.string().min(1).max(192) })
        .strict()
        .parse(value);
      const record = await options.conversations.getToolExecution(input.executionId);
      const run = record ? await options.conversations.getRun(record.runId) : null;
      if (!record || !(await runVisibleToSession(options.conversations, run, input.sessionId)))
        throw new ChatServiceError('tool-missing', '工具记录不存在');
      return record.result;
    },
    async openConversation(value: {
      sessionId: string;
      subscriptionId: string;
      limit?: number;
      conversationMode?: ActiveConversationMode;
    }) {
      if (disposed || !options.stream)
        throw new ChatServiceError('chat-service-closed', '会话订阅不可用');
      const { conversationMode, ...input } = value;
      if (conversationMode !== undefined) {
        z.enum(ACTIVE_CONVERSATION_MODES).parse(conversationMode);
        const session = await options.conversations.getSession(input.sessionId);
        if (!session) throw new ChatServiceError('session-missing', '目标会话不存在');
        if ((session.conversationMode ?? 'work') !== conversationMode)
          throw new ChatServiceError('conversation-mode-conflict', '会话不属于当前模式');
      }
      return options.stream.open(input);
    },
    closeConversation(subscriptionId: string): void {
      options.stream?.close(subscriptionId);
    },
    async listSessions(input?: {
      conversationMode?: ActiveConversationMode;
      limit?: number;
      before?: { updatedAt: number; sessionId: string };
      archived?: boolean;
    }) {
      return options.conversations.listSessions(input ?? {});
    },
    updateSessionSidebar(input: {
      sessionId: string;
      pinned?: boolean;
      title?: string;
      archived?: boolean;
      unread?: boolean;
    }) {
      return options.conversations.updateSessionSidebar(input);
    },
    async branchConversation(value: { sessionId: string; messageId: string; title: string }) {
      const input = z
        .object({
          sessionId: z.string().min(1).max(128),
          messageId: z.string().min(1).max(128),
          title: z.string().trim().min(1).max(256),
        })
        .strict()
        .parse(value);
      // 子代理会话由主代理调度，不作为用户可续聊的会话分叉。
      if (await options.isInternalSession?.(input.sessionId))
        throw new ChatServiceError('branch-unavailable', '内部会话不能分支');
      return options.conversations.createConversationBranch({
        ...input,
        branchSessionId: randomUUID(),
      });
    },
    getConversationBranch(sessionId: string) {
      return options.conversations.getConversationBranch(
        z.string().min(1).max(128).parse(sessionId),
      );
    },
    async listMessages(input: {
      sessionId: string;
      limit?: number;
      before?: { sequence: number; messageId: string };
    }) {
      const page = await options.conversations.listMessages(input);
      const items = await Promise.all(page.items.map(({ messageId }) => loadMessage(messageId)));
      return { ...page, items };
    },
    listChatModels() {
      return listModelServices()
        .flatMap((vendor) => vendor.channels)
        .filter((channel) => channel.runnable)
        .flatMap((channel) => channel.models);
    },
    listModelServices,
    async listTeamDirectChats() {
      const chats = await options.conversations.listTeamDirectChats();
      // 删除角色卡会使既有会话解绑。它的历史不能变成默认助理的历史。
      return chats.filter((chat) => chat.sessionId === teamDirectSessionId(chat.characterId));
    },
    startTeamDirectRun(
      value: TeamDirectInput,
      connection: ChatModelConnection,
      profile: UserProfile,
      attachmentOwnerKey?: string,
      trustedAuthorizationId?: string,
    ) {
      const { workDispatch, attachmentDraftId, attachmentIds, ...input } =
        teamDirectInputSchema.parse(value);
      const sessionId = teamDirectSessionId(input.characterId);
      if (
        workDispatch?.external &&
        (!trustedAuthorizationId || !input.content || attachmentIds?.length)
      )
        return Promise.reject(
          new ChatServiceError(
            'external-work-confirmation-invalid',
            '外部工作交办须确认本轮文本任务与执行权限',
          ),
        );
      return startRun(
        {
          ...input,
          sessionId,
          conversationMode: 'chat',
          ...(attachmentDraftId && attachmentIds ? { attachmentDraftId, attachmentIds } : {}),
        },
        connection,
        profile,
        {
          teamDirect: true,
          ...(workDispatch ? { teamWorkSelection: workDispatch } : {}),
          ...(workDispatch?.external && trustedAuthorizationId
            ? { externalAuthorizationId: trustedAuthorizationId }
            : {}),
        },
        attachmentOwnerKey,
      );
    },
    startExternalWorkRun(input: StartChatRunInput, trustedAuthorizationId: string) {
      return trackStart(() => startExternalWork(input, trustedAuthorizationId));
    },
    startExternalTeamWorkRun(task: TeamWorkPending) {
      return trackStart(() =>
        startExternalWork(
          {
            sessionId: null,
            requestKey: task.requestKey,
            content: task.instructions,
            workspaceId: task.workspaceId,
            permissionMode: task.permissionMode,
          },
          undefined,
          task,
        ),
      );
    },
    startTeamGroupRun,
    startRun,
    /** 后台队列派发：与普通发送同一准入，领取队首与创建运行同事务。 */
    startQueuedRun(
      input: StartChatRunInput,
      connection: ChatModelConnection,
      userProfile: UserProfile | undefined,
      queuedInput: { inputId: string; version: number; generation: number },
    ): Promise<StartChatRunResult> {
      if (disposed)
        return Promise.reject(new ChatServiceError('chat-service-closed', '聊天服务正在关闭'));
      const team = input.sessionId && isTeamDirectSession(input.sessionId);
      if (team && (!input.characterId || !isTeamHostInput(queuedInput.inputId)))
        return Promise.reject(new ChatServiceError('team-notice-obsolete', '无效的成员留言'));
      const request = start(
        input,
        connection,
        userProfile,
        undefined,
        team ? { teamDirect: true } : undefined,
        queuedInput,
      );
      pendingStarts.add(request);
      void request.then(
        () => pendingStarts.delete(request),
        () => pendingStarts.delete(request),
      );
      return request;
    },
    async cancelRun(runId: string): Promise<void> {
      const stopped = options.runs.cancel(runId, { excludeTeamGroup: true });
      const owned = options.commands
        ? (await options.conversations.listCommands({ active: true })).some(
            (r) => r.originRunId === runId,
          )
        : false;
      await options.commands?.cancelOrigin(runId);
      if (!stopped && !owned)
        throw new ChatServiceError('run-not-active', '当前会话没有可停止的运行');
    },
    dispose(): Promise<void> {
      if (disposal) return disposal;
      disposed = true;
      // 立即关闭内核准入，再等待应用层已接受的请求，最后才允许装配层关闭数据库。
      const stopping = options.runs.dispose();
      disposal = (async () => {
        const [result] = await Promise.allSettled([stopping, ...pendingStarts]);
        options.stream?.dispose();
        if (result?.status === 'rejected') throw result.reason;
      })();
      return disposal;
    },
  };
}
