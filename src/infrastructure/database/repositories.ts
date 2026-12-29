import { computerRepository } from './computer-actions.ts';
import type { ComputerStore } from '../../application/ports/computer-store.ts';
import { createTeamGroupPluginRepositories } from './team-group-plugin-grants.ts';
import type { TeamGroupPluginStore } from '../../application/ports/team-group-plugin-store.ts';
import { bindTeamWorkRun, checkTeamWorkRetry, createTeamWorkRepositories } from './team-work.ts';
import {
  externalWorkBindingSchema,
  teamWorkSelectionSchema,
} from '../../shared/contracts/team-work.ts';
import type { TeamWorkStore } from '../../application/ports/team-work-store.ts';
import type { ExternalWorkStore } from '../../application/ports/external-work-store.ts';
import {
  bindExternalWorkRun,
  checkExternalWorkAuthorizationRetry,
  createExternalWorkRepositories,
  finishExternalWorkRun,
  getExternalWorkBinding,
  interruptExternalWorkRun,
  verifyExternalWorkAdmission,
} from './external-work.ts';
import type { SyncTeamGroupStore } from '../../application/ports/team-group-store.ts';
import { teamGroupRunRefSchema } from '../../shared/contracts/team-group.ts';
import {
  isTeamGroupSessionId,
  teamGroupSessionPrefix,
} from '../../shared/contracts/team-group-session.ts';
import { createTeamGroupRepositories } from './team-groups.ts';
import { noticeRecipient } from './team-notices.ts';
import { teamNoticeInputId } from '../../shared/contracts/team-notice.ts';
import {
  isTeamDirectSession,
  teamDirectPrefix,
  type TeamDirectSummary,
} from '../../shared/contracts/team-direct.ts';
import { createTeamMessagingRepositories } from './team-messaging.ts';
import { createTeamSkillRepositories } from './team-skills.ts';
import { createTeamReadRepositories } from './team-read.ts';
import type { TeamReadStore } from '../../application/ports/team-read-store.ts';
import { createMomentsRepositories } from './moments.ts';
import { createTownEventsRepositories } from './town-events.ts';
import { createGamesRepositories } from './games.ts';
import type { TeamMessagingStore } from '../../application/ports/team-messaging-store.ts';
import type { TeamSkillStore } from '../../application/ports/team-skill-store.ts';
import type { MomentsStore } from '../../application/ports/moments-store.ts';
import type { TownEventsStore } from '../../application/ports/town-events-store.ts';
import type { GameStore } from '../../application/ports/game-store.ts';
import { pluginPromptDisplayText } from '../../shared/plugin-prompt.ts';
import { createMessageInputContexts } from './message-input-contexts.ts';
import { messageInputContextSchema } from '../../shared/contracts/message-input-context.ts';
import { createMcpRepositories } from './mcp.ts';
import type { ImageGenerationStore } from '../../application/ports/image-generation-store.ts';
import type { McpStore } from '../../application/ports/mcp-store.ts';
import { createMemoryRepositories } from './memory.ts';
import { captureMemoryRunScopes, registerCompletedMemorySources } from './memory-sources.ts';
import type { MemoryStore } from '../../application/ports/memory-store.ts';
import { createConnectionRepositories } from './connections.ts';
import type { ConnectionStore } from '../../application/ports/connection-store.ts';
import { createPluginRepositories } from './plugin-settings.ts';
import type { PluginStore, PluginTeamDirectStore } from '../../application/ports/plugin-store.ts';
import { createContextArchiveRepositories } from './context-archive.ts';
import type {
  ContextArchiveStore,
  ContextCompactionProgressStore,
} from '../../application/ports/context-archive-store.ts';
import { createContextCompactionProgressRepositories } from './context-compaction-progress.ts';
import { createKnowledgeRepositories } from './knowledge.ts';
import type { KnowledgeStore } from '../../application/ports/knowledge-store.ts';
import { createUserTerminalRepositories } from './user-terminals.ts';
import type { TerminalStore } from '../../application/ports/terminal-store.ts';
import { createBrowserRepositories } from './browser.ts';
import type { BrowserStore } from '../../application/ports/browser-store.ts';
import { createSubagentRepositories } from './subagents.ts';
import type { SubagentStore } from '../../application/ports/subagent-store.ts';
import { ACTIVE_CONVERSATION_MODES } from '../../shared/conversation-modes.ts';
import { createCharacterLibraryRepositories } from './character-library.ts';
import type { CharacterLibraryStore } from '../../application/ports/character-library-store';
import { searchPlanSchema } from '../../shared/contracts/web-search.ts';
import { createSearchRepositories } from './web-search.ts';
import type { SearchStore } from '../../application/ports/search-store.ts';
import type { SkillStore } from '../../application/ports/skill-store.ts';
import type { SpeechStore } from '../../application/ports/speech-store.ts';
import type { CharacterStore } from '../../application/ports/character-store.ts';
import { createCharacterRepositories } from './characters.ts';
import { createImageGenerationRepositories } from './image-generation.ts';
import { createImageOutputRepositories } from './image-outputs.ts';
import { createSpeechRepositories } from './speech.ts';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { attachmentIdsSchema } from '../../shared/contracts/attachments.ts';
import type {
  MessageRecord,
  MessageSummary,
  RunRecord,
  SessionSummary,
  SyncConversationStore,
  SaveOutput,
  WorkSessionAttentionRecord,
} from '../../application/ports/conversation-store.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import { MAX_MESSAGE_OUTPUT_BYTES } from '../../shared/contracts/message-limits.ts';
import { fail } from './errors.ts';
import {
  messagePartsSchema,
  readMessageParts,
  sameMessageParts,
  writeMessageParts,
} from './message-parts.ts';

import { createToolRepositories } from './tool-executions.ts';
import { createFileChangeRepositories } from './file-changes.ts';
import type { FileChangeStore } from '../../application/ports/file-change-store.ts';
import { createImageContextRepositories } from './image-context.ts';
import { createMessageImageRepositories } from './message-images.ts';
import { createImageAnnotationRepositories } from './image-annotations.ts';
import { createImageUploadRepositories } from './image-uploads.ts';
import { createCommandRepositories, bindCommandBatch } from './commands.ts';
import { settleToolRecords } from './tool-record.ts';
import { createWorkspaceRepositories } from './workspaces.ts';
import { createQuestionRepositories } from './questions.ts';
import { createTodoRepositories } from './todos.ts';
import { createConversationBranchRepositories } from './conversation-branches.ts';
import { createSideChatRepositories } from './side-chats.ts';
import {
  attachmentView,
  attachmentsAvailable,
  bindDraftAttachments,
  bindQueuedAttachments,
  boundAttachmentIds,
  createAttachmentRepositories,
  listAttachments,
} from './message-attachments.ts';
import {
  admitQueuedInput,
  assertQueueGate,
  createSessionInputRepositories,
  listRunSteers,
  pauseAllSessionInputs,
  settleRunInputs,
} from './session-inputs.ts';
import {
  createConversationCommandRepositories,
  assertConversationCommandAdmission,
  bindConversationCommandRun,
  settleConversationCommandRun,
} from './conversation-commands.ts';
import {
  modelMessagePredicate,
  readConversationCommandMessage,
} from './conversation-command-messages.ts';
import { createAutomationRepositories } from './automations.ts';
import type { AutomationStore } from '../../application/ports/automation-store.ts';
import { createApprovalRepositories } from './approvals.ts';
import { createModelAttemptRepositories } from './model-attempts.ts';
import { createSkillRepositories } from './skills.ts';
import { createUsageStatsRepositories } from './usage-stats.ts';
import type { UsageStore } from '../../application/ports/usage-store.ts';
import { shellSnapshotSchema } from '../../shared/contracts/commands.ts';
import { permissionModeSchema } from '../../shared/contracts/workspaces.ts';
import { modelTokenUsageSchema } from '../../shared/contracts/model-attempts.ts';
import { TOOL_RESULT_PRESSURE_PRUNE_VERSION } from '../../shared/contracts/tools/model-view.ts';
import { RUN_STEP_CHECKPOINT_POLICY_VERSION } from '../../shared/contracts/context-compaction.ts';

const id = z.string().min(1).max(128);
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const content = z
  .string()
  .refine(
    (text) => Buffer.byteLength(text, 'utf8') <= MAX_MESSAGE_OUTPUT_BYTES,
    '单条消息超过 1 MiB',
  );
const pageSize = z.number().int().min(1).max(100).default(50);
const sessionInput = z
  .object({
    sessionId: id,
    title: z.string().max(256),
    conversationMode: z.enum(ACTIVE_CONVERSATION_MODES).default('work'),
  })
  .strict();
const sessionSidebarInput = z
  .object({
    sessionId: id,
    pinned: z.boolean().optional(),
    title: z.string().trim().min(1).max(256).optional(),
    archived: z.boolean().optional(),
    unread: z.boolean().optional(),
  })
  .strict()
  .refine(
    (input) =>
      ['pinned', 'title', 'archived', 'unread'].some(
        (key) => input[key as keyof typeof input] !== undefined,
      ),
    '会话操作不能为空',
  );
const autoSessionTitleInput = z.object({ sessionId: id, inputMessageId: id }).strict();
const autoSessionTitleCommit = autoSessionTitleInput.extend({
  title: z.string().trim().min(1).max(256),
});
const runInput = z
  .object({
    conversationCommand: z
      .object({ requestKey: id, attempt: z.number().int().positive() })
      .strict()
      .optional(),
    teamWorkSelection: teamWorkSelectionSchema.optional(),
    teamWorkTaskId: id.optional(),
    externalAuthorizationId: id.optional(),
    externalWorkBinding: externalWorkBindingSchema.optional(),
    teamGroupReply: teamGroupRunRefSchema.optional(),
    origin: z.enum(['automation', 'plugin']).optional(),
    agentTaskId: id.optional(),
    sessionId: id,
    runId: id,
    conversationMode: z.enum(ACTIVE_CONVERSATION_MODES).optional(),
    requestKey: id,
    characterId: id.optional(),
    inputMessageId: id,
    outputMessageId: id,
    content,
    inputContext: messageInputContextSchema.optional(),
    attachments: z
      .union([
        z
          .object({
            draftId: z.string().uuid(),
            ownerKey: z.string().min(1).max(128),
            attachmentIds: attachmentIdsSchema.refine((ids) => ids.length > 0),
            sha256: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).optional(),
          })
          .strict(),
        z
          .object({
            queued: z.literal(true),
            attachmentIds: attachmentIdsSchema.refine((ids) => ids.length > 0),
            sha256: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).optional(),
          })
          .strict(),
      ])
      .optional(),
    modelRef: z.string().min(1).max(256).optional(),
    title: z.string().min(1).max(256).optional(),
    workspaceRoot: z.string().min(1).max(4096).optional(),
    workspaceId: id.optional(),
    projectRevision: z.number().int().nonnegative().optional(),
    selectedProjectRevision: z.number().int().nonnegative().optional(),
    pinnedProject: z.literal(true).optional(),
    permissionMode: permissionModeSchema.optional(),
    reasoningLevel: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
      .optional(),
    createSession: z.boolean().optional(),
    onlyExisting: z.boolean().optional(),
    shellSnapshot: shellSnapshotSchema.optional(),
    searchPlan: searchPlanSchema.optional(),
    source: z.enum(['user', 'command-notification']).optional(),
    notificationExecutions: z.array(z.string().min(1).max(192)).min(1).max(32).optional(),
    queuedInput: z
      .object({
        inputId: id,
        version: z.number().int().positive(),
        generation: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    queueGate: z.literal(true).optional(),
  })
  .strict();
const outputFields = {
  runId: id,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
};
const outputInput = z.union([
  z.object({ ...outputFields, parts: messagePartsSchema }).strict(),
  z.object({ ...outputFields, content }).strict(),
]);
const finishFields = {
  status: z.enum(['completed', 'cancelled', 'failed']),
  errorCode: z.string().min(1).max(128).optional(),
};
const finishInput = z.union([
  z.object({ ...outputFields, ...finishFields, parts: messagePartsSchema }).strict(),
  z.object({ ...outputFields, ...finishFields, content }).strict(),
]);
const sessionPage = z
  .object({
    conversationMode: z.enum(ACTIVE_CONVERSATION_MODES).default('work'),
    limit: pageSize,
    before: z.object({ updatedAt: timestamp, sessionId: id }).strict().optional(),
    archived: z.boolean().default(false),
  })
  .strict();
const messagePage = z
  .object({
    sessionId: id,
    modelHistory: z.boolean().optional(),
    limit: pageSize,
    before: z
      .object({ sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), messageId: id })
      .strict()
      .optional(),
  })
  .strict();

const SESSION_COLUMNS =
  'session_id AS sessionId, workspace_root AS workspaceRoot, title, preview, created_at AS createdAt, updated_at AS updatedAt';
const RUN_COLUMNS =
  'run_id AS runId, workspace_root AS workspaceRoot, session_id AS sessionId, request_key AS requestKey, input_message_id AS inputMessageId, output_message_id AS outputMessageId, model_ref AS modelRef, status, started_at AS startedAt, finished_at AS finishedAt, error_code AS errorCode';
const BASE_MESSAGE_COLUMNS =
  'message_id AS messageId, session_id AS sessionId, run_id AS runId, sequence, role, status, revision, substr(content, 1, 160) AS preview, length(content) AS contentLength, created_at AS createdAt, updated_at AS updatedAt';

export function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = action();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    // 回滚失败保留原始错误作为 cause，避免覆盖首因。
    try {
      if (db.isTransaction) db.exec('ROLLBACK');
    } catch (rollbackError) {
      // eslint-disable-next-line preserve-caught-error -- 事务首因是 cause；当前回滚错误保留在 errors 中
      throw new AggregateError([error, rollbackError], '事务失败且回滚失败', { cause: error });
    }
    throw error;
  }
}

export function createRepositories(db: DatabaseSync): SyncConversationStore & {
  [
    K in keyof (SearchStore &
      PluginStore &
      TeamGroupPluginStore &
      PluginTeamDirectStore &
      ConnectionStore &
      SkillStore &
      SpeechStore &
      ImageGenerationStore &
      UsageStore &
      CharacterStore &
      CharacterLibraryStore &
      FileChangeStore &
      AutomationStore &
      SubagentStore &
      BrowserStore &
      TerminalStore &
      KnowledgeStore &
      ContextArchiveStore &
      ContextCompactionProgressStore &
      TeamWorkStore &
      ExternalWorkStore &
      TeamMessagingStore &
      TeamSkillStore &
      TeamReadStore &
      MomentsStore &
      TownEventsStore &
      GameStore &
      MemoryStore &
      ComputerStore &
      McpStore)
  ]: (
    ...args: Parameters<
      (SearchStore &
        PluginStore &
        TeamGroupPluginStore &
        PluginTeamDirectStore &
        ConnectionStore &
        SkillStore &
        SpeechStore &
        ImageGenerationStore &
        UsageStore &
        CharacterStore &
        CharacterLibraryStore &
        FileChangeStore &
        AutomationStore &
        SubagentStore &
        BrowserStore &
        TerminalStore &
        KnowledgeStore &
        ContextArchiveStore &
        ContextCompactionProgressStore &
        TeamWorkStore &
        ExternalWorkStore &
        TeamMessagingStore &
        TeamSkillStore &
        TeamReadStore &
        MomentsStore &
        TownEventsStore &
        GameStore &
        MemoryStore &
        ComputerStore &
        McpStore)[K]
    >
  ) => Awaited<
    ReturnType<
      (SearchStore &
        PluginStore &
        TeamGroupPluginStore &
        PluginTeamDirectStore &
        ConnectionStore &
        SkillStore &
        SpeechStore &
        ImageGenerationStore &
        UsageStore &
        CharacterStore &
        CharacterLibraryStore &
        FileChangeStore &
        AutomationStore &
        SubagentStore &
        BrowserStore &
        TerminalStore &
        KnowledgeStore &
        ContextArchiveStore &
        ContextCompactionProgressStore &
        TeamWorkStore &
        ExternalWorkStore &
        TeamMessagingStore &
        TeamSkillStore &
        TeamReadStore &
        MomentsStore &
        TownEventsStore &
        GameStore &
        MemoryStore &
        ComputerStore &
        McpStore)[K]
    >
  >;
} & SyncTeamGroupStore &
  ReturnType<typeof createImageOutputRepositories> & {
    interruptRuns(reason: string): number;
    recoverAutoSessionTitles(): void;
  } {
  const commands = createCommandRepositories(db, (action) =>
    db.isTransaction ? action() : transaction(db, action),
  );
  const memory = createMemoryRepositories(db, (action) => transaction(db, action));
  const teamGroups = createTeamGroupRepositories(db, (action) => transaction(db, action));
  const characterLibrary = createCharacterLibraryRepositories(db, {
    isTeamGroupSession: teamGroups.store.isTeamGroupSession,
    onDeleted: teamGroups.revokeCharacter,
    onInstalled: teamGroups.refreshCharacter,
  });
  const agentsAvailable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='subagent_tasks'").get(),
  );
  const attachmentsReady = attachmentsAvailable(db);
  const inputsAvailable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session_inputs'").get(),
  );
  const branchRunsAvailable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='conversation_branch_runs'").get(),
  );
  // 分支运行的引导仍记在最初来源运行上，读取时一并映射。
  const branchSourceRun = (runId: string): string[] => {
    if (!branchRunsAvailable) return [];
    const row = db
      .prepare('SELECT source_run_id FROM conversation_branch_runs WHERE run_id=?')
      .get(runId);
    return row ? [String(row['source_run_id'])] : [];
  };
  const sideChatsAvailable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='side_chats'").get(),
  );
  const listedSessionFilters = [
    `sessions.session_id NOT GLOB '${teamDirectPrefix}*'`,
    `sessions.session_id NOT GLOB '${teamGroupSessionPrefix}*'`,
    ...(agentsAvailable
      ? [
          'NOT EXISTS(SELECT 1 FROM subagent_sessions a WHERE a.child_session_id=sessions.session_id)',
        ]
      : []),
    // 侧聊会话只经主会话的侧边对话标签访问，不进入会话列表。
    ...(sideChatsAvailable
      ? ['NOT EXISTS(SELECT 1 FROM side_chats c WHERE c.side_session_id=sessions.session_id)']
      : []),
  ];
  const columns = db.prepare('PRAGMA table_info(sessions)').all();
  const modesAvailable = columns.some((column) => column['name'] === 'conversation_mode');
  const workspaceAvailable = columns.some((column) => column['name'] === 'workspace_root');
  const projectsAvailable = columns.some((column) => column['name'] === 'workspace_id');
  const projectFoldersAvailable = columns.some((column) => column['name'] === 'project_revision');
  const sidebarAvailable = columns.some((column) => column['name'] === 'pinned_at');
  const autoTitleAvailable = columns.some((column) => column['name'] === 'auto_title_state');
  const hasAutoTitleSource = `EXISTS (
    SELECT 1 FROM messages m
    JOIN runs r ON r.run_id=m.run_id AND r.session_id=m.session_id AND r.input_message_id=m.message_id
    WHERE m.session_id=sessions.session_id AND m.sequence=1 AND m.message_id=?
      AND m.role='user' AND m.status='complete' AND m.content<>'' AND r.source='user'
      AND NOT EXISTS (SELECT 1 FROM run_origins o WHERE o.run_id=r.run_id)
      AND NOT EXISTS (SELECT 1 FROM conversation_command_messages c WHERE c.message_id=m.message_id)
  )`;
  const reasoningAvailable = columns.some((column) => column['name'] === 'reasoning_level');
  const characterBindingsAvailable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='conversation_characters'").get(),
  );
  const SESSION_BASE = workspaceAvailable
    ? SESSION_COLUMNS
    : SESSION_COLUMNS.replace('workspace_root', 'NULL');
  const SESSION =
    SESSION_BASE +
    (modesAvailable ? ', conversation_mode AS conversationMode' : ", 'work' AS conversationMode") +
    (projectsAvailable
      ? ', workspace_id AS workspaceId, workspace_bound_at AS workspaceBoundAt, permission_mode AS permissionMode'
      : '') +
    (projectFoldersAvailable ? ', project_revision AS projectRevision' : '') +
    (sidebarAvailable
      ? ', pinned_at AS pinnedAt, archived_at AS archivedAt, is_unread AS isUnread'
      : ', NULL AS pinnedAt, NULL AS archivedAt, 0 AS isUnread') +
    (reasoningAvailable ? ', reasoning_level AS reasoningLevel' : ', NULL AS reasoningLevel') +
    (characterBindingsAvailable
      ? ', (SELECT character_id FROM conversation_characters WHERE session_id=sessions.session_id) AS characterId, (SELECT revision FROM conversation_characters WHERE session_id=sessions.session_id) AS characterRevision'
      : '');
  const commandsAvailable = db
    .prepare('PRAGMA table_info(runs)')
    .all()
    .some((row) => row['name'] === 'shell_snapshot');
  const searchAvailable = db
    .prepare('PRAGMA table_info(runs)')
    .all()
    .some((row) => row['name'] === 'search_plan');
  const inputContexts = createMessageInputContexts(db);
  const summaryProjectionVersion = db
    .prepare('PRAGMA table_info(context_compactions)')
    .all()
    .some((row) => row['name'] === 'model_history_version');
  const MESSAGE =
    (inputContexts.available
      ? BASE_MESSAGE_COLUMNS.replace(
          'length(content) AS contentLength',
          '(length(content) + COALESCE((SELECT length(payload) + 512 FROM message_input_contexts WHERE message_id=messages.message_id), 0)) AS contentLength',
        )
      : BASE_MESSAGE_COLUMNS) + (commandsAvailable ? ', source' : '');
  const RUN =
    (workspaceAvailable ? RUN_COLUMNS : RUN_COLUMNS.replace('workspace_root', 'NULL')) +
    (projectsAvailable
      ? ', workspace_id AS workspaceId, permission_mode AS permissionMode, policy_version AS policyVersion'
      : '') +
    (projectFoldersAvailable ? ', project_roots AS projectRoots' : '') +
    (commandsAvailable ? ', shell_snapshot AS shellSnapshot, source' : '') +
    (searchAvailable ? ', search_plan AS searchPlan' : '') +
    (modesAvailable ? ', conversation_mode AS conversationMode' : " , 'work' AS conversationMode");
  const partsAvailable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'message_parts'").get(),
  );
  const toolsAvailable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'tool_executions'").get(),
  );
  const attentionTables = new Set(
    db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name IN ('tool_questions','tool_approvals','team_work_questions')",
      )
      .all()
      .map((row) => row['name']),
  );
  const one = <T>(sql: string, ...args: SQLInputValue[]): T | null =>
    (db.prepare(sql).get(...args) as unknown as T | undefined) ?? null;
  const normalizeSession = (session: SessionSummary | null): SessionSummary | null => {
    if (!session) return null;
    const { characterId, characterRevision, ...base } = session;
    return {
      ...base,
      ...(characterId && characterRevision ? { characterId, characterRevision } : {}),
      pinnedAt: session.pinnedAt == null ? null : Number(session.pinnedAt),
      archivedAt: session.archivedAt == null ? null : Number(session.archivedAt),
      isUnread: Boolean(session.isUnread),
    };
  };
  const getSession = (sessionId: string): SessionSummary | null =>
    normalizeSession(
      one(`SELECT ${SESSION} FROM sessions WHERE session_id = ?`, id.parse(sessionId)),
    );
  const workspaces = createWorkspaceRepositories(db, (action) =>
    db.isTransaction ? action() : transaction(db, action),
  );
  const decodeRun = (row: RunRecord | null): RunRecord | null =>
    row
      ? {
          ...row,
          ...(typeof row.projectRoots === 'string'
            ? { projectRoots: JSON.parse(row.projectRoots) as string[] }
            : {}),
          ...(typeof row.searchPlan === 'string'
            ? { searchPlan: searchPlanSchema.parse(JSON.parse(row.searchPlan)) }
            : {}),
          ...(typeof row.shellSnapshot === 'string'
            ? { shellSnapshot: shellSnapshotSchema.parse(JSON.parse(row.shellSnapshot)) }
            : {}),
        }
      : null;
  const getRun = (runId: string): RunRecord | null =>
    decodeRun(one(`SELECT ${RUN} FROM runs WHERE run_id = ?`, id.parse(runId)));
  const attempts = createModelAttemptRepositories(db, (action) =>
    db.isTransaction ? action() : transaction(db, action),
  );
  const compactionProgress = createContextCompactionProgressRepositories(db, (action) =>
    db.isTransaction ? action() : transaction(db, action),
  );
  // 收到回信后的转述属于用户；只有收件人处理普通留言或代问的轮次仅展示回执。
  const receiptOnlyRun = 'r.input_message_id GLOB ? AND r.input_message_id NOT GLOB ?';
  const receiptOnlyPatterns = [teamNoticeInputId('') + '*', teamNoticeInputId('', 'reply') + '*'];
  const getMessage = (messageId: string): MessageRecord | null => {
    const message = one<Omit<MessageRecord, 'parts'>>(
      `SELECT ${MESSAGE}, content FROM messages WHERE message_id = ?`,
      id.parse(messageId),
    );
    const inputContext = message?.role === 'user' ? inputContexts.read(messageId) : undefined;
    const teamReceiptOnly =
      message &&
      isTeamDirectSession(message.sessionId) &&
      one(
        `SELECT 1 FROM runs r WHERE r.run_id=? AND ${receiptOnlyRun}`,
        message.runId,
        ...receiptOnlyPatterns,
      );
    const attachments =
      message?.role === 'user' && attachmentsReady
        ? listAttachments(db, 'message_id', messageId).map(attachmentView)
        : [];
    const modelRequest =
      message?.role === 'assistant' ? attempts.getModelRetryState(message.runId) : null;
    const contextCompaction =
      message?.role === 'assistant' ? compactionProgress.get(message.runId) : null;
    const command = readConversationCommandMessage(db, messageId);
    const steers =
      message?.role === 'assistant' && inputsAvailable
        ? listRunSteers(db, [message.runId, ...branchSourceRun(message.runId)])
        : [];
    return message
      ? {
          ...message,
          ...(teamReceiptOnly ? { teamReceiptOnly: true as const } : {}),
          ...(steers.length ? { steers } : {}),
          ...(command ? { command } : {}),
          ...(inputContext ? { inputContext } : {}),
          ...(attachments.length ? { attachments } : {}),
          parts: readMessageParts(db, messageId),
          ...(modelRequest ? { modelRequest } : {}),
          ...(contextCompaction ? { contextCompaction } : {}),
        }
      : null;
  };
  const requireRun = (runId: string): RunRecord =>
    getRun(runId) ?? fail('run-missing', '运行不存在');
  const touchSession = (sessionId: string, preview: string, now: number): void => {
    db.prepare(
      'UPDATE sessions SET preview = ?, updated_at = max(updated_at, ?) WHERE session_id = ?',
    ).run(pluginPromptDisplayText(preview).slice(0, 160), now, sessionId);
  };

  const resolveParts = (
    previous: MessageRecord,
    input: SaveOutput,
    state: ChatMessagePart['state'] = 'streaming',
  ): ChatMessagePart[] => {
    if (input.parts) return input.parts;
    if (previous.parts.some((part) => part.kind !== 'text') || previous.parts.length > 1)
      fail('legacy-output-conflict', '旧正文调用不能覆盖已保存的有序正文或推理分块');
    if (!input.content && !previous.parts.length) return [];
    const existing = previous.parts[0];
    return [
      {
        partId: existing?.partId ?? `${previous.messageId}:text:0`,
        kind: 'text',
        ordinal: 0,
        text: input.content!,
        state,
        startedAt: existing?.startedAt ?? previous.createdAt,
        endedAt: state === 'streaming' ? null : (existing?.endedAt ?? Date.now()),
      },
    ];
  };

  return {
    beginContextCompactionProgress: compactionProgress.beginContextCompactionProgress,
    ...createConversationCommandRepositories(db, (action) => transaction(db, action), getSession),
    updateContextCompactionProgress: compactionProgress.updateContextCompactionProgress,
    getContextCompaction(sessionId) {
      const row = db
        .prepare(
          `SELECT through_sequence, summary, created_at FROM context_compactions WHERE session_id=? AND (${summaryProjectionVersion ? 'model_history_version=1 OR ' : ''}NOT EXISTS (SELECT 1 FROM messages WHERE messages.session_id=context_compactions.session_id AND messages.sequence<=context_compactions.through_sequence AND NOT (${modelMessagePredicate(db)})))`,
        )
        .get(id.parse(sessionId));
      return row
        ? {
            throughSequence: Number(row['through_sequence']),
            summary: String(row['summary']),
            createdAt: Number(row['created_at']),
          }
        : null;
    },
    beginContextCompactionAttempt(value) {
      const input = z
        .object({ attemptId: id, sessionId: id, runId: id, modelId: z.string().min(1).max(256) })
        .strict()
        .parse(value);
      transaction(db, () => {
        const run = requireRun(input.runId);
        if (run.status !== 'running' || run.sessionId !== input.sessionId)
          fail('run-finished', '运行已结束，无法开始上下文压缩');
        db.prepare(
          "INSERT INTO context_compaction_attempts(attempt_id,session_id,run_id,model_id,status,started_at) VALUES(?,?,?,?,'requesting',?)",
        ).run(input.attemptId, input.sessionId, input.runId, input.modelId, Date.now());
      });
    },
    completeContextCompactionAttempt(value) {
      const input = z
        .object({ attemptId: id, runId: id, usage: modelTokenUsageSchema.optional() })
        .strict()
        .parse(value);
      transaction(db, () => {
        const run = requireRun(input.runId);
        if (run.status !== 'running') fail('run-finished', '运行已结束');
        const result = db
          .prepare(
            "UPDATE context_compaction_attempts SET status='succeeded',finished_at=?,input_tokens=?,output_tokens=?,reasoning_tokens=?,cache_read_tokens=?,cache_write_tokens=?,total_tokens=? WHERE attempt_id=? AND run_id=? AND status='requesting'",
          )
          .run(
            Date.now(),
            input.usage?.inputTokens ?? null,
            input.usage?.outputTokens ?? null,
            input.usage?.reasoningTokens ?? null,
            input.usage?.cacheReadTokens ?? null,
            input.usage?.cacheWriteTokens ?? null,
            input.usage?.totalTokens ?? null,
            input.attemptId,
            input.runId,
          );
        if (Number(result.changes) !== 1) fail('attempt-conflict', '上下文压缩请求已结束');
      });
    },
    failContextCompactionAttempt(value) {
      const input = z
        .object({
          attemptId: id,
          runId: id,
          status: z.enum(['failed', 'cancelled']),
          usage: modelTokenUsageSchema.optional(),
        })
        .strict()
        .parse(value);
      transaction(db, () => {
        const result = db
          .prepare(
            "UPDATE context_compaction_attempts SET status=?,finished_at=?,input_tokens=?,output_tokens=?,reasoning_tokens=?,cache_read_tokens=?,cache_write_tokens=?,total_tokens=? WHERE attempt_id=? AND run_id=? AND status='requesting'",
          )
          .run(
            input.status,
            Date.now(),
            input.usage?.inputTokens ?? null,
            input.usage?.outputTokens ?? null,
            input.usage?.reasoningTokens ?? null,
            input.usage?.cacheReadTokens ?? null,
            input.usage?.cacheWriteTokens ?? null,
            input.usage?.totalTokens ?? null,
            input.attemptId,
            input.runId,
          );
        if (Number(result.changes) !== 1) fail('attempt-conflict', '上下文压缩请求已结束');
      });
    },
    saveContextCompaction(value) {
      const input = z
        .object({
          sessionId: id,
          runId: id,
          attemptId: id,
          throughSequence: z.number().int().positive(),
          expectedThroughSequence: z.number().int().nonnegative(),
          summary: z.string().min(1).max(262144),
          usage: modelTokenUsageSchema.optional(),
          progressOperationId: id.optional(),
        })
        .strict()
        .parse(value);
      return transaction(db, () => {
        const run = requireRun(input.runId);
        if (run.sessionId !== input.sessionId || run.status !== 'running')
          fail('run-finished', '运行已结束，无法保存上下文摘要');
        const attempt = db
          .prepare(
            "SELECT attempt_id FROM context_compaction_attempts WHERE attempt_id=? AND run_id=? AND session_id=? AND status='requesting'",
          )
          .get(input.attemptId, input.runId, input.sessionId);
        if (!attempt) fail('attempt-conflict', '上下文压缩请求不存在或已结束');
        const previous = db
          .prepare('SELECT through_sequence FROM context_compactions WHERE session_id=?')
          .get(input.sessionId);
        if (Number(previous?.['through_sequence'] ?? 0) !== input.expectedThroughSequence)
          fail('attempt-conflict', '上下文摘要已变化');
        const boundary = db
          .prepare(
            `SELECT m.sequence FROM messages m JOIN runs r ON r.run_id=m.run_id AND r.session_id=m.session_id
             WHERE m.session_id=? AND m.sequence=? AND m.role='assistant' AND m.status IN ('complete','interrupted')
             AND r.status<>'running' AND ${modelMessagePredicate(db, 'm')}`,
          )
          .get(input.sessionId, input.throughSequence);
        const current = getMessage(run.inputMessageId);
        if (
          !boundary ||
          !current ||
          input.throughSequence >= current.sequence ||
          input.throughSequence <= input.expectedThroughSequence
        )
          fail('attempt-conflict', '上下文摘要边界无效');
        const now = Date.now();
        db.prepare(
          `INSERT INTO context_compactions(session_id,through_sequence,summary,run_id,created_at)
           VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET
           through_sequence=excluded.through_sequence,summary=excluded.summary,
           run_id=excluded.run_id,created_at=excluded.created_at`,
        ).run(input.sessionId, input.throughSequence, input.summary, input.runId, now);
        if (summaryProjectionVersion)
          db.prepare(
            'UPDATE context_compactions SET model_history_version=1 WHERE session_id=?',
          ).run(input.sessionId);
        db.prepare(
          "UPDATE context_compaction_attempts SET status='succeeded',finished_at=?,input_tokens=?,output_tokens=?,reasoning_tokens=?,cache_read_tokens=?,cache_write_tokens=?,total_tokens=? WHERE attempt_id=?",
        ).run(
          now,
          input.usage?.inputTokens ?? null,
          input.usage?.outputTokens ?? null,
          input.usage?.reasoningTokens ?? null,
          input.usage?.cacheReadTokens ?? null,
          input.usage?.cacheWriteTokens ?? null,
          input.usage?.totalTokens ?? null,
          input.attemptId,
        );
        if (input.progressOperationId)
          return compactionProgress.completeSummary(input.runId, input.progressOperationId, now);
      });
    },
    listToolResultPrunes(sessionId) {
      return (
        db
          .prepare(
            'SELECT execution_id FROM tool_result_model_prunes WHERE session_id=? ORDER BY execution_id',
          )
          .all(id.parse(sessionId)) as { execution_id: string }[]
      ).map((row) => String(row.execution_id));
    },
    markToolResultsPruned(value) {
      const input = z
        .object({ sessionId: id, executionIds: z.array(id).max(2048) })
        .strict()
        .parse(value);
      if (!input.executionIds.length) return;
      transaction(db, () => {
        if (!getSession(input.sessionId)) fail('session-missing', '会话不存在');
        const exists = db.prepare('SELECT 1 FROM tool_executions WHERE execution_id=?');
        const insert = db.prepare(
          'INSERT OR IGNORE INTO tool_result_model_prunes(session_id,execution_id,policy_version,created_at) VALUES(?,?,?,?)',
        );
        const now = Date.now();
        for (const executionId of new Set(input.executionIds)) {
          if (!exists.get(executionId)) fail('tool-record-missing', '工具执行记录不存在');
          insert.run(input.sessionId, executionId, TOOL_RESULT_PRESSURE_PRUNE_VERSION, now);
        }
      });
    },
    getRunStepCheckpoint(value) {
      const input = z.object({ runId: id, sessionId: id }).strict().parse(value);
      const row = db
        .prepare(
          'SELECT through_part_ordinal, summary, created_at FROM run_step_checkpoints WHERE run_id=? AND session_id=?',
        )
        .get(input.runId, input.sessionId);
      return row
        ? {
            throughPartOrdinal: Number(row['through_part_ordinal']),
            summary: String(row['summary']),
            createdAt: Number(row['created_at']),
          }
        : null;
    },
    saveRunStepCheckpoint(value) {
      const input = z
        .object({
          runId: id,
          sessionId: id,
          attemptId: id,
          throughPartOrdinal: z.number().int().nonnegative(),
          expectedThroughPartOrdinal: z.number().int().min(-1),
          summary: z.string().min(1).max(262144),
          usage: modelTokenUsageSchema.optional(),
        })
        .strict()
        .parse(value);
      transaction(db, () => {
        const run = requireRun(input.runId);
        if (run.sessionId !== input.sessionId || run.status !== 'running')
          fail('run-finished', '运行已结束，无法保存步骤检查点');
        const attempt = db
          .prepare(
            "SELECT attempt_id FROM context_compaction_attempts WHERE attempt_id=? AND run_id=? AND session_id=? AND status='requesting'",
          )
          .get(input.attemptId, input.runId, input.sessionId);
        if (!attempt) fail('attempt-conflict', '上下文压缩请求不存在或已结束');
        const previous = db
          .prepare(
            'SELECT through_part_ordinal FROM run_step_checkpoints WHERE run_id=? AND session_id=?',
          )
          .get(input.runId, input.sessionId);
        if (Number(previous?.['through_part_ordinal'] ?? -1) !== input.expectedThroughPartOrdinal)
          fail('attempt-conflict', '步骤检查点已变化');
        if (input.throughPartOrdinal <= input.expectedThroughPartOrdinal)
          fail('attempt-conflict', '步骤检查点边界无效');
        const boundary = db
          .prepare('SELECT 1 FROM message_parts WHERE message_id=? AND ordinal=?')
          .get(run.outputMessageId, input.throughPartOrdinal);
        if (!boundary) fail('attempt-conflict', '步骤检查点边界无效');
        const open = db
          .prepare(
            "SELECT 1 FROM tool_executions WHERE run_id=? AND ordinal<=? AND status IN ('input-streaming','queued','running') LIMIT 1",
          )
          .get(input.runId, input.throughPartOrdinal);
        if (open) fail('attempt-conflict', '步骤检查点边界未闭合');
        const now = Date.now();
        db.prepare(
          `INSERT INTO run_step_checkpoints(run_id,session_id,through_part_ordinal,summary,policy_version,attempt_id,created_at)
           VALUES(?,?,?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET
           session_id=excluded.session_id,through_part_ordinal=excluded.through_part_ordinal,
           summary=excluded.summary,policy_version=excluded.policy_version,
           attempt_id=excluded.attempt_id,created_at=excluded.created_at`,
        ).run(
          input.runId,
          input.sessionId,
          input.throughPartOrdinal,
          input.summary,
          RUN_STEP_CHECKPOINT_POLICY_VERSION,
          input.attemptId,
          now,
        );
        db.prepare(
          "UPDATE context_compaction_attempts SET status='succeeded',finished_at=?,input_tokens=?,output_tokens=?,reasoning_tokens=?,cache_read_tokens=?,cache_write_tokens=?,total_tokens=? WHERE attempt_id=? AND run_id=? AND session_id=? AND status='requesting'",
        ).run(
          now,
          input.usage?.inputTokens ?? null,
          input.usage?.outputTokens ?? null,
          input.usage?.reasoningTokens ?? null,
          input.usage?.cacheReadTokens ?? null,
          input.usage?.cacheWriteTokens ?? null,
          input.usage?.totalTokens ?? null,
          input.attemptId,
          input.runId,
          input.sessionId,
        );
      });
    },
    ...createSearchRepositories(db),
    ...createPluginRepositories(db),
    ...createTeamGroupPluginRepositories(db),
    ...createConnectionRepositories(db),
    ...createSkillRepositories(db),
    ...createSpeechRepositories(db),
    ...createImageGenerationRepositories(db, (action) => transaction(db, action)),
    ...createImageOutputRepositories(db),
    ...createCharacterRepositories(db),
    ...characterLibrary,
    ...attempts,
    ...createUsageStatsRepositories(db),
    ...commands,
    ...createTeamWorkRepositories(
      db,
      (action) => transaction(db, action),
      commands.getDefaultPermission,
    ),
    ...createExternalWorkRepositories(db, (action) => transaction(db, action)),
    ...createApprovalRepositories(db, (action) => transaction(db, action)),
    ...createQuestionRepositories(db, (action) => transaction(db, action)),
    ...createContextArchiveRepositories(db, (action) =>
      db.isTransaction ? action() : transaction(db, action),
    ),
    ...createKnowledgeRepositories(db, (action) =>
      db.isTransaction ? action() : transaction(db, action),
    ),
    ...createUserTerminalRepositories(db),
    ...createBrowserRepositories(db),
    ...createSubagentRepositories(db, (action) => transaction(db, action)),
    ...createTodoRepositories(db, (action) => transaction(db, action)),
    ...createConversationBranchRepositories(db, (action) => transaction(db, action), getSession),
    ...createSideChatRepositories(db, (action) => transaction(db, action), getSession),
    ...createSessionInputRepositories(db, (action) => transaction(db, action)),
    ...createAttachmentRepositories(db, (action) =>
      db.isTransaction ? action() : transaction(db, action),
    ),
    ...createAutomationRepositories(db, (action) =>
      db.isTransaction ? action() : transaction(db, action),
    ),
    ...workspaces,
    getBoundWorkspace(sessionId: string) {
      const session = getSession(sessionId);
      if (!session?.workspaceId || !session.workspaceRoot || session.workspaceBoundAt == null)
        return null;
      const { workspaceId, workspaceRoot: root, projectRevision } = session;
      if (
        projectRevision != null &&
        !workspaces.projectRoots(workspaceId, root, projectRevision).length
      )
        return null;
      return { workspaceId, root };
    },
    setPermission(value) {
      workspaces.setPermission(value);
      return getSession(value.sessionId)!;
    },
    setReasoningLevel(value) {
      workspaces.setReasoningLevel(value);
      return getSession(value.sessionId)!;
    },
    ...createToolRepositories(db, (action) => transaction(db, action)),
    ...createFileChangeRepositories(db, (action) => transaction(db, action)),
    ...createImageContextRepositories(db, (action) => transaction(db, action)),
    ...createMessageImageRepositories(db, (action) => transaction(db, action)),
    ...createTeamMessagingRepositories(db, (action) => transaction(db, action)),
    ...teamGroups.store,
    ...createTeamSkillRepositories(db, (action) => transaction(db, action)),
    ...createTeamReadRepositories(
      db,
      (action) => transaction(db, action),
      commands.getDefaultPermission,
    ),
    ...createMomentsRepositories(db, (action) => transaction(db, action)),
    ...createTownEventsRepositories(db, (action) => transaction(db, action)),
    ...createGamesRepositories(db, (action) => transaction(db, action)),
    ...memory,
    ...computerRepository(db, (action) => transaction(db, action)),
    ...createMcpRepositories(db, (action) => transaction(db, action)),
    ...createImageAnnotationRepositories(db, (action) => transaction(db, action)),
    ...createImageUploadRepositories(db),
    setSessionWorkspace(value) {
      const input = z
        .object({ sessionId: id, workspaceRoot: z.string().min(1).max(4096) })
        .strict()
        .parse(value);
      return transaction(db, () => {
        if (!getSession(input.sessionId)) fail('session-missing', '会话不存在');
        if (projectsAvailable && getSession(input.sessionId)?.workspaceBoundAt != null)
          fail('workspace-bound', '会话工作区已永久绑定');
        if (projectsAvailable) {
          const workspace = workspaces.registerWorkspace(
            {
              workspaceId: randomUUID(),
              root: input.workspaceRoot,
              kind: 'project',
              selected: false,
            },
            getSession(input.sessionId)?.conversationMode ?? 'work',
          );
          db.prepare('UPDATE sessions SET workspace_id=? WHERE session_id=?').run(
            workspace.workspaceId,
            input.sessionId,
          );
        }
        if (
          db
            .prepare("SELECT 1 FROM runs WHERE session_id = ? AND status = 'running'")
            .get(input.sessionId)
        )
          fail('session-busy', '运行中不能更改工作区');
        db.prepare('UPDATE sessions SET workspace_root = ? WHERE session_id = ?').run(
          input.workspaceRoot,
          input.sessionId,
        );
        return getSession(input.sessionId)!;
      });
    },
    getSession,
    getRun,
    getActiveRun(sessionId) {
      return decodeRun(
        one<RunRecord>(
          `SELECT ${RUN} FROM runs WHERE session_id = ? AND status = 'running'`,
          id.parse(sessionId),
        ),
      );
    },
    getMessage,
    createSession(value) {
      const input = sessionInput.parse(value);
      if (isTeamGroupSessionId(input.sessionId))
        fail('session-missing', '部门群回复只允许从群聊入口运行');
      return transaction(db, () => {
        const previous = getSession(input.sessionId);
        if (previous) {
          if (
            previous.title !== input.title ||
            previous.conversationMode !== input.conversationMode
          )
            fail('session-conflict', '会话标识已用于不同内容');
          return previous;
        }
        const now = Date.now();
        db.prepare(
          'INSERT INTO sessions(session_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
        ).run(input.sessionId, input.title, now, now);
        if (modesAvailable)
          db.prepare('UPDATE sessions SET conversation_mode=? WHERE session_id=?').run(
            input.conversationMode,
            input.sessionId,
          );
        else if (input.conversationMode !== 'work')
          fail('mode-storage-unavailable', '模式存储尚未准备');
        return getSession(input.sessionId)!;
      });
    },
    listTeamDirectChats() {
      return db
        .prepare(
          `SELECT c.character_id AS characterId, c.revision AS characterRevision, l.latest_revision AS latestCharacterRevision,
        s.session_id AS sessionId, s.updated_at AS updatedAt, s.reasoning_level AS reasoningLevel,
        coalesce((SELECT substr(m.content,1,180) FROM messages m JOIN runs r ON r.run_id=m.run_id
          WHERE m.session_id=s.session_id AND m.role='assistant' AND m.content<>'' AND NOT (${receiptOnlyRun})
          ORDER BY m.sequence DESC LIMIT 1),'') AS lastReply
        FROM sessions s JOIN conversation_characters c ON c.session_id=s.session_id
        JOIN character_library l ON l.character_id=c.character_id
        WHERE s.session_id GLOB ?`,
        )
        .all(...receiptOnlyPatterns, teamDirectPrefix + '*') as unknown as TeamDirectSummary[];
    },
    listSessions(value) {
      const input = sessionPage.parse(value);
      const cursor = input.before;
      const archiveFilter = sidebarAvailable
        ? input.archived
          ? 'archived_at IS NOT NULL'
          : 'archived_at IS NULL'
        : input.archived
          ? '0'
          : '1';
      const filters = [
        archiveFilter,
        ...listedSessionFilters,
        modesAvailable ? 'conversation_mode = ?' : input.conversationMode === 'work' ? '1' : '0',
        ...(cursor ? ['(updated_at, session_id) < (?, ?)'] : []),
      ];
      const rows = db
        .prepare(
          `SELECT ${SESSION} FROM sessions WHERE ${filters.join(' AND ')} ORDER BY updated_at DESC, session_id DESC LIMIT ?`,
        )
        .all(
          ...(modesAvailable ? [input.conversationMode] : []),
          ...(cursor ? [cursor.updatedAt, cursor.sessionId] : []),
          input.limit + 1,
        ) as unknown as SessionSummary[];
      const more = rows.length > input.limit;
      const items = rows.slice(0, input.limit).map((row) => normalizeSession(row)!);
      const last = items.at(-1);
      return {
        items,
        nextCursor: more && last ? { updatedAt: last.updatedAt, sessionId: last.sessionId } : null,
      };
    },
    listWorkSessionAttention() {
      if (!toolsAvailable) return [];
      const waiting = [];
      if (attentionTables.has('tool_questions')) {
        const ownQuestions = attentionTables.has('team_work_questions')
          ? 'AND NOT EXISTS(SELECT 1 FROM team_work_questions w WHERE w.parent_question_id=q.question_id)'
          : '';
        waiting.push(`
          SELECT t.run_id, CASE t.name WHEN 'BrowserControl' THEN 'browser-assistance' ELSE 'question' END AS kind
          FROM tool_questions q JOIN tool_executions t ON t.execution_id=q.execution_id AND t.run_id=q.run_id
          WHERE q.status='pending' AND t.status='running' AND t.name IN ('Ask','BrowserControl') ${ownQuestions}`);
      }
      if (attentionTables.has('tool_approvals')) {
        // 权限确认可能发生在工具领取前；单个工具也可能先于整轮停止。
        waiting.push(`
          SELECT t.run_id, 'approval' AS kind FROM tool_approvals a JOIN tool_executions t USING(execution_id)
          WHERE a.status='pending' AND a.automatic=0 AND t.status IN ('queued','running')`);
      }
      if (!waiting.length) return [];
      return db
        .prepare(
          `WITH waiting AS (${waiting.join(' UNION ALL ')})
           SELECT DISTINCT sessions.session_id AS sessionId, r.run_id AS runId, waiting.kind
           FROM waiting JOIN runs r USING(run_id) JOIN sessions ON sessions.session_id=r.session_id
           WHERE r.status='running' AND ${listedSessionFilters.join(' AND ')}
             ${modesAvailable ? "AND sessions.conversation_mode='work'" : ''}
           ORDER BY sessionId, waiting.kind`,
        )
        .all() as unknown as WorkSessionAttentionRecord[];
    },
    updateSessionSidebar(value) {
      const input = sessionSidebarInput.parse(value);
      if (!sidebarAvailable) fail('sidebar-storage-unavailable', '会话列表状态尚未准备');
      return transaction(db, () => {
        if (!getSession(input.sessionId)) fail('session-missing', '会话不存在');
        if (
          input.archived &&
          agentsAvailable &&
          db
            .prepare(
              "SELECT 1 FROM subagent_tasks WHERE root_session_id=? AND status IN ('queued','running')",
            )
            .get(input.sessionId)
        )
          fail('session-busy', '先停止整轮并核对子任务，再归档会话');
        if (
          input.archived &&
          db
            .prepare("SELECT 1 FROM runs WHERE session_id=? AND status='running'")
            .get(input.sessionId)
        )
          fail('session-busy', '会话仍有运行中的任务');
        const assignments: string[] = [];
        const values: SQLInputValue[] = [];
        if (input.pinned !== undefined) {
          assignments.push('pinned_at=?');
          values.push(input.pinned ? Date.now() : null);
        }
        if (input.title !== undefined) {
          assignments.push('title=?');
          values.push(input.title);
        }
        if (input.archived !== undefined) {
          assignments.push('archived_at=?');
          values.push(input.archived ? Date.now() : null);
        }
        if (autoTitleAvailable && (input.title !== undefined || input.archived === true))
          assignments.push("auto_title_state='unavailable'");
        if (input.unread !== undefined) {
          assignments.push('is_unread=?');
          values.push(Number(input.unread));
        }
        db.prepare(`UPDATE sessions SET ${assignments.join(',')} WHERE session_id=?`).run(
          ...values,
          input.sessionId,
        );
        return getSession(input.sessionId)!;
      });
    },
    claimAutoSessionTitle(value) {
      const { sessionId, inputMessageId } = autoSessionTitleInput.parse(value);
      if (!autoTitleAvailable) return false;
      const { changes } = db
        .prepare(
          `UPDATE sessions SET auto_title_state='claimed'
           WHERE session_id=? AND auto_title_state='available' AND archived_at IS NULL
             AND ${hasAutoTitleSource}`,
        )
        .run(sessionId, inputMessageId);
      return changes === 1;
    },
    commitAutoSessionTitle(value) {
      const { sessionId, inputMessageId, title } = autoSessionTitleCommit.parse(value);
      if (!autoTitleAvailable) return false;
      const { changes } = db
        .prepare(
          `UPDATE sessions SET title=?, auto_title_state='unavailable'
           WHERE session_id=? AND auto_title_state='claimed' AND archived_at IS NULL
             AND ${hasAutoTitleSource}`,
        )
        .run(title, sessionId, inputMessageId);
      return changes === 1;
    },
    recoverAutoSessionTitles() {
      if (autoTitleAvailable)
        db.exec(
          "UPDATE sessions SET auto_title_state='unavailable' WHERE auto_title_state<>'unavailable'",
        );
    },
    beginRun(value) {
      const input = runInput.parse(value);
      if (input.inputMessageId === input.outputMessageId)
        fail('message-id-conflict', '输入与输出消息必须使用不同标识');
      return transaction(db, () => {
        if (
          db
            .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='command_followups'")
            .get()
        ) {
          const queued = db
            .prepare(
              'SELECT q.content,q.session_id,r.status FROM command_followups q JOIN runs r ON r.run_id=q.origin_run_id WHERE q.request_id=?',
            )
            .get(input.requestKey);
          if (
            queued &&
            (queued['session_id'] !== input.sessionId ||
              queued['content'] !== input.content ||
              queued['status'] === 'running')
          )
            fail('queued-command-conflict', '排队消息不匹配或旧运行尚未结束');
        }
        const previous = decodeRun(
          one<RunRecord>(
            `SELECT ${RUN} FROM runs WHERE session_id = ? AND request_key = ?`,
            input.sessionId,
            input.requestKey,
          ),
        );
        verifyExternalWorkAdmission(db, input, previous?.runId);
        teamGroups.checkRun(input, previous?.runId);
        if (
          input.teamGroupReply &&
          (input.attachments ||
            input.inputContext ||
            input.workspaceId ||
            input.workspaceRoot ||
            input.searchPlan ||
            input.teamWorkTaskId ||
            input.teamWorkSelection ||
            input.origin ||
            input.agentTaskId ||
            input.conversationCommand ||
            input.queuedInput ||
            input.notificationExecutions)
        )
          fail('team-group-admission', '部门群回复只能使用群聊文本');
        if (previous) {
          checkTeamWorkRetry(db, input, previous.runId);
          checkExternalWorkAuthorizationRetry(db, input, previous.runId);
          if (input.conversationMode && input.conversationMode !== previous.conversationMode)
            fail('conversation-mode-conflict', '会话模式不能更改');
          characterLibrary.checkCharacterRetry(previous.runId, input.characterId);
          // First sends select a project ID; the primary path is derived by the host.
          const projectSelectionChanged =
            input.selectedProjectRevision !== undefined &&
            getSession(input.sessionId)?.projectRevision !== input.selectedProjectRevision;
          const sameSelectedProject =
            input.createSession &&
            !input.pinnedProject &&
            previous.projectRoots != null &&
            input.workspaceId === previous.workspaceId &&
            !projectSelectionChanged;
          if (
            getMessage(previous.inputMessageId)!.content !== input.content ||
            JSON.stringify(inputContexts.read(previous.inputMessageId)) !==
              JSON.stringify(input.inputContext) ||
            JSON.stringify(boundAttachmentIds(db, previous.inputMessageId)) !==
              JSON.stringify(input.attachments?.attachmentIds ?? []) ||
            previous.modelRef !== (input.modelRef ?? null) ||
            projectSelectionChanged ||
            (!sameSelectedProject && previous.workspaceRoot !== (input.workspaceRoot ?? null)) ||
            (projectsAvailable &&
              (previous.workspaceId !== (input.workspaceId ?? null) ||
                previous.permissionMode !== (input.permissionMode ?? null)))
          )
            fail('request-key-conflict', '重复请求的内容或模型选择不一致');
          return previous;
        }
        if (input.onlyExisting)
          fail('conversation-storage-failed', '运行终态尚未确认，请重启后核对');
        if (input.teamWorkTaskId && getSession(input.sessionId))
          fail('team-work-admission', '交办需要新的独立工作会话');
        if (
          input.queuedInput &&
          isTeamDirectSession(input.sessionId) &&
          (!input.characterId ||
            input.characterId !==
              noticeRecipient(db, input.sessionId, input.queuedInput.inputId, input.content))
        )
          fail('team-notice-obsolete', '收件人或来信已变化');
        if (inputsAvailable && input.queueGate && !input.queuedInput)
          assertQueueGate(db, input.sessionId);
        assertConversationCommandAdmission(db, input);
        if (input.createSession && !getSession(input.sessionId)) {
          const now = Date.now();
          db.prepare(
            'INSERT INTO sessions(session_id,title,created_at,updated_at) VALUES (?,?,?,?)',
          ).run(input.sessionId, input.title ?? '新会话', now, now);
          if (
            autoTitleAvailable &&
            input.content.trim() &&
            !input.conversationCommand &&
            !input.origin &&
            !input.agentTaskId &&
            !input.teamWorkTaskId &&
            !input.teamGroupReply &&
            !isTeamDirectSession(input.sessionId) &&
            input.source !== 'command-notification'
          )
            db.prepare("UPDATE sessions SET auto_title_state='available' WHERE session_id=?").run(
              input.sessionId,
            );
          if (modesAvailable)
            db.prepare('UPDATE sessions SET conversation_mode=? WHERE session_id=?').run(
              input.conversationMode ?? 'work',
              input.sessionId,
            );
        }
        if (input.agentTaskId) {
          if (!agentsAvailable) fail('subagent-unavailable', '子任务未准备');
          const t = db
            .prepare(
              'SELECT t.*,r.status parent_status FROM subagent_tasks t JOIN runs r ON r.run_id=t.parent_run_id WHERE task_id=?',
            )
            .get(input.agentTaskId);
          if (
            !t ||
            t.child_session_id !== input.sessionId ||
            t.status !== 'queued' ||
            t.stop_requested ||
            t.parent_status !== 'running'
          )
            fail('subagent-admission-conflict', '子任务已停止或父运行不再活跃');
        }
        const session = db
          .prepare('SELECT next_sequence FROM sessions WHERE session_id = ?')
          .get(input.sessionId);
        if (!session) fail('session-missing', '会话不存在');
        const conversationMode = getSession(input.sessionId)!.conversationMode ?? 'work';
        if (input.conversationMode && input.conversationMode !== conversationMode)
          fail('conversation-mode-conflict', '会话模式不能更改');
        const sequence = Number(session['next_sequence']);
        if (
          !input.conversationCommand &&
          !db
            .prepare(
              `SELECT 1 FROM messages WHERE session_id=? AND role='user' AND ${modelMessagePredicate(db)} LIMIT 1`,
            )
            .get(input.sessionId) &&
          input.title &&
          getSession(input.sessionId)?.title === '新会话'
        )
          db.prepare('UPDATE sessions SET title = ? WHERE session_id = ?').run(
            input.title,
            input.sessionId,
          );
        if (!Number.isSafeInteger(sequence + 2)) fail('sequence-exhausted', '会话序号超出安全范围');
        if (
          db
            .prepare("SELECT 1 FROM runs WHERE session_id = ? AND status = 'running'")
            .get(input.sessionId)
        )
          fail('session-busy', '会话已有运行中的请求');
        const now = Date.now();
        let projectRoots: string[] | undefined;
        if (projectsAvailable && input.workspaceId) {
          const workspace =
            workspaces.getWorkspace(input.workspaceId) ?? fail('workspace-missing', '工作区不存在');
          const existingSession = getSession(input.sessionId)!;
          const bound = existingSession.workspaceBoundAt != null;
          if (bound && existingSession.workspaceId !== input.workspaceId)
            fail('workspace-bound', '会话工作区已永久绑定');
          if (bound && existingSession.permissionMode !== input.permissionMode)
            fail('permission-conflict', '会话权限已变化，请重新提交');
          const root = bound
            ? existingSession.workspaceRoot
            : input.pinnedProject
              ? input.workspaceRoot
              : workspace.root;
          if (!root || root !== input.workspaceRoot)
            fail('workspace-conflict', '运行目录与工作区不一致');
          if (projectFoldersAvailable && workspace.kind === 'project') {
            if (
              !bound &&
              !input.pinnedProject &&
              input.projectRevision !== undefined &&
              input.projectRevision !== workspace.revision
            )
              fail('project-changed', '项目已变化，请重新选择后发送');
            const revision = bound
              ? (existingSession.projectRevision ?? 0)
              : input.pinnedProject
                ? input.projectRevision
                : workspace.revision;
            if (revision === undefined || revision > workspace.revision!)
              fail('project-changed', '项目目录绑定已失效');
            projectRoots = workspaces.projectRoots(workspace.workspaceId, root, revision);
            if (!bound) {
              if (!projectRoots.length) fail('workspace-invalid', '已选择的主要文件夹已从项目移除');
              db.prepare('UPDATE sessions SET project_revision=? WHERE session_id=?').run(
                revision,
                input.sessionId,
              );
            }
          }
          db.prepare(
            'UPDATE sessions SET workspace_id=?,workspace_root=?,workspace_bound_at=coalesce(workspace_bound_at,?),permission_mode=? WHERE session_id=?',
          ).run(workspace.workspaceId, root, now, input.permissionMode ?? 'auto', input.sessionId);
        }
        // 提交值固化进会话；未传档位（如通知续跑）不改写已有活值。
        if (reasoningAvailable && input.reasoningLevel !== undefined)
          db.prepare('UPDATE sessions SET reasoning_level=? WHERE session_id=?').run(
            input.reasoningLevel,
            input.sessionId,
          );
        db.prepare(
          'INSERT INTO runs(run_id, session_id, request_key, input_message_id, output_message_id, model_ref, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(
          input.runId,
          input.sessionId,
          input.requestKey,
          input.inputMessageId,
          input.outputMessageId,
          input.modelRef ?? null,
          'running',
          now,
        );
        if (modesAvailable)
          db.prepare('UPDATE runs SET conversation_mode=? WHERE run_id=?').run(
            conversationMode,
            input.runId,
          );
        if (input.agentTaskId) {
          db.prepare(
            "UPDATE subagent_tasks SET child_run_id=?,status='running' WHERE task_id=?",
          ).run(input.runId, input.agentTaskId);
          db.prepare("INSERT INTO run_origins VALUES(?,'subagent')").run(input.runId);
        }
        if (agentsAvailable && input.origin)
          db.prepare('INSERT INTO run_origins VALUES(?,?)').run(input.runId, input.origin);
        characterLibrary.admitCharacter(input);
        if (searchAvailable && input.searchPlan)
          db.prepare('UPDATE runs SET search_plan=? WHERE run_id=?').run(
            JSON.stringify(input.searchPlan),
            input.runId,
          );
        if (workspaceAvailable)
          db.prepare('UPDATE runs SET workspace_root = ? WHERE run_id = ?').run(
            input.workspaceRoot ?? null,
            input.runId,
          );
        if (projectRoots)
          db.prepare('UPDATE runs SET project_roots=? WHERE run_id=?').run(
            JSON.stringify(projectRoots),
            input.runId,
          );
        if (projectsAvailable)
          db.prepare(
            'UPDATE runs SET workspace_id=?,permission_mode=?,policy_version=? WHERE run_id=?',
          ).run(
            input.workspaceId ?? null,
            input.permissionMode ?? null,
            input.workspaceId ? 1 : null,
            input.runId,
          );
        if (commandsAvailable) {
          db.prepare('UPDATE runs SET shell_snapshot=?,source=? WHERE run_id=?').run(
            input.shellSnapshot ? JSON.stringify(input.shellSnapshot) : null,
            input.source ?? 'user',
            input.runId,
          );
          if (input.source === 'command-notification') {
            if (!input.notificationExecutions) fail('invalid-notification', '通知缺少来源任务');
            bindCommandBatch(db, input.notificationExecutions, input.sessionId, input.runId);
          } else if (input.notificationExecutions)
            fail('invalid-notification', '普通运行不能关联通知');
        }
        const insert = db.prepare(
          'INSERT INTO messages(message_id, session_id, run_id, sequence, role, status, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        insert.run(
          input.inputMessageId,
          input.sessionId,
          input.runId,
          sequence,
          'user',
          'complete',
          input.content,
          now,
          now,
        );
        if (input.inputContext)
          inputContexts.write(input.inputMessageId, input.inputContext, input.sessionId);
        if (input.attachments && 'draftId' in input.attachments)
          bindDraftAttachments(db, {
            ...input.attachments,
            sessionId: input.sessionId,
            messageId: input.inputMessageId,
            newSession:
              !isTeamDirectSession(input.sessionId) &&
              !db
                .prepare('SELECT 1 FROM messages WHERE session_id=? AND message_id<>? LIMIT 1')
                .get(input.sessionId, input.inputMessageId),
          });
        if (commandsAvailable)
          db.prepare('UPDATE messages SET source=? WHERE message_id=?').run(
            input.source ?? 'user',
            input.inputMessageId,
          );
        writeMessageParts(
          db,
          input.inputMessageId,
          0,
          input.content
            ? [
                {
                  partId: `${input.inputMessageId}:text:0`,
                  kind: 'text',
                  ordinal: 0,
                  text: input.content,
                  state: 'complete',
                  startedAt: now,
                  endedAt: now,
                },
              ]
            : [],
          { initialize: true },
        );
        insert.run(
          input.outputMessageId,
          input.sessionId,
          input.runId,
          sequence + 1,
          'assistant',
          'partial',
          '',
          now,
          now,
        );
        db.prepare(
          'UPDATE sessions SET next_sequence = next_sequence + 2 WHERE session_id = ?',
        ).run(input.sessionId);
        bindConversationCommandRun(db, input);
        if (input.queuedInput) {
          if (!inputsAvailable) fail('session-input-unavailable', '消息队列未准备');
          admitQueuedInput(db, input, input.queuedInput, now);
          // 派发：待发项的附件与领取队首、写入用户消息同一事务转为绑定；空列表时核对仍无附件。
          bindQueuedAttachments(db, {
            inputId: input.queuedInput.inputId,
            sessionId: input.sessionId,
            messageId: input.inputMessageId,
            attachmentIds: input.attachments?.attachmentIds ?? [],
            sha256: input.attachments?.sha256,
          });
        } else if (input.attachments && !('draftId' in input.attachments))
          fail('attachment-unavailable', '待发项附件只能随队列派发');
        if (readConversationCommandMessage(db, input.inputMessageId)?.modelVisible !== false)
          touchSession(input.sessionId, input.content, now);
        bindTeamWorkRun(db, input);
        bindExternalWorkRun(db, input);
        if (input.teamGroupReply) teamGroups.bindRun(input);
        else if (!input.externalWorkBinding) captureMemoryRunScopes(db, input.runId);
        return requireRun(input.runId);
      });
    },
    saveOutput(value) {
      // 宽松空值检查下 zod 推断与契约类型的可空字段形状不一致，断言回契约类型，运行时不变。
      const input = outputInput.parse(value) as SaveOutput;
      return transaction(db, () => {
        const run = requireRun(input.runId);
        if (run.status !== 'running') fail('run-finished', '运行已结束');
        const previous = getMessage(run.outputMessageId)!;
        writeMessageParts(db, run.outputMessageId, input.revision, resolveParts(previous, input), {
          legacyTextReplacement: 'content' in input,
        });
        const message = getMessage(run.outputMessageId)!;
        if (message.command?.modelVisible !== false)
          touchSession(run.sessionId, message.content, message.updatedAt);
        const { content: _body, parts: _parts, ...summary } = message;
        return summary;
      });
    },
    finishRun(value) {
      const input = finishInput.parse(value);
      return transaction(db, () => {
        const run = requireRun(input.runId);
        const previous = getMessage(run.outputMessageId)!;
        const parts = resolveParts(
          previous,
          // 宽松空值检查下 zod 推断与契约类型的可空字段形状不一致，断言回契约类型，运行时不变。
          input as SaveOutput,
          input.errorCode === 'model-output-too-large'
            ? 'truncated'
            : input.status === 'completed'
              ? 'complete'
              : input.status === 'cancelled'
                ? 'cancelled'
                : 'failed',
        );
        if (parts.some((part) => part.state === 'streaming'))
          fail('output-part-unfinished', '运行收尾必须提交已结束的分块');
        if (
          input.status === 'completed' &&
          parts.some((part) => part.state !== 'complete' && !part.recoveryExcluded)
        )
          fail('output-part-status-conflict', '未正常完成的分块不能投影为成功运行');
        if (run.status !== 'running') {
          if (
            run.status === input.status &&
            previous.revision === input.revision &&
            sameMessageParts(previous.parts, parts) &&
            run.errorCode === (input.errorCode ?? null)
          )
            return run;
          fail('run-finished', '运行已结束，不能改写终态');
        }
        finishExternalWorkRun(db, input);
        writeMessageParts(db, run.outputMessageId, input.revision, parts, {
          legacyTextReplacement: 'content' in input,
        });
        if (toolsAvailable) settleToolRecords(db, input.runId);
        const now = Date.now();
        attempts.interruptModelAttempts(input.runId, now);
        compactionProgress.settle(
          input.runId,
          input.status === 'completed' ? 'interrupted' : input.status,
          now,
        );
        db.prepare('UPDATE messages SET status = ?, updated_at = ? WHERE message_id = ?').run(
          input.status === 'completed' ? 'complete' : 'interrupted',
          now,
          run.outputMessageId,
        );
        db.prepare(
          'UPDATE runs SET status = ?, finished_at = ?, error_code = ? WHERE run_id = ?',
        ).run(input.status, now, input.errorCode ?? null, input.runId);
        settleConversationCommandRun(db, input.runId, input.status, input.errorCode ?? null, now);
        if (inputsAvailable) settleRunInputs(db, run, input.status, now);
        if (teamGroups.store.isTeamGroupSession(run.sessionId)) {
          teamGroups.finishRun({
            runId: input.runId,
            status: input.status,
            errorCode: input.errorCode ?? null,
            outputMessageId: run.outputMessageId,
            text: getMessage(run.outputMessageId)!.content,
            finishedAt: now,
          });
        } else if (!getExternalWorkBinding(db, run.sessionId))
          registerCompletedMemorySources(db, input.runId);
        if (readConversationCommandMessage(db, run.outputMessageId)?.modelVisible !== false)
          touchSession(run.sessionId, getMessage(run.outputMessageId)!.content, now);
        if (sidebarAvailable)
          db.prepare('UPDATE sessions SET is_unread=1 WHERE session_id=?').run(run.sessionId);
        return requireRun(input.runId);
      });
    },
    listOldestMessages(value) {
      const input = z
        .object({
          sessionId: id,
          afterSequence: z.number().int().nonnegative(),
          beforeSequence: z.number().int().positive(),
          limit: z.number().int().min(1).max(100),
          includeInterrupted: z.boolean().optional(),
        })
        .strict()
        .parse(value);
      return db
        .prepare(
          `SELECT ${MESSAGE} FROM messages WHERE session_id=? AND sequence>? AND sequence<? AND ${modelMessagePredicate(db)} AND ${input.includeInterrupted ? "status IN ('complete','interrupted')" : "status='complete'"} ORDER BY sequence ASC, message_id ASC LIMIT ?`,
        )
        .all(
          input.sessionId,
          input.afterSequence,
          input.beforeSequence,
          input.limit,
        ) as unknown as MessageSummary[];
    },
    listMessages(value) {
      const input = messagePage.parse(value);
      const cursor = input.before;
      const rows = db
        .prepare(
          `SELECT ${MESSAGE} FROM messages WHERE session_id = ? ${input.modelHistory ? `AND ${modelMessagePredicate(db)}` : ''} ${cursor ? 'AND (sequence, message_id) < (?, ?)' : ''} ORDER BY sequence DESC, message_id DESC LIMIT ?`,
        )
        .all(
          input.sessionId,
          ...(cursor ? [cursor.sequence, cursor.messageId] : []),
          input.limit + 1,
        ) as unknown as MessageSummary[];
      const more = rows.length > input.limit;
      const items = rows.slice(0, input.limit).map((row) => {
        const command = readConversationCommandMessage(db, row.messageId);
        return command ? { ...row, command } : row;
      });
      const last = items.at(-1);
      return {
        items: items.reverse(),
        nextCursor: more && last ? { sequence: last.sequence, messageId: last.messageId } : null,
      };
    },
    interruptRuns(reason) {
      return transaction(db, () => {
        const now = Date.now();
        compactionProgress.interrupt(now);
        if (
          db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_compaction_attempts'").get()
        )
          db.prepare(
            "UPDATE context_compaction_attempts SET status='interrupted',finished_at=? WHERE status='requesting'",
          ).run(now);
        if (
          reason === 'process-interrupted' &&
          db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_questions'").get()
        ) {
          db.prepare(
            "UPDATE tool_executions SET status='cancelled',error_code='ask-expired',finished_at=? WHERE name IN ('Ask','PopQuiz') AND status IN ('input-streaming','queued','running')",
          ).run(now);
          db.prepare(
            "UPDATE tool_questions SET status='expired',decided_at=?,answers_json='[]' WHERE status='pending'",
          ).run(now);
        }
        const running = db
          .prepare(`SELECT ${RUN} FROM runs WHERE status = 'running'`)
          .all() as unknown as RunRecord[];
        if (inputsAvailable) pauseAllSessionInputs(db, now);
        for (const run of running) {
          interruptExternalWorkRun(db, run.runId);
          settleConversationCommandRun(db, run.runId, 'interrupted', reason, now);
          attempts.interruptModelAttempts(run.runId, now);
          if (toolsAvailable) settleToolRecords(db, run.runId);
          if (!partsAvailable) continue;
          const message = getMessage(run.outputMessageId)!;
          const parts = message.parts.map((part) =>
            part.state === 'streaming'
              ? { ...part, state: 'interrupted' as const, endedAt: Math.max(part.startedAt, now) }
              : part,
          );
          if (!sameMessageParts(message.parts, parts))
            writeMessageParts(db, run.outputMessageId, message.revision + 1, parts);
        }
        db.prepare(
          "UPDATE messages SET status = 'interrupted', updated_at = ? WHERE message_id IN (SELECT output_message_id FROM runs WHERE status = 'running')",
        ).run(now);
        return Number(
          db
            .prepare(
              "UPDATE runs SET status = 'interrupted', finished_at = ?, error_code = ? WHERE status = 'running'",
            )
            .run(now, reason).changes,
        );
      });
    },
  };
}
