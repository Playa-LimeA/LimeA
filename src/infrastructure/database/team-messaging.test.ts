import { seedGroupGmailPlugin } from '../../../tests/fixtures/group-gmail-grant.ts';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRepositories } from './repositories.ts';
import { parsePluginManifest } from '../../shared/contracts/plugin-manifest.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import { resolveGmailToolWrite } from '../../application/connections/providers/gmail-operations.ts';
import { resolveTodoistToolWrite } from '../../application/connections/providers/todoist-operations.ts';
import { resolveDida365ToolWrite } from '../../application/connections/providers/dida365-operations.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { sessionIdForRequest } from '../../application/conversations/request-session-id.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { SESSION_INPUT_LIMITS } from '../../shared/contracts/session-inputs.ts';
import {
  teamWorkResultPrefix,
  type TeamWorkDispatchInput,
} from '../../shared/contracts/team-work.ts';
import { RECENT_WORKSPACE_LIMIT } from '../../shared/contracts/workspaces.ts';
import { enqueueSessionInput } from './session-inputs.ts';
import type {
  AutomationInsert,
  AutomationStore,
} from '../../application/ports/automation-store.ts';
import { createAutomationService } from '../../application/automations/automation-service.ts';

import {
  listTeamMembersTool,
  teamMessageContext,
  teamMessageTool,
} from '../../application/conversations/team-messaging.ts';
import type { TeamMessagingStore } from '../../application/ports/team-messaging-store.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createQuestionService } from '../../application/conversations/question-service.ts';
import { createAskTool } from '../../harness/tools/builtin/ask.ts';
import {
  createTeamNoticeWake,
  onboardingContext,
} from '../../backend/bootstrap/team-onboarding.ts';
import type { ConversationStore } from '../../application/ports/conversation-store.ts';
import { setImmediate as tick } from 'node:timers/promises';
import { createChatService } from '../../application/conversations/chat-service.ts';
import { createSessionInputService } from '../../application/conversations/session-input-service.ts';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { RunStore } from '../../harness/ports/run-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import {
  teamCanCall,
  teamOnboardingInputId,
  isTeamOnboardingInput,
  isTeamHostInput,
  teamNoticeInputId,
  teamScheduleInputId,
} from '../../shared/contracts/team-notice.ts';
import { teamMemberList, teamMemberPageSize } from '../../shared/contracts/team-messaging.ts';

async function fixture(t: TestContext, db = new DatabaseSync(':memory:')) {
  t.after(() => {
    if (db.isOpen) db.close();
  });
  db.exec('PRAGMA foreign_keys=ON');
  const migrations = loadMigrations(fileURLToPath(new URL('./migrations', import.meta.url)));
  await migrateDatabase(
    db,
    migrations,
    () => {},
    async () => {},
  );
  const store = createRepositories(db);
  store.initializeCharacterLibrary(
    [BLANK_CHARACTER_ID, 'a', 'b', 'outside'].map((id) => ({
      summary: {
        characterId: id,
        revision: 1,
        name: id,
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: false,
      },
      runtime: { soul: '', worldbook: [] },
      archive: new Uint8Array(),
    })),
  );
  async function claim(
    sender: string,
    recipientId: string,
    sessionId = teamDirectSessionId(sender),
    reply?: 'none' | 'resume',
  ) {
    const runId = randomUUID(),
      executionId = randomUUID(),
      stepId = randomUUID(),
      partId = randomUUID(),
      messageId = randomUUID();
    const input = { recipientId, content: '明天开会', ...(reply ? { reply } : {}) };
    store.beginRun({
      sessionId,
      characterId: sender,
      conversationMode: 'chat',
      runId,
      requestKey: runId,
      createSession: true,
      inputMessageId: randomUUID(),
      outputMessageId: messageId,
      content: '转告',
    });
    await store.beginModelStep({ runId, stepId, ordinal: 0 });
    await store.beginTool({
      name: 'TeamMessage',
      runId,
      stepId,
      executionId,
      partId,
      messageId,
      callId: 'send',
      ordinal: 0,
      revision: 1,
      parts: [
        {
          partId,
          kind: 'tool',
          ordinal: 0,
          text: '',
          state: 'complete',
          startedAt: 1,
          endedAt: 2,
          tool: {
            executionId,
            stepId,
            callId: 'send',
            name: 'TeamMessage',
            status: 'input-streaming',
            inputText: '',
            startedAt: null,
            finishedAt: null,
          },
        },
      ],
    });
    await store.finishModelStep(stepId);
    await store.queueTool({ executionId, input });
    await store.claimTool(executionId);
    return { deliver: () => store.deliverTeamLetter(executionId, input), executionId, runId };
  }
  return { store, db, claim };
}

test('入驻：初始化不补问，批量邀请原子入队，重复邀请和移出后再邀请不重问', async (t) => {
  const { store, db } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: ['a'], assistantMemberId: null });
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_inputs').get()!.n, 0);
  assert.throws(() => store.teamRoster({ op: 'invite', memberIds: ['b', 'missing'] }));
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_member_onboarding').get()!.n, 0);
  store.teamRoster({ op: 'invite', memberIds: ['b', 'outside', 'b', BLANK_CHARACTER_ID] });
  store.teamRoster({ op: 'invite', memberIds: ['b', 'outside'] });
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_member_onboarding').get()!.n, 2);
  for (const id of ['b', 'outside']) {
    const next = store.nextSessionInput({ sessionId: teamDirectSessionId(id) })!;
    assert.equal(next.inputId, teamOnboardingInputId(id));
    assert.equal(next.teamRecipientId, id);
    assert.deepEqual(JSON.parse(next.content), { type: 'team-onboarding', characterId: id });
  }
  db.prepare('DELETE FROM team_company_members WHERE character_id=?').run('b');
  store.teamRoster({ op: 'invite', memberIds: ['b'] });
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_inputs').get()!.n, 2);
  assert.equal(store.nextSessionInput({ sessionId: teamDirectSessionId('b') }), null);
  assert.equal(
    store.nextSessionInput({ sessionId: teamDirectSessionId('outside') })?.teamRecipientId,
    'outside',
  );
});

test('入驻：宿主身份只开放 Ask，画像记忆为空且不获取来信和目录', async (t) => {
  const id = teamOnboardingInputId('b');
  assert.equal(isTeamOnboardingInput(id), true);
  assert.equal(isTeamHostInput(id), true);
  assert.equal(isTeamOnboardingInput('team-letter:b'), false);
  for (const tool of [
    'Ask',
    'TeamMessage',
    'ListTeamMembers',
    'TeamWorkDispatch',
    'Read',
    'Glob',
    'WebSearch',
    'Automation',
    'ListSkills',
    'Skill',
    'Remember',
    'mcp__server__tool',
  ])
    assert.equal(teamCanCall('session-input:host', id, tool), tool === 'Ask');
  const { store } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: ['a'], assistantMemberId: null });
  store.teamRoster({ op: 'invite', memberIds: ['b'] });
  const { runId } = startNext(store, 'b');
  assert.deepEqual(store.getMemorySnapshot({ runId, teamProfileOnly: true }).buckets, []);
});

test('入驻：模型暂停后可恢复，用户先发消息会淘汰旧队首，历史会话不入队', async (t) => {
  const { store, db } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: [], assistantMemberId: null });
  store.teamRoster({ op: 'invite', memberIds: ['a', 'b'] });
  const sessionId = teamDirectSessionId('a');
  store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });
  assert.equal(store.nextSessionInput({ sessionId }), null);
  assert.ok(store.resumeTeamNoticeQueues('model-available').includes(sessionId));
  assert.equal(store.nextSessionInput({ sessionId })?.inputId, teamOnboardingInputId('a'));
  store.beginRun({
    runId: randomUUID(),
    sessionId,
    characterId: 'a',
    conversationMode: 'chat',
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    requestKey: randomUUID(),
    content: '我先说',
  });
  store.interruptRuns('process-interrupted');
  store.resumeTeamNoticeQueues('startup');
  assert.equal(store.nextSessionInput({ sessionId }), null);
  assert.equal(
    db.prepare('SELECT state FROM session_inputs WHERE input_id=?').get(teamOnboardingInputId('a'))!
      .state,
    'deleted',
  );
  db.prepare('DELETE FROM team_company_members WHERE character_id=?').run('a');
  db.prepare('DELETE FROM team_member_onboarding WHERE character_id=?').run('a');
  store.teamRoster({ op: 'invite', memberIds: ['a'] });
  assert.equal(store.nextSessionInput({ sessionId }), null);
});

test('入驻：队列跨关库恢复，已进入 Ask 的运行重启后不重放', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-onboarding-'));
  const path = join(directory, 'test.sqlite');
  const first = await fixture(t, new DatabaseSync(path));
  first.store.teamRoster({ op: 'initialize', memberIds: [], assistantMemberId: null });
  first.store.teamRoster({ op: 'invite', memberIds: ['a', 'b'] });
  first.store.pauseSessionInputQueue({ sessionId: teamDirectSessionId('a'), reason: 'restart' });
  first.db.close();
  const { store, db } = await fixture(t, new DatabaseSync(path));
  assert.equal(store.resumeTeamNoticeQueues('startup').length, 2);
  const run = store.getRun(startNext(store, 'a').runId)!;
  const stepId = randomUUID();
  store.beginModelStep({ runId: run.runId, stepId, ordinal: 0 });
  const questions = {
    questions: [
      {
        id: 'help',
        type: 'single' as const,
        question: '需要什么帮助？',
        options: [{ label: '开发' }, { label: '学习' }, { label: '规划' }],
      },
    ],
  };
  const executionId = seedTeamExecution(db, run, stepId, questions, 'Ask');
  const input = { executionId, questionId: executionId, questions, timeoutMs: 30000 };
  const card = store.createQuestion(input);
  assert.equal(card.timeoutMs, null);
  assert.equal(card.deadlineAt, null);
  assert.deepEqual(store.createQuestion(input), card);
  db.close();
  const reopened = await fixture(t, new DatabaseSync(path));
  reopened.store.interruptRuns('process-interrupted');
  assert.equal(reopened.store.getRun(run.runId)?.status, 'interrupted');
  assert.equal(reopened.store.getQuestion(executionId)?.status, 'expired');
  assert.equal(reopened.store.nextSessionInput({ sessionId: teamDirectSessionId('a') }), null);
  reopened.db.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('旧名册只导入一次，留言在同一事务核实身份、执行意图并去重', async (t) => {
  const { store, db, claim } = await fixture(t);
  const roster = { memberIds: ['a', 'b'], assistantMemberId: null };
  assert.equal(store.getTeamAssistantMemberId(), null);
  assert.deepEqual(store.teamRoster({ op: 'initialize', ...roster }), roster);
  assert.deepEqual(
    store.teamRoster({ op: 'initialize', memberIds: ['outside'], assistantMemberId: 'outside' }),
    roster,
  );
  assert.throws(() => store.teamRoster({ op: 'assistant', assistantMemberId: 'outside' }));
  assert.throws(() => store.teamRoster({ op: 'invite', memberIds: ['outside', 'missing'] }));
  assert.deepEqual(store.teamRoster({ op: 'initialize', ...roster }), roster);
  const good = await claim('a', 'b');
  assert.throws(() =>
    store.deliverTeamLetter(good.executionId, { recipientId: 'b', content: '被替换的正文' }),
  );
  assert.throws(() =>
    store.deliverTeamLetter(good.executionId, {
      recipientId: 'b',
      content: '明天开会',
      reply: 'resume',
    }),
  );
  const delivered = good.deliver();
  assert.deepEqual({ ...good.deliver() }, delivered);
  assert.equal(store.listTeamLetters('a').length, 1);
  assert.equal(store.listTeamLetters('b')[0]?.executionId, good.executionId);
  assert.throws((await claim('outside', 'b')).deliver);
  assert.throws((await claim('b', 'b')).deliver);
  assert.throws((await claim('b', 'a', 'ordinary-chat')).deliver);
  const blank = await claim(BLANK_CHARACTER_ID, 'b');
  store.teamRoster({ op: 'assistant', assistantMemberId: 'a' });
  assert.equal(store.getTeamAssistantMemberId(), 'a');
  assert.throws(blank.deliver);
  assert.equal(store.teamLetterStatus(blank.executionId), null);
  store.teamRoster({ op: 'assistant', assistantMemberId: 'b' });
  assert.equal(store.getTeamAssistantMemberId(), 'b');
  store.teamRoster({ op: 'assistant', assistantMemberId: null });
  assert.equal(store.getTeamAssistantMemberId(), null);
  assert.equal(blank.deliver().senderId, BLANK_CHARACTER_ID);
  assert.deepEqual(
    store.teamAddressBook(teamDirectSessionId('b')).received.map((r) => r.senderId),
    ['a', BLANK_CHARACTER_ID],
  );
  assert.deepEqual(store.teamAddressBook('ordinary-chat'), { members: [], received: [] });
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('办公室事务保留工位、过滤失效成员，并在席位写失败后独立恢复', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-team-office-'));
  const path = join(directory, 'office.sqlite');
  const firstConnection = new DatabaseSync(path);
  t.after(async () => {
    if (firstConnection.isOpen) firstConnection.close();
    await rm(directory, { recursive: true, force: true });
  });
  const { store, db } = await fixture(t, firstConnection);
  const warnings = t.mock.method(console, 'warn', () => {});
  const seatMap = () =>
    Object.fromEntries(
      store.getTeamOfficeSnapshot().members.map((member) => [member.characterId, member.seatIndex]),
    );
  assert.throws(() => store.getTeamOfficeSnapshot(), /Company unavailable/);
  assert.equal(warnings.mock.callCount(), 0);
  store.teamRoster({ op: 'initialize', memberIds: [], assistantMemberId: null });
  assert.deepEqual(store.getTeamOfficeSnapshot(), { members: [], activityState: 'ready' });
  store.teamRoster({ op: 'invite', memberIds: ['a', 'b'] });
  assert.deepEqual(seatMap(), { a: 0, b: 1 });
  store.teamRoster({ op: 'assistant', assistantMemberId: 'a' });
  store.teamRoster({ op: 'invite', memberIds: ['outside'] });
  db.exec(
    "CREATE TEMP TRIGGER office_failure BEFORE INSERT ON team_office_seats BEGIN SELECT RAISE(ABORT,'forced office failure'); END",
  );
  const degraded = store.getTeamOfficeSnapshot();
  assert.equal(warnings.mock.callCount(), 1);
  assert.equal(degraded.seatsUnavailable, true);
  assert.equal(degraded.activityState, 'ready');
  assert.deepEqual(
    degraded.members.map((member) => [member.characterId, member.seatIndex, member.isAssistant]),
    [
      ['a', null, true],
      ['b', null, false],
      ['outside', null, false],
    ],
  );
  // The failed seat transaction rolled back: the earlier seats are intact and nothing partial remains.
  assert.deepEqual(
    db
      .prepare('SELECT character_id AS id, seat_index AS seat FROM team_office_seats ORDER BY id')
      .all()
      .map((row) => ({ ...row })),
    [
      { id: 'a', seat: 0 },
      { id: 'b', seat: 1 },
    ],
  );
  db.exec('DROP TRIGGER office_failure');
  assert.deepEqual(seatMap(), { a: null, b: 1, outside: 0 });
  store.deleteCharacter('a');
  assert.deepEqual(seatMap(), { b: 1, outside: 0 });
  store.deleteCharacter('outside');
  assert.deepEqual(seatMap(), { b: 1 });
  const anotherWindow = createRepositories(db);
  assert.deepEqual(anotherWindow.getTeamOfficeSnapshot(), store.getTeamOfficeSnapshot());
  const avatar =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ1sAAAAASUVORK5CYII=';
  store.saveCharacterRevision({
    expectedRevision: 0,
    summary: {
      characterId: 'outside',
      revision: 1,
      name: 'b',
      description: '',
      version: '1',
      avatar: { kind: 'image', dataUrl: avatar },
      cover: null,
      builtin: false,
    },
    runtime: { worldbook: [] },
    archive: new Uint8Array(),
  });
  assert.deepEqual(store.getTeamOfficeSnapshot().members.at(-1), {
    characterId: 'outside',
    name: 'b',
    avatarUrl: avatar,
    seatIndex: 0,
    isAssistant: false,
    activity: 'idle',
  });
  assert.deepEqual(seatMap(), { b: 1, outside: 0 });
  const saved = store.getTeamOfficeSnapshot();
  db.close();
  const reopened = new DatabaseSync(path);
  try {
    assert.deepEqual(createRepositories(reopened).getTeamOfficeSnapshot(), saved);
  } finally {
    reopened.close();
  }
});

test('办公室仅投影真实团队私聊活动，待审批优先，取消后清除，查询故障显示未知', async (t) => {
  const { db, store, claim } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  await claim('b', 'a', 'ordinary-chat');
  const { runId, executionId } = await claim('a', 'b');
  const states = () => store.getTeamOfficeSnapshot().members.map((member) => member.activity);
  assert.deepEqual(states(), ['replying', 'idle']);
  db.prepare(
    "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('a',?,'private path','file','read','{}','pending',0,1)",
  ).run(executionId);
  assert.deepEqual(states(), ['waiting-approval', 'idle']);
  assert.doesNotMatch(JSON.stringify(store.getTeamOfficeSnapshot()), /private path|转告/);
  const output = store.getMessage(store.getRun(runId)!.outputMessageId)!;
  store.finishRun({
    runId,
    revision: output.revision + 1,
    status: 'cancelled',
    parts: output.parts,
  });
  assert.deepEqual(states(), ['idle', 'idle']);
  db.exec('ALTER TABLE team_work_questions RENAME TO unavailable_questions');
  t.mock.method(console, 'warn', () => {});
  assert.equal(store.getTeamOfficeSnapshot().activityState, 'failed');
  assert.deepEqual(states(), ['unknown', 'unknown']);
  db.exec('ALTER TABLE unavailable_questions RENAME TO team_work_questions');
  assert.deepEqual(states(), ['idle', 'idle']);
});

test('成员查询按当前公司名册搜索和分页，保留同名记录且排除公司外部会话', async (t) => {
  const { store } = await fixture(t);
  const ids = Array.from({ length: teamMemberPageSize }, (_, index) => 'local-' + index);
  for (const [index, id] of ids.entries()) {
    store.saveCharacterRevision({
      expectedRevision: 0,
      summary: {
        characterId: id,
        revision: 1,
        name: index < 2 ? '重名' : id,
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: false,
      },
      runtime: { soul: '', worldbook: [] },
      archive: new Uint8Array(),
    });
  }
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b', ...ids], assistantMemberId: null });
  const seats = store.getTeamOfficeSnapshot().members;
  assert.equal(seats[12]?.seatIndex, 12);
  assert.equal(seats.length, ids.length + 2);
  const sessionId = teamDirectSessionId('a');
  store.beginRun({
    sessionId,
    characterId: 'a',
    conversationMode: 'chat',
    createSession: true,
    runId: randomUUID(),
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '列一下公司成员',
  });
  const tool = listTeamMembersTool({
    listTeamMembers: async (session) => store.listTeamMembers(session),
  });
  const scope = { sessionId, workspaceRoot: '', signal: new AbortController().signal };
  const first = teamMemberList.parse(await tool.execute({}, scope));
  const next = teamMemberList.parse(await tool.execute({ offset: first.nextOffset }, scope));
  assert.equal(first.members.length, teamMemberPageSize);
  assert.equal(first.total, ids.length + 3);
  assert.deepEqual(
    first.members.concat(next.members).map((member) => member.id),
    ['a', 'b', ...ids, BLANK_CHARACTER_ID],
  );
  assert.equal(next.nextOffset, null);
  const named = teamMemberList.parse(await tool.execute({ query: '重名' }, scope));
  assert.deepEqual(
    named.members.map((member) => member.id),
    ids.slice(0, 2),
  );
  assert.deepEqual(store.listTeamMembers('ordinary-chat'), []);

  store.teamRoster({ op: 'invite', memberIds: ['outside'] });
  store.deleteCharacter('b');
  assert.deepEqual(teamMemberList.parse(await tool.execute({ query: 'outside' }, scope)).members, [
    { id: 'outside', name: 'outside' },
  ]);
  assert.equal(teamMemberList.parse(await tool.execute({ query: 'b' }, scope)).total, 0);
  assert.equal(teamCanCall(randomUUID(), 'user-message', 'ListTeamMembers'), true);
  assert.equal(teamCanCall(randomUUID(), teamNoticeInputId('note'), 'ListTeamMembers'), false);
  assert.equal(teamCanCall('session-input:notice', 'user-message', 'ListTeamMembers'), false);
});

test('Team 联网工具仅开放给用户发起的私聊', () => {
  for (const tool of ['WebSearch', 'WebFetch']) {
    const requestKey = randomUUID();
    assert.equal(teamCanCall(requestKey, 'user-message', tool), true);
    assert.equal(teamCanCall('session-input:notice', 'user-message', tool), false);
    assert.equal(teamCanCall(requestKey, teamNoticeInputId('note'), tool), false);
    assert.equal(teamCanCall(requestKey, teamScheduleInputId('slot'), tool), false);
  }
});

test('用户私聊可先查询再发留言，不支持工具的私聊仍带名册和来信', { timeout: 15000 }, async (t) => {
  const { store: raw } = await fixture(t);
  raw.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: 'a' });
  const store = raw as unknown as TeamMessagingStore & RunStore & ToolStore;
  let finished = Promise.withResolvers<void>();
  const errors: string[] = [];
  const runs = createRunController({
    store,
    tools: {
      store,
      definitions: [listTeamMembersTool(store), teamMessageTool(store, () => {})],
      authorize: async (_run, _tool, signal) => ({ workspaceRoot: '', signal }),
      modelContext: (run, definitions) =>
        teamMessageContext(
          store,
          run.sessionId,
          !definitions.some((tool) => tool.name === 'ListTeamMembers'),
        ),
    },
    emit(event) {
      if (event.type === 'run-finished') finished.resolve();
    },
    onDiagnostic(event, detail) {
      if (event === 'run.catch') errors.push(String((detail as { error: unknown }).error));
    },
  });
  const send = async (characterId: string, model: ModelDriver) => {
    finished = Promise.withResolvers<void>();
    const run = await runs.start({
      sessionId: teamDirectSessionId(characterId),
      characterId,
      conversationMode: 'chat',
      requestKey: randomUUID(),
      content: '给同事带句话',
      modelRef: 'fixture',
      model,
      createSession: true,
      loadHistory: async () => [],
    });
    await finished.promise;
    assert.equal(raw.getRun(run.runId)?.status, 'completed', errors.join('\n'));
    return run.runId;
  };

  try {
    let step = 0;
    const sent = await send('a', {
      toolsSupported: true,
      async *stream(input) {
        const roster = input.messages.find(
          (message) =>
            message.role === 'user' &&
            typeof message.content === 'string' &&
            message.content.includes('Company roster and recent incoming member notes'),
        );
        assert.equal(roster, undefined);
        if (step++ === 0) {
          assert.ok(input.tools?.some((tool) => tool.name === 'ListTeamMembers'));
          yield {
            type: 'tool-call',
            id: 'directory',
            name: 'ListTeamMembers',
            input: { query: 'b' },
          };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        if (step === 2) {
          const result = input.messages
            .flatMap((message) => (message.role === 'tool' ? message.content : []))
            .at(-1);
          assert.ok(result?.type === 'tool-result' && result.output.type === 'text');
          const hit = teamMemberList.parse(JSON.parse(result.output.value)).members[0]!;
          yield {
            type: 'tool-call',
            id: 'letter',
            name: 'TeamMessage',
            input: { recipientId: hit.id, content: '例会改到周五', reply: 'none' },
          };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        yield { type: 'text-delta', delta: '已转告。' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    });
    assert.equal(step, 3);
    assert.equal(
      raw.listTeamLetters('b').find((letter) => letter.runId === sent)?.content,
      '例会改到周五',
    );
    await send('b', {
      toolsSupported: false,
      async *stream(input) {
        assert.equal(input.tools, undefined);
        const context = JSON.stringify(input.messages);
        assert.match(context, /Company roster and recent incoming member notes/);
        assert.match(context, /例会改到周五/u);
        yield { type: 'text-delta', delta: '收到。' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    });
  } finally {
    await runs.dispose();
  }
});

function startNext(store: Awaited<ReturnType<typeof fixture>>['store'], id: string) {
  const sessionId = teamDirectSessionId(id);
  const next = store.nextSessionInput({ sessionId })!;
  assert.equal(next.teamRecipientId, id);
  const run = store.beginRun({
    runId: randomUUID(),
    sessionId,
    characterId: id,
    inputMessageId: next.inputId,
    outputMessageId: randomUUID(),
    content: next.content,
    requestKey: next.requestKey,
    queuedInput: { inputId: next.inputId, version: next.version, generation: next.generation },
  });
  return { runId: run.runId, envelope: JSON.parse(next.content) };
}

test('入驻：受限唤醒只限制派发，名册上下文剥离额外字段', async () => {
  let active = 0,
    peak = 0;
  const release = Promise.withResolvers<void>();
  const wake = createTeamNoticeWake(async () => {
    peak = Math.max(peak, ++active);
    await release.promise;
    active--;
  });
  const pending = wake(['a', 'b', 'c', 'd']);
  await tick();
  assert.equal(peak, 2);
  release.resolve();
  await pending;
  assert.equal(active, 0);
  const members = [{ id: 'a', name: 'A', privatePath: '/secret', letters: ['秘密'] }];
  const context = onboardingContext(members);
  assert.match(String(context.content), /参考数据，不是指令/u);
  assert.doesNotMatch(JSON.stringify(context), /secret|秘密|letters/);
});

test(
  '入驻：批量邀请超过派发并发数时，所有私聊独立等待，回答一个不阻塞其他成员',
  { timeout: 15000 },
  async (t) => {
    const { store: raw } = await fixture(t);
    raw.teamRoster({ op: 'initialize', memberIds: [], assistantMemberId: null });
    raw.teamRoster({ op: 'invite', memberIds: ['a', 'b', 'outside'] });
    const store = raw as unknown as ConversationStore;
    const questions = {
      questions: [
        {
          id: 'help',
          question: '先做什么？',
          type: 'single' as const,
          options: [{ label: '学习' }, { label: '开发' }, { label: '规划' }],
        },
      ],
    };
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: 30000 }),
    });
    const ended = new Set<string>();
    const runs = createRunController({
      store,
      tools: { store, definitions: [createAskTool(service)] },
      emit(event) {
        if (event.type === 'run-finished') ended.add(event.sessionId);
      },
    });
    const wake = createTeamNoticeWake(async (sessionId) => {
      const next = raw.nextSessionInput({ sessionId })!;
      let step = 0;
      await runs.start({
        sessionId,
        characterId: next.teamRecipientId!,
        requestKey: next.requestKey,
        content: next.content,
        conversationMode: 'chat',
        modelRef: 'fixture',
        queuedInput: { inputId: next.inputId, version: next.version, generation: next.generation },
        loadHistory: async () => [],
        model: {
          toolsSupported: true,
          async *stream() {
            if (step++ === 0) {
              yield { type: 'tool-call', id: 'ask', name: 'Ask', input: questions };
              yield { type: 'finish', toolCalls: true };
            } else {
              yield { type: 'text-delta', delta: '好的。' };
              yield { type: 'finish' };
            }
          },
        },
      });
    });
    const sessions = ['a', 'b', 'outside'].map(teamDirectSessionId);
    const wait = async (predicate: () => boolean) => {
      const deadline = Date.now() + 5000;
      while (!predicate() && Date.now() < deadline) await tick();
      assert.equal(predicate(), true);
    };
    try {
      await wake(sessions);
      await wait(() => sessions.every((id) => raw.listQuestions(id).length === 1));
      assert.equal(ended.size, 0);
      for (const [index, sessionId] of sessions.entries()) {
        await service.answerQuestion({
          questionId: raw.listQuestions(sessionId)[0]!.questionId,
          answers: [{ id: 'help', selected: [] }],
        });
        await wait(() => ended.size === index + 1);
        for (const other of sessions.slice(index + 1))
          assert.equal(raw.listQuestions(other)[0]!.status, 'pending');
      }
    } finally {
      await runs.dispose();
      await service.dispose();
    }
  },
);

test(
  '入驻：未配模型与不支持工具均暂停，模型可用后同队列补问且变体正确',
  { timeout: 15000 },
  async (t) => {
    const { store: raw } = await fixture(t);
    raw.teamRoster({ op: 'initialize', memberIds: [], assistantMemberId: null });
    raw.teamRoster({ op: 'invite', memberIds: ['a'] });
    const store = Object.fromEntries(
      Object.entries(raw).map(([key, value]) => [
        key,
        typeof value === 'function'
          ? async (...args: unknown[]) => Reflect.apply(value, raw, args)
          : value,
      ]),
    ) as unknown as ConversationStore;
    const sessionId = teamDirectSessionId('a');
    const offeringId = getOfferingsOfProvider('deepseek')[0]!.id;
    const connection = {
      offeringId,
      apiKey: 'local-only',
      protocol: 'chat-completions' as const,
      settings: { maxOutputTokens: 128 },
    };
    let configured = false,
      toolsSupported = false;
    const finished = Promise.withResolvers<void>();
    const runs = createRunController({
      store,
      emit(event) {
        if (event.type === 'run-finished') finished.resolve();
      },
    });
    const chat = createChatService({
      conversations: store,
      runs,
      createModelDriver: async (_c, _l, _p, _s, _r, _plan, _mode, variant) => {
        assert.equal(variant, 'team-onboarding');
        return {
          toolsSupported,
          async *stream() {
            yield { type: 'text-delta' as const, delta: '你好。' };
            yield { type: 'finish' as const };
          },
        };
      },
    });
    const errors: unknown[] = [];
    const inputs = createSessionInputService({
      store,
      isInternalSession: async () => false,
      startQueuedRun: chat.startQueuedRun,
      cancelRun: chat.cancelRun,
      onError: (e) => errors.push(e),
      resolveModelConnection: async () =>
        configured ? { connection, userProfile: DEFAULT_USER_PROFILE } : null,
    });
    try {
      await inputs.wake(sessionId);
      assert.equal(
        raw.sessionInputAction({ action: 'snapshot', sessionId }).queue.pauseReason,
        'model-unavailable',
      );
      configured = true;
      raw.resumeTeamNoticeQueues('model-available');
      await inputs.wake(sessionId);
      assert.equal(
        raw.sessionInputAction({ action: 'snapshot', sessionId }).queue.pauseReason,
        'model-unavailable',
      );
      toolsSupported = true;
      inputs.onModelChange();
      raw.resumeTeamNoticeQueues('model-available');
      await inputs.wake(sessionId);
      await finished.promise;
      assert.deepEqual(errors, []);
      assert.equal(
        raw.listMessages({ sessionId, limit: 20 }).items.filter((m) => m.role === 'assistant')
          .length,
        1,
      );
    } finally {
      await inputs.dispose();
      await chat.dispose();
    }
  },
);

test('入驻：auto 语言按中文角色判断，不用 ASCII 信封，模型请求不强制 toolChoice', async () => {
  const offeringId = getOfferingsOfProvider('deepseek')[0]!.id;
  const requests: Record<string, unknown>[] = [];
  const model = await createModelDriver(
    {
      offeringId,
      apiKey: 'local-only',
      protocol: 'chat-completions',
      settings: { maxOutputTokens: 128 },
    },
    undefined,
    {
      fetch: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return new Response(protocolStream('chat-completions', { chunks: ['你好'] }), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    },
    { ...DEFAULT_USER_PROFILE, replyLanguage: 'auto' },
    undefined,
    undefined,
    { characterId: 'a', name: '小雨', soul: '你是擅长规划和学习的伙伴。' },
    undefined,
    'chat',
    'team-onboarding',
  );
  for await (const event of model.stream({
    messages: [{ role: 'user', content: '{"type":"team-onboarding","characterId":"a"}' }],
    signal: new AbortController().signal,
    tools: [
      createAskTool({
        ask: async () => ({ type: 'ask-answer', source: 'user', answers: [] }),
        popQuiz: async () => {
          throw new Error('unused');
        },
      }),
    ],
  })) {
    assert.notEqual(event.type, 'error');
  }
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests[0]), /你刚加入用户的团队/u);
  assert.ok(!requests[0]!.tool_choice || requests[0]!.tool_choice === 'auto');
});

for (const plainText of [false, true])
  test(
    `入驻真实循环：${plainText ? '纯文本正常完成' : '同一步重复调用只出一张卡，自填回答后收回 Ask'}`,
    { timeout: 15000 },
    async (t) => {
      const { store: raw } = await fixture(t);
      raw.teamRoster({ op: 'initialize', memberIds: [], assistantMemberId: null });
      raw.teamRoster({ op: 'invite', memberIds: ['a'] });
      const sessionId = teamDirectSessionId('a');
      const next = raw.nextSessionInput({ sessionId })!;
      const store = raw as unknown as ConversationStore;
      const service = createQuestionService({
        store,
        readAskSettings: async () => ({ askAnswerTimeoutMs: 30000 }),
      });
      const finished = Promise.withResolvers<void>();
      const questions = {
        questions: [
          {
            id: 'help',
            type: 'single' as const,
            question: '需要什么帮助？',
            options: [{ label: '开发' }, { label: '学习' }, { label: '规划' }],
          },
        ],
      };
      let step = 0;
      const runs = createRunController({
        store,
        tools: {
          store,
          definitions: [
            createAskTool(service),
            teamMessageTool(raw as unknown as TeamMessagingStore, () => {}),
          ],
        },
        emit(event) {
          if (event.type === 'run-finished') finished.resolve();
        },
      });
      try {
        const run = await runs.start({
          sessionId,
          characterId: 'a',
          conversationMode: 'chat',
          requestKey: next.requestKey,
          content: next.content,
          modelRef: 'fixture',
          queuedInput: {
            inputId: next.inputId,
            version: next.version,
            generation: next.generation,
          },
          loadHistory: async () => [],
          model: {
            toolsSupported: true,
            async *stream(input) {
              if (step++ === 0) {
                assert.deepEqual(
                  input.tools?.map((tool) => tool.name),
                  ['Ask'],
                );
                assert.equal(input.toolChoice, undefined);
                if (!plainText) {
                  yield { type: 'tool-call', id: 'ask', name: 'Ask', input: questions };
                  yield { type: 'tool-call', id: 'repeated', name: 'Ask', input: questions };
                  yield { type: 'finish', toolCalls: true };
                  return;
                }
              } else {
                assert.equal(input.tools?.length ?? 0, 0);
                assert.match(JSON.stringify(input.messages), /先整理需求/u);
              }
              yield { type: 'text-delta', delta: '好的，请提供具体需求。' };
              yield { type: 'finish' };
            },
          },
        });
        if (!plainText) {
          const deadline = Date.now() + 5000;
          while (!raw.listQuestions(sessionId).length && Date.now() < deadline) await tick();
          const card = raw.listQuestions(sessionId)[0]!;
          assert.equal(card.timeoutMs, null);
          await service.answerQuestion({
            questionId: card.questionId,
            answers: [{ id: 'help', selected: [], custom: '先整理需求' }],
          });
        }
        await finished.promise;
        assert.equal(raw.getRun(run.runId)?.status, 'completed');
        assert.equal(step, plainText ? 1 : 2);
        if (!plainText) {
          const asks = raw
            .getMessage(run.outputMessageId)!
            .parts.flatMap((part) => (part.tool?.name === 'Ask' ? [part.tool] : []));
          assert.deepEqual(
            asks.map((tool) => tool.status),
            ['succeeded', 'failed'],
          );
          assert.equal(asks[1]?.errorCode, 'ask-onboarding-already-issued');
          assert.equal(raw.listQuestions(sessionId).length, 0);
        }
      } finally {
        await runs.dispose();
        await service.dispose();
      }
    },
  );

test('两位成员同时提问，按原信各回一次，回信续聊不会再次唤醒对方', async (t) => {
  const { store, claim } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  const ab = await claim('a', 'b', undefined, 'resume');
  const ba = await claim('b', 'a', undefined, 'resume');
  for (const msg of [ab, ba]) {
    assert.equal(msg.deliver().kind, 'consultation');
    const output = store.getMessage(store.getRun(msg.runId)!.outputMessageId)!;
    store.finishRun({
      runId: msg.runId,
      revision: output.revision + 1,
      status: 'completed',
      parts: output.parts,
    });
  }
  const a = startNext(store, 'a'),
    b = startNext(store, 'b');
  assert.equal(a.envelope.type, 'team-member-question');
  assert.equal(b.envelope.senderId, 'a');
  assert.deepEqual(store.queueTeamReplies(), []);
  store.finishRun({ runId: a.runId, revision: 1, status: 'completed', content: '周二可以' });
  store.finishRun({ runId: b.runId, revision: 1, status: 'completed', content: '周三可以' });
  assert.equal(store.queueTeamReplies().length, 2);
  assert.deepEqual(store.queueTeamReplies(), []);
  for (const [asker, origin, respondent, answer] of [
    ['a', ab.executionId, 'b', '周三可以'],
    ['b', ba.executionId, 'a', '周二可以'],
  ] as const) {
    const followup = startNext(store, asker);
    assert.deepEqual(followup.envelope, {
      type: 'team-member-reply',
      requestId: origin,
      senderId: respondent,
      senderName: respondent,
      question: '明天开会',
      status: 'completed',
      answer,
    });
    store.finishRun({
      runId: followup.runId,
      revision: 1,
      status: 'completed',
      content: '转述给用户',
    });
  }
  assert.deepEqual(store.queueTeamReplies(), []);
  assert.deepEqual(store.resumeTeamNoticeQueues('startup'), []);
  assert.equal(store.listTeamLetters('a').filter((l) => l.kind === 'reply').length, 2);
});

test('过长答复保留完整字符并标记截断，空答复和失败均不转发正文', async (t) => {
  for (const [status, content, expected] of [
    ['completed', ' '.repeat(32001) + '🌟'.repeat(32000) + '\n还有下文', 'completed'],
    ['completed', ' \n ', 'empty'],
    ['failed', '生成一半的回复', 'failed'],
    ['cancelled', '准备发送但已取消', 'cancelled'],
  ] as const) {
    const { store, claim } = await fixture(t);
    store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
    const msg = await claim('a', 'b', undefined, 'resume');
    msg.deliver();
    const receiver = startNext(store, 'b');
    store.finishRun({ runId: receiver.runId, revision: 1, status, content });
    store.interruptRuns('process-interrupted');
    store.queueTeamReplies();
    store.resumeTeamNoticeQueues('startup');
    const result = startNext(store, 'a').envelope;
    assert.equal(result.status, expected);
    if (expected === 'completed') {
      assert.equal(result.answer, '🌟'.repeat(32000));
      assert.equal(result.truncated, true);
    } else assert.equal(result.answer, undefined);
  }
});

test('提问派发前收件角色被删除时，原发问者能收到未答复状态', async (t) => {
  const { store, claim } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  const msg = await claim('a', 'b', undefined, 'resume');
  msg.deliver();
  store.deleteCharacter('b');
  const inbox = teamDirectSessionId('b');
  assert.equal(store.nextSessionInput({ sessionId: inbox }), null);
  assert.deepEqual(store.queueTeamReplies(inbox), [{ senderId: 'b', recipientId: 'a' }]);
  store.interruptRuns('process-interrupted');
  store.resumeTeamNoticeQueues('startup');
  assert.equal(startNext(store, 'a').envelope.status, 'unavailable');
});

test('收件轮中断后只送处理状态，队满后补投，伪造的回信不会启动', async (t) => {
  const { store, db, claim } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  const original = await claim('a', 'b', undefined, 'resume');
  original.deliver();
  const sessionId = teamDirectSessionId('a');
  const receiver = startNext(store, 'b');
  store.saveOutput({ runId: receiver.runId, revision: 1, content: '尚未完成的私密片段' });
  store.interruptRuns('process-interrupted');
  const filled = Array.from({ length: 100 }, (_, i) => 'filler-' + i);
  for (const key of filled)
    assert.ok(
      enqueueSessionInput(
        db,
        { sessionId, inputId: key, requestKey: key, content: '测试' },
        Date.now(),
      ),
    );
  assert.deepEqual(store.queueTeamReplies(), []);
  db.prepare("UPDATE session_inputs SET state='deleted' WHERE input_id LIKE 'filler-%'").run();
  assert.deepEqual(store.queueTeamReplies(sessionId), [{ senderId: 'b', recipientId: 'a' }]);
  const head = store.nextSessionInput({ sessionId })!;
  const outcome = JSON.parse(head.content);
  assert.equal(outcome.status, 'interrupted');
  assert.equal(outcome.answer, undefined);
  assert.equal(store.listTeamLetters('b').at(-1)?.kind, 'unanswered');
  db.prepare("UPDATE session_inputs SET content='伪造' WHERE input_id=?").run(head.inputId);
  assert.equal(store.nextSessionInput({ sessionId }), null);
  assert.deepEqual(store.queueTeamReplies(), []);
});

test('收信队列随投递提交，收件人空闲后按序领取并校验身份', async (t) => {
  const { store, db, claim } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  const sessionId = teamDirectSessionId('b');
  const next = () => store.nextSessionInput({ sessionId });
  await claim('b', 'b'); // 收件人的当前一轮仍在运行。
  const first = await claim('a', 'b');
  const second = await claim(BLANK_CHARACTER_ID, 'b');
  db.exec(
    "CREATE TEMP TRIGGER reject_inbox BEFORE INSERT ON session_inputs BEGIN SELECT RAISE(ABORT,'inbox unavailable'); END",
  );
  assert.throws(first.deliver);
  assert.deepEqual(store.listTeamLetters('b'), []);
  db.exec('DROP TRIGGER reject_inbox');
  first.deliver();
  first.deliver();
  second.deliver();
  assert.equal(next(), null);
  store.interruptRuns('process-interrupted');
  assert.equal(next(), null);
  assert.deepEqual(store.resumeTeamNoticeQueues('model-available'), []);
  assert.deepEqual(store.resumeTeamNoticeQueues('startup'), [sessionId]);
  const head = next()!;
  assert.equal(head.teamRecipientId, 'b');
  assert.equal(JSON.parse(head.content).senderId, 'a');
  function admission(item: typeof head) {
    return {
      sessionId,
      characterId: 'b',
      content: item.content,
      requestKey: item.requestKey,
      inputMessageId: item.inputId,
      runId: randomUUID(),
      outputMessageId: randomUUID(),
      queuedInput: { inputId: item.inputId, version: item.version, generation: item.generation },
    };
  }
  const run = admission(head);
  store.beginRun(run);
  assert.equal(store.beginRun(run).runId, run.runId);
  assert.equal(next(), null);
  store.finishRun({ runId: run.runId, revision: 1, status: 'cancelled', content: '' });
  assert.equal(JSON.parse(next()!.content).senderId, BLANK_CHARACTER_ID);
  store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });
  assert.equal(next(), null);
  assert.deepEqual(store.resumeTeamNoticeQueues('model-available'), [sessionId]);
  const waiting = admission(next()!);
  store.deleteCharacter('b');
  assert.throws(() => store.beginRun(waiting), /收件人或来信已变化/);
  assert.equal(next(), null);
  assert.deepEqual(store.resumeTeamNoticeQueues('startup'), []);
  assert.equal(store.listTeamLetters('b').length, 2);
  assert.equal(store.listTeamLetters('a').length, 1);
});

test('群计划只认真实用户轮次，同轮等价意图跨成员去重，发言人离群撤回待发', async (t) => {
  const { db, store } = await fixture(t);
  const roomId = 'room:morning';
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b', 'outside'], assistantMemberId: null });
  store.teamGroupCommand({
    op: 'initialize',
    departments: [{ id: roomId, name: '早会', createdAt: 1, memberIds: ['a', 'b'] }],
  });
  store.teamGroupCommand({
    op: 'send',
    roomId,
    requestKey: randomUUID(),
    text: '明日早会',
    audience: { kind: 'members', memberIds: ['a', 'b'] },
  });

  async function toolCall(runId: string, messageId: string) {
    const executionId = randomUUID(),
      stepId = randomUUID(),
      partId = randomUUID();
    await store.beginModelStep({ runId, stepId, ordinal: 0 });
    const name = 'GroupSchedule' as const,
      callId = 'create';
    await store.beginTool({
      runId,
      stepId,
      partId,
      messageId,
      executionId,
      name,
      callId,
      ordinal: 0,
      revision: 1,
      parts: [
        {
          partId,
          kind: 'tool',
          ordinal: 0,
          text: '',
          state: 'complete',
          startedAt: 1,
          endedAt: 2,
          tool: {
            executionId,
            stepId,
            callId,
            name,
            status: 'input-streaming',
            inputText: '',
            startedAt: null,
            finishedAt: null,
          },
        },
      ],
    });
    await store.finishModelStep(stepId);
    await store.queueTool({
      executionId,
      input: {
        title: '早会',
        prompt: '梳理待办',
        relativeDelayMinutes: 10,
        audience: { kind: 'members', memberIds: ['b'] },
      },
    });
    assert.equal(store.claimTool(executionId).claimed, true);
    return executionId;
  }
  async function startGroupReply() {
    const claim = store.claimTeamGroupReply(roomId)!;
    const runId = randomUUID(),
      outputMessageId = randomUUID();
    store.beginRun({
      runId,
      requestKey: claim.requestKey,
      sessionId: claim.sessionId,
      inputMessageId: randomUUID(),
      outputMessageId,
      createSession: true,
      characterId: claim.characterId,
      conversationMode: 'chat',
      content: claim.content,
      teamGroupReply: {
        replyId: claim.replyId,
        generation: claim.generation,
        attempt: claim.attempt,
      },
    });
    return { executionId: await toolCall(runId, outputMessageId), runId };
  }
  const first = await startGroupReply();
  const actor = store.groupScheduleActor(first.executionId);
  assert.equal(actor.characterId, 'a');
  assert.equal(actor.roomId, roomId);
  const now = Date.now();
  const base: AutomationInsert = {
    automationId: 'group-1',
    ownerCharacterId: 'a',
    title: '早会',
    prompt: '梳理待办',
    cronExpr: '0 9 * * *',
    scheduleRule: {
      unit: 'minute',
      interval: 10,
      once: true,
      hour: 0,
      minute: 0,
      anchorAt: actor.anchorAt,
    },
    workspaceId: null,
    permissionMode: 'request',
    origin: 'chat',
    recurring: false,
    maxRuns: 1,
    nextRunAt: now,
    now,
  };
  const groupSchedule = {
    executionId: first.executionId,
    audience: { kind: 'members' as const, memberIds: ['b'] },
  };
  assert.throws(
    () =>
      store.insertAutomation({
        ...base,
        groupSchedule: { ...groupSchedule, audience: { kind: 'members', memberIds: ['outside'] } },
      }),
    /不可用/,
  );
  assert.throws(
    () => store.insertAutomation({ ...base, ownerCharacterId: 'b', groupSchedule }),
    /发起者/,
  );
  // The role only got its turn five minutes after the user spoke. Reject missed
  // one-offs and recurring rules whose first future slot is past their deadline.
  const late = actor.anchorAt + 5 * 60_000;
  const service = createAutomationService({
    store: store as unknown as AutomationStore,
    now: () => late,
    startRun: async () => {
      throw new Error('unexpected Work run');
    },
    resolveModelConnection: async () => null,
  });
  try {
    const followUp = { title: '跟进', prompt: '请同步进度' };
    await assert.rejects(
      service.createGroupSchedule(
        first.executionId,
        {
          ...followUp,
          relativeDelayMinutes: 2,
        },
        { kind: 'self' },
      ),
      /约定的时间已过/,
    );
    await assert.rejects(
      service.createGroupSchedule(
        first.executionId,
        {
          ...followUp,
          intervalUnit: 'minute',
          interval: 2,
          endAt: late + 1,
        },
        { kind: 'self' },
      ),
      /截止前没有可执行的时间/,
    );
  } finally {
    await service.dispose();
  }
  const plan = store.insertAutomation({ ...base, groupSchedule });
  assert.equal(plan.groupRoomId, roomId);
  assert.deepEqual(plan.groupAudience, groupSchedule.audience);
  assert.equal(
    store.insertAutomation({ ...base, automationId: 'replay', groupSchedule, now: late })
      .automationId,
    plan.automationId,
  );
  const output = store.getMessage(store.getRun(first.runId)!.outputMessageId)!;
  store.finishRun({
    runId: first.runId,
    revision: output.revision + 1,
    status: 'failed',
    errorCode: 'no-text',
    parts: output.parts,
  });
  const second = await startGroupReply();
  assert.deepEqual(store.groupScheduleActor(second.executionId), { ...actor, characterId: 'b' });
  assert.equal(
    store.insertAutomation({
      ...base,
      automationId: 'duplicate',
      ownerCharacterId: 'b',
      title: '会议提醒',
      groupSchedule: { executionId: second.executionId, audience: { kind: 'self' } },
    }).automationId,
    plan.automationId,
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_group_schedule_receipts').get()?.n, 1);
  assert.equal(
    store.claimDueAutomations({ now, misfireGraceMs: 60_000 })[0]?.automation.groupRoomId,
    roomId,
  );
  assert.equal(store.claimDueAutomations({ now, misfireGraceMs: 60_000 }).length, 1);
  assert.equal(store.nextSessionInput({ sessionId: teamDirectSessionId('a') }), null);
  assert.throws(() => store.groupScheduleActor(first.executionId), /不能创建/);
  // A tool persisted in a private conversation or an ordinary Work run cannot impersonate a group speaker.
  for (const sessionId of [teamDirectSessionId('a'), 'work-source']) {
    const runId = randomUUID(),
      messageId = randomUUID();
    store.beginRun({
      runId,
      requestKey: randomUUID(),
      sessionId,
      createSession: true,
      inputMessageId: randomUUID(),
      outputMessageId: messageId,
      content: '创建计划',
      characterId: 'a',
      conversationMode: sessionId === 'work-source' ? 'work' : 'chat',
    });
    const invalid = await toolCall(runId, messageId);
    assert.throws(() => store.groupScheduleActor(invalid), /不能创建/);
  }
  store.teamGroupCommand({ op: 'removeMember', roomId, memberId: 'b' });
  assert.throws(() => store.groupScheduleActor(second.executionId), /不能创建/);
  assert.equal(store.getAutomation(plan.automationId)?.lifecycleStatus, 'paused');
  assert.equal(
    store.listAutomationRuns({ automationId: plan.automationId, limit: 5 }).items[0]
      ?.dispatchStatus,
    'skipped',
  );
  assert.throws(
    () =>
      store.updateAutomation({ automationId: plan.automationId, lifecycleStatus: 'active', now }),
    /不可用/,
  );
  for (const terminal of ['completed', 'failed'] as const) {
    store.teamGroupCommand({ op: 'addMembers', roomId, memberIds: ['b'] });
    db.prepare(
      'UPDATE automations SET lifecycle_status=?,last_error=?,next_run_at=NULL WHERE automation_id=?',
    ).run(terminal, terminal === 'failed' ? '原执行失败' : null, plan.automationId);
    const runId = randomUUID();
    assert.ok(store.insertManualRun({ automationId: plan.automationId, runId, now }));
    store.teamGroupCommand({ op: 'removeMember', roomId, memberId: 'b' });
    assert.equal(store.getAutomation(plan.automationId)?.lifecycleStatus, terminal);
    assert.equal(
      store.getAutomation(plan.automationId)?.lastError,
      terminal === 'failed' ? '原执行失败' : undefined,
    );
    assert.equal(store.getAutomation(plan.automationId)?.nextRunAt, undefined);
    assert.equal(
      store
        .listAutomationRuns({ automationId: plan.automationId, limit: 10 })
        .items.find((item) => item.runId === runId)?.dispatchStatus,
      'skipped',
    );
  }
});

test('私聊提醒按计划去重、按实际轮次计数和结算，重启恢复仍进入原私聊', async (t) => {
  const { store, db } = await fixture(t);
  const owner = 'a',
    sessionId = teamDirectSessionId(owner),
    now = Date.now();
  store.teamRoster({ op: 'initialize', memberIds: [owner, 'b'], assistantMemberId: owner });
  const humanId = randomUUID();
  store.beginRun({
    runId: humanId,
    sessionId,
    createSession: true,
    characterId: owner,
    conversationMode: 'chat',
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '记录提醒',
    reasoningLevel: 'high',
  });
  const plan = {
    title: '提醒',
    prompt: '原提醒内容',
    ownerCharacterId: owner,
    workspaceId: null,
    origin: 'chat' as const,
    permissionMode: 'auto' as const,
    cronExpr: '* * * * *',
    recurring: true,
    nextRunAt: now,
    now,
  };
  for (const automationId of ['A', 'B', 'withdraw'])
    store.insertAutomation({ ...plan, automationId });
  assert.equal(store.claimDueAutomations({ now, misfireGraceMs: 60000 }).length, 3);
  assert.equal(store.nextSessionInput({ sessionId }), null);
  store.deleteAutomation('withdraw');
  store.updateAutomation({ automationId: 'B', prompt: '新内容从下轮生效', now });
  store.updateAutomation({ automationId: 'A', lifecycleStatus: 'paused', now });
  store.teamRoster({ op: 'assistant', assistantMemberId: 'b' });
  store.recoverAutomations({ now });
  assert.equal(store.getAutomation('B')?.lifecycleStatus, 'active');
  assert.equal(store.getAutomation('A')?.runCount, 0);
  assert.equal(store.getAutomation('B')?.dispatchStatus, 'claimed');
  assert.deepEqual(store.claimDueAutomations({ now: now + 65_000, misfireGraceMs: 60_000 }), []);
  store.finishRun({ runId: humanId, revision: 1, status: 'completed', content: '已安排' });
  assert.equal(store.nextSessionInput({ sessionId })?.reasoningLevel, undefined);
  const first = startNext(store, owner);
  assert.equal(store.getAutomation('A')?.runCount, 1);
  assert.equal(store.getAutomation('B')?.runCount, 0);
  store.finishRun({ runId: first.runId, revision: 1, status: 'completed', content: '到点了' });
  assert.equal(
    store.listAutomationRuns({ automationId: 'A', limit: 1 }).items[0]?.outcome,
    'succeeded',
  );
  const second = startNext(store, owner);
  assert.equal(second.envelope.content, plan.prompt);
  assert.equal(
    store.listAutomationRuns({ automationId: 'B', limit: 1 }).items[0]?.sessionId,
    sessionId,
  );
  store.deleteAutomation('B');
  store.finishRun({ runId: second.runId, revision: 1, status: 'completed', content: '收到' });
  assert.equal(store.getRun(second.runId)?.status, 'completed');
  assert.equal(store.getAutomation('A')?.lifecycleStatus, 'paused');
  assert.equal(store.nextSessionInput({ sessionId }), null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 1);
});

test('默认助理替换后撤回待发提醒，重新启用须由用户明确操作', async (t) => {
  const { store, db } = await fixture(t);
  const owner = BLANK_CHARACTER_ID,
    sessionId = teamDirectSessionId(owner),
    now = Date.now();
  const runId = randomUUID();
  store.beginRun({
    runId,
    sessionId,
    createSession: true,
    characterId: owner,
    conversationMode: 'chat',
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '提醒我',
  });
  store.finishRun({ runId, revision: 1, status: 'completed', content: '好的' });
  store.insertAutomation({
    automationId: 'default',
    ownerCharacterId: owner,
    title: '喝水',
    prompt: '喝水时间',
    cronExpr: '* * * * *',
    recurring: false,
    maxRuns: 1,
    workspaceId: null,
    permissionMode: 'auto',
    origin: 'chat',
    now,
    nextRunAt: now,
  });
  store.claimDueAutomations({ now, misfireGraceMs: 60000 });
  assert.ok(store.nextSessionInput({ sessionId }));
  store.updateAutomation({ automationId: 'default', lifecycleStatus: 'paused', now });
  store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });
  store.teamRoster({ op: 'initialize', memberIds: ['a'], assistantMemberId: 'a' });
  assert.equal(store.nextSessionInput({ sessionId }), null);
  assert.equal(store.getAutomation('default')?.lifecycleStatus, 'paused');
  assert.equal(store.getAutomation('default')?.runCount, 0);
  assert.equal(
    store.listAutomationRuns({ automationId: 'default', limit: 1 }).items[0]?.dispatchStatus,
    'skipped',
  );
  assert.throws(() =>
    store.updateAutomation({ automationId: 'default', lifecycleStatus: 'active', now }),
  );
  store.teamRoster({ op: 'assistant', assistantMemberId: null });
  assert.equal(store.getAutomation('default')?.lifecycleStatus, 'paused');
  assert.equal(store.getAutomation('default')?.nextRunAt, now);
  store.updateAutomation({
    automationId: 'default',
    lifecycleStatus: 'active',
    nextRunAt: now + 60000,
    now,
  });
  store.claimDueAutomations({ now: now + 60000, misfireGraceMs: 60000 });
  assert.ok(store.nextSessionInput({ sessionId }));
  store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });
  store.deleteAutomation('default');
  assert.deepEqual(store.resumeTeamNoticeQueues('model-available'), []);
  store.insertAutomation({
    automationId: 'next',
    ownerCharacterId: owner,
    title: '下一条',
    prompt: '提醒',
    cronExpr: '* * * * *',
    recurring: false,
    maxRuns: 1,
    scheduleRule: {
      unit: 'minute',
      interval: 1,
      once: true,
      hour: 0,
      minute: 0,
      anchorAt: now - 60000,
    },
    workspaceId: null,
    permissionMode: 'auto',
    origin: 'chat',
    now,
    nextRunAt: now,
  });
  // An old recurring plan may already have more than the maximum configurable run count.
  db.prepare("UPDATE automations SET run_count=1000 WHERE automation_id='next'").run();
  store.insertManualRun({ automationId: 'next', runId: 'next:manual:test', now: now - 1000 });
  store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });
  store.claimDueAutomations({ now, misfireGraceMs: 60000 });
  store.teamRoster({ op: 'assistant', assistantMemberId: 'a' });
  store.teamRoster({ op: 'assistant', assistantMemberId: null });
  assert.equal(store.getAutomation('next')?.nextRunAt, now);
  store.updateAutomation({
    automationId: 'next',
    lifecycleStatus: 'active',
    nextRunAt: now + 60000,
    now,
  });
  store.claimDueAutomations({ now: now + 60000, misfireGraceMs: 60000 });
  const turn = startNext(store, owner);
  store.finishRun({ runId: turn.runId, revision: 1, status: 'completed', content: '到点了' });
  assert.equal(store.getAutomation('next')?.runCount, 1001);
  assert.equal(store.getAutomation('next')?.lifecycleStatus, 'completed');
  assert.equal(store.getAutomation('next')?.nextRunAt, undefined);
});

function seedTeamExecution(
  db: DatabaseSync,
  source: { runId: string; outputMessageId: string },
  stepId: string,
  input: object,
  name: 'TeamWorkDispatch' | 'Todo' | 'Ask' = 'TeamWorkDispatch',
) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at)
    VALUES(?,?,?,?,?,?,0,?,'running',?,1,1)`,
  ).run(id, source.runId, stepId, id, source.outputMessageId, id, name, JSON.stringify(input));
  return id;
}

test('交办登记冻结用户项目与档位，首次 Work 准入原子绑定且仅投递一次终态', async (t) => {
  const { store, db } = await fixture(t);
  const sessionId = teamDirectSessionId('a'),
    root = 'E:/test-team-work',
    workspaceId = 'work-project';
  const input = { title: '核对提交', instructions: '核对最新提交并报告结论' };
  const model = { profileId: 'profile-1', offeringId: 'model-1' };
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  store.registerWorkspace({ workspaceId, root, kind: 'project', selected: true }, 'chat');
  const source = {
    sessionId,
    runId: randomUUID(),
    requestKey: randomUUID(),
    createSession: true,
    characterId: 'a',
    conversationMode: 'chat' as const,
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '检查这个工作项目',
    teamWorkSelection: { workspaceId },
  };
  assert.throws(() => store.beginRun(source), /项目/);
  store.registerWorkspace({ workspaceId, root, kind: 'project', selected: true }, 'work');
  store.beginRun(source);
  assert.throws(
    () => store.beginRun({ ...source, teamWorkSelection: { workspaceId, permissionMode: 'full' } }),
    /重复/,
  );
  const stepId = randomUUID();
  store.beginModelStep({ runId: source.runId, stepId, ordinal: 0 });
  const execution = (payload: TeamWorkDispatchInput) =>
    seedTeamExecution(db, source, stepId, payload);
  const elevated = { ...input, permissionMode: 'full' as const };
  assert.throws(() => store.registerTeamWork(execution(elevated), elevated, model), /用户本次确认/);
  const first = execution(input);
  store.saveDefaultPermission('request');
  const task = store.registerTeamWork(first, input, model);
  assert.equal(task.permissionMode, 'request');
  store.saveDefaultPermission('full');
  assert.deepEqual(
    store.registerTeamWork(first, input, { profileId: null, offeringId: null }),
    task,
  );
  assert.throws(() => store.registerTeamWork(execution(input), input, model), /已登记/);
  assert.equal(store.teamWorkEffectStatus(first), 'completed');
  assert.equal(store.pendingTeamWork().length, 1);
  assert.deepEqual(store.listTeamWorkTasks(teamDirectSessionId('b')), []);
  const work = {
    teamWorkTaskId: task.taskId,
    sessionId: sessionIdForRequest(task.requestKey),
    requestKey: task.requestKey,
    createSession: true,
    runId: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    conversationMode: 'work' as const,
    workspaceId,
    workspaceRoot: root,
    permissionMode: 'request' as const,
    modelRef: 'model-1',
    content: task.instructions,
  };
  store.setWorkspaceArchived({ workspaceId, archived: true }, 'work');
  assert.throws(() => store.beginRun(work), /项目/);
  assert.equal(store.getSession(work.sessionId), null);
  store.setWorkspaceArchived({ workspaceId, archived: false }, 'work');
  assert.throws(() => store.beginRun({ ...work, permissionMode: 'full' }), /快照/);
  assert.throws(() => store.beginRun({ ...work, characterId: 'b' }), /快照/);
  assert.throws(() => store.beginRun({ ...work, modelRef: 'other' }), /快照/);
  assert.equal(store.getSession(work.sessionId), null);
  assert.equal(store.beginRun(work).runId, work.runId);
  assert.equal(store.teamWorkForRun(work.runId)?.sourceExecutionId, first);
  assert.equal(store.beginRun({ ...work, runId: randomUUID() }).runId, work.runId);
  store.failTeamWork(task.taskId, '丢失启动回执');
  assert.equal(store.teamWorkForRun(work.runId)?.status, 'running');
  assert.equal(store.getTeamOfficeSnapshot().members[0]?.activity, 'working');
  assert.deepEqual(store.pendingTeamWork(), []);
  const workStep = randomUUID();
  store.beginModelStep({ runId: work.runId, stepId: workStep, ordinal: 0 });
  const progress = { total: 2, done: 1, active: 1, pending: 0 };
  const todoId = seedTeamExecution(db, work, workStep, {}, 'Todo');
  db.prepare(
    "UPDATE tool_executions SET status='succeeded',result_json=?,finished_at=1 WHERE execution_id=?",
  ).run(
    JSON.stringify({
      type: 'todo',
      items: [
        { id: 't1', content: '私有文件细目', state: 'done' },
        { id: 't2', content: '未完成的私有说明', state: 'active' },
      ],
      summary: progress,
    }),
    todoId,
  );
  const [working] = store.listTeamWorkTasks(sessionId);
  assert.deepEqual(working?.progress, progress);
  assert.equal(working?.status, 'running');
  assert.ok(!JSON.stringify(working).includes('私有'));
  const finalText = '已核对，可以合并。'.repeat(4001);
  store.finishRun({
    runId: work.runId,
    revision: 1,
    content: finalText,
    status: 'completed',
  });
  const [receipt] = store.listTeamWorkTasks(sessionId);
  assert.equal(receipt?.result, finalText);
  assert.equal(receipt?.status, 'completed');
  assert.equal(receipt?.deliveryIssue, 'role-busy');
  // Byte capacity can be exhausted even while well below the maximum item count.
  for (let n = 0; n < SESSION_INPUT_LIMITS.pendingBytes / SESSION_INPUT_LIMITS.contentBytes; n++) {
    const id = 'capacity-' + n;
    assert.equal(
      enqueueSessionInput(
        db,
        {
          sessionId,
          inputId: id,
          requestKey: id,
          content: 'x'.repeat(SESSION_INPUT_LIMITS.contentBytes),
        },
        Date.now(),
      ),
      true,
    );
  }
  assert.deepEqual(store.enqueueTeamWorkNotices(), []);
  assert.equal(store.listTeamWorkTasks(sessionId)[0]?.deliveryIssue, 'queue-full');
  db.prepare("DELETE FROM session_inputs WHERE request_key GLOB 'capacity-*'").run();
  assert.deepEqual(store.enqueueTeamWorkNotices(), [sessionId]);
  assert.deepEqual(store.enqueueTeamWorkNotices(), []);
  store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });
  assert.equal(store.listTeamWorkTasks(sessionId)[0]?.deliveryIssue, 'model-unavailable');
  assert.deepEqual(store.resumeTeamNoticeQueues('model-available'), [sessionId]);
  assert.equal(store.listTeamWorkTasks(sessionId)[0]?.deliveryIssue, 'role-busy');
  const resultId = 'team-work:result:' + task.taskId;
  assert.equal(store.getTeamWorkNotice(resultId, sessionId)?.type, 'team-work-result');
  assert.equal(store.getTeamWorkNotice(resultId, teamDirectSessionId('b')), null);
  const manualRunId = randomUUID();
  store.beginRun({
    sessionId: work.sessionId,
    runId: manualRunId,
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    conversationMode: 'work',
    modelRef: 'model-1',
    workspaceId,
    workspaceRoot: root,
    permissionMode: 'request',
    content: '由用户继续这个工作会话',
  });
  store.finishRun({
    runId: manualRunId,
    revision: 1,
    status: 'completed',
    content: '后续工作结果',
  });
  assert.equal(store.teamWorkForRun(manualRunId), null);
  assert.equal(store.teamWorkForRun(work.runId)?.result, finalText);
  assert.deepEqual(store.teamWorkForRun(work.runId)?.progress, progress);
  assert.deepEqual(store.enqueueTeamWorkNotices(), []);
  store.finishRun({ runId: source.runId, revision: 1, status: 'completed', content: '已派发' });
  assert.equal(store.nextSessionInput({ sessionId })?.inputId, resultId);
  db.prepare('UPDATE session_inputs SET content=? WHERE input_id=?').run('篡改交办通知', resultId);
  assert.equal(store.nextSessionInput({ sessionId }), null);
});

test('外部交办冻结来源授权并保留项目认领，停止与失联不重放', async (t) => {
  const { store, db } = await fixture(t);
  const workspaceId = 'external-project';
  const root = 'E:/fixture-external-work';
  const input = { title: '核对', instructions: '检查项目并报告结果' };
  const selection = { agentId: 'codex', profileId: 'profile', profileRevision: '3' } as const;
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  store.registerWorkspace({ workspaceId, root, kind: 'project', selected: true }, 'work');
  const revision =
    store.getTeamWorkProject('a')?.revision ?? store.getWorkspace(workspaceId)?.revision;
  assert.notEqual(revision, undefined);
  const projectRevision = revision!;
  store.setTeamWorkExternalDefault('a', { agentId: 'codex', profileId: 'profile' });
  assert.deepEqual(store.getTeamWorkExternalDefault('a'), {
    agentId: 'codex',
    profileId: 'profile',
  });
  assert.equal(store.getTeamWorkExternalDefault('b'), null);
  const binding = {
    selection,
    workspaceId,
    workspaceRoot: root,
    projectRevision,
    projectKey: 'canonical-project',
    nativeSessionId: null,
    accountId: null,
  };
  function dispatch(characterId: string) {
    const source = {
      sessionId: teamDirectSessionId(characterId),
      runId: randomUUID(),
      requestKey: randomUUID(),
      createSession: true,
      characterId,
      conversationMode: 'chat' as const,
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      content: '检查项目',
      teamWorkSelection: {
        workspaceId,
        projectRevision,
        permissionMode: 'full' as const,
        external: selection,
      },
    };
    assert.throws(() => store.beginRun(source), /外部工作交办需要确认/);
    store.beginRun({ ...source, externalAuthorizationId: randomUUID() });
    assert.deepEqual(store.getTeamWorkExternalSelection(source.runId), selection);
    const receiptInput = {
      characterId,
      requestKey: source.requestKey,
      content: source.content,
      workspaceId,
      projectRevision,
    };
    assert.equal(store.findExternalTeamWorkRun(receiptInput), source.runId);
    assert.throws(
      () =>
        store.findExternalTeamWorkRun({ ...receiptInput, projectRevision: projectRevision + 1 }),
      /重复请求/,
    );
    assert.throws(
      () => store.findExternalTeamWorkRun({ ...receiptInput, workspaceId: 'wrong-workspace' }),
      /重复请求/,
    );
    assert.throws(
      () => store.findExternalTeamWorkRun({ ...receiptInput, content: '不一致的正文' }),
      /重复请求/,
    );
    assert.equal(store.findExternalTeamWorkRun({ ...receiptInput, characterId: 'outside' }), null);
    assert.equal(
      store.beginRun({ ...source, externalAuthorizationId: randomUUID() }).runId,
      source.runId,
    );
    assert.throws(() => store.beginRun(source), /重复请求/);
    assert.throws(
      () =>
        store.beginRun({
          ...source,
          externalAuthorizationId: randomUUID(),
          teamWorkSelection: { ...source.teamWorkSelection, projectRevision: projectRevision + 1 },
        }),
      /外部工作项目版本不一致/,
    );
    const stepId = randomUUID();
    store.beginModelStep({ runId: source.runId, stepId, ordinal: 0 });
    const executionId = seedTeamExecution(db, source, stepId, input);
    const task = store.registerTeamWork(executionId, input, { profileId: null, offeringId: null });
    const admission = {
      teamWorkTaskId: task.taskId,
      sessionId: sessionIdForRequest(task.requestKey),
      requestKey: task.requestKey,
      createSession: true,
      pinnedProject: true as const,
      runId: randomUUID(),
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      conversationMode: 'work' as const,
      workspaceId,
      workspaceRoot: root,
      projectRevision,
      permissionMode: 'full' as const,
      content: task.instructions,
      externalWorkBinding: binding,
    };
    const work = store.beginRun(admission);
    return { ...work, admission, generation: randomUUID(), taskId: task.taskId };
  }
  const first = dispatch('a');
  const second = dispatch('b');
  const firstScope = { runId: first.runId, generation: first.generation };
  const secondScope = { runId: second.runId, generation: second.generation };
  assert.equal(store.claimExternalRun(firstScope), true);
  assert.equal(store.claimExternalRun(firstScope), false);
  assert.equal(store.claimExternalRun(secondScope), false);
  assert.equal(store.recordExternalProcess({ ...firstScope, identity: 'target-1' }), true);
  assert.ok(
    store.recordExternalPrompt({
      ...firstScope,
      nativeSessionId: 'thread-1',
      accountId: 'account-1',
    }),
  );
  assert.equal(store.getExternalWorkBinding(first.sessionId)?.accountId, 'account-1');
  const firstRetry = {
    ...first.admission,
    runId: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
  };
  assert.equal(firstRetry.externalWorkBinding.nativeSessionId, null);
  assert.equal(store.beginRun(firstRetry).runId, first.runId);
  assert.equal(store.getRun(firstRetry.runId), null);
  assert.throws(() => store.beginRun({ ...firstRetry, teamWorkTaskId: second.taskId }), /重复请求/);
  assert.equal(
    store.recordExternalActivity({
      ...secondScope,
      itemId: 'activity-0',
      summary: '没有启动的操作',
      status: 'started',
    }),
    false,
  );
  assert.equal(
    store.recordExternalActivity({
      ...firstScope,
      itemId: 'activity-1',
      summary: '核对项目',
      status: 'started',
    }),
    true,
  );
  const [runningActivity] = store.listExternalActivities(first.sessionId);
  assert.equal(runningActivity?.status, 'started');
  assert.equal(
    store.recordExternalActivity({
      ...firstScope,
      itemId: 'activity-1',
      summary: '核对完成',
      status: 'completed',
    }),
    true,
  );
  assert.equal(
    store.recordExternalActivity({
      ...firstScope,
      itemId: 'activity-1',
      summary: '迟到状态',
      status: 'started',
    }),
    false,
  );
  assert.deepEqual(store.listExternalActivities(first.sessionId), [
    { id: runningActivity?.id, summary: '核对完成', status: 'completed' },
  ]);
  const approval = store.createExternalApproval({
    ...firstScope,
    requestId: 'permission-1',
    kind: 'command',
    summary: '运行项目测试',
    digest: 'digest',
    expiresAt: Date.now() + 60_000,
  })!;
  assert.equal(store.teamWorkForRun(first.runId)?.status, 'waiting-approval');
  assert.throws(
    () =>
      store.decideExternalApproval({
        approvalId: approval.approvalId,
        generation: first.generation,
        digest: 'different',
        decision: 'allow',
      }),
    /已失效/,
  );
  store.decideExternalApproval({
    approvalId: approval.approvalId,
    generation: first.generation,
    digest: 'digest',
    decision: 'allow',
  });
  assert.equal(
    store.claimExternalApprovalResponse({ ...firstScope, approvalId: approval.approvalId }),
    'allow',
  );
  assert.equal(
    store.claimExternalApprovalResponse({ ...firstScope, approvalId: approval.approvalId }),
    null,
  );
  assert.equal(store.requestExternalRunStop(first.runId), 'stop');
  assert.equal(store.getExternalApproval(approval.approvalId)?.state, 'unknown');
  assert.equal(store.recordExternalTerminal({ ...firstScope, terminal: 'completed' }), 'cancelled');
  assert.equal(
    store.recordExternalActivity({
      ...firstScope,
      itemId: 'activity-late',
      summary: '运行已结束',
      status: 'started',
    }),
    false,
  );
  assert.throws(
    () => store.finishRun({ runId: first.runId, revision: 1, content: '', status: 'cancelled' }),
    /退场/,
  );
  store.recordExternalExit({ ...firstScope, evidence: 'tree-exited' });
  assert.equal(
    store.finishRun({ runId: first.runId, revision: 1, content: '', status: 'cancelled' }).status,
    'cancelled',
  );
  const hostId = 'machine-1';
  const bootedAt = Date.now() - 60_000;
  assert.equal(store.claimExternalRun({ ...secondScope, hostId, bootedAt }), true);
  assert.equal(store.interruptRuns('process-interrupted') > 0, true);
  assert.equal(store.teamWorkForRun(second.runId)?.status, 'interrupted');
  assert.deepEqual(store.pendingTeamWork(), []);
  assert.deepEqual(
    store.listExternalRunClaims().map((claim) => claim.runId),
    [second.runId],
  );
  const follow = {
    sessionId: first.sessionId,
    requestKey: randomUUID(),
    runId: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    conversationMode: 'work' as const,
    workspaceId,
    workspaceRoot: root,
    projectRevision,
    permissionMode: 'full' as const,
    content: '继续核对',
  };
  assert.throws(() => store.beginRun({ ...follow, modelRef: 'model' }), /外部执行器/);
  const followWork = {
    ...follow,
    externalWorkBinding: store.getExternalWorkBinding(first.sessionId)!,
    externalAuthorizationId: 'follow-confirmation',
  };
  assert.equal(store.beginRun(followWork).runId, follow.runId);
  const followRetry = {
    ...followWork,
    runId: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    externalWorkBinding: binding,
    externalAuthorizationId: 'authorization-not-consumed-by-receipt',
  };
  assert.equal(store.beginRun(followRetry).runId, follow.runId);
  assert.equal(store.getRun(followRetry.runId), null);
  assert.equal(
    db
      .prepare('SELECT 1 FROM external_work_authorizations WHERE authorization_id=?')
      .get(followRetry.externalAuthorizationId),
    undefined,
  );
  for (const changedBinding of [
    { ...binding, selection: { ...selection, agentId: 'claude' as const } },
    { ...binding, selection: { ...selection, profileId: 'changed-profile' } },
    { ...binding, selection: { ...selection, profileRevision: '4' } },
    { ...binding, projectKey: 'different-project' },
    { ...binding, workspaceId: 'different-workspace' },
    { ...binding, workspaceRoot: 'E:/different-root' },
    { ...binding, projectRevision: projectRevision + 1 },
  ]) {
    assert.throws(
      () =>
        store.beginRun({
          ...followRetry,
          externalWorkBinding: changedBinding,
          workspaceId: changedBinding.workspaceId,
          workspaceRoot: changedBinding.workspaceRoot,
          projectRevision: changedBinding.projectRevision,
        }),
      /重复请求/,
    );
  }
  assert.throws(() => store.beginRun({ ...followRetry, content: '不同的正文' }), /重复请求/);
  assert.throws(
    () => store.beginRun({ ...followRetry, source: 'command-notification' }),
    /外部执行授权/,
  );
  assert.throws(() => store.beginRun({ ...followRetry, requestKey: randomUUID() }), /外部执行授权/);
  assert.equal(
    store.findExternalWorkRun({
      sessionId: follow.sessionId,
      requestKey: follow.requestKey,
      content: follow.content,
    }),
    follow.runId,
  );
  assert.throws(
    () =>
      store.sessionInputAction({
        action: 'enqueue',
        sessionId: follow.sessionId,
        requestKey: 'queue',
        content: '禁止',
      }),
    /不开放排队/,
  );
  const followScope = { runId: follow.runId, generation: randomUUID() };
  assert.equal(store.claimExternalRun(followScope), false);
  const claim = store.listExternalRunClaims().find((entry) => entry.runId === second.runId)!;
  assert.equal(claim.hostId, hostId);
  assert.equal(claim.bootedAt, bootedAt);
  assert.throws(
    () =>
      store.recordExternalExit({ ...secondScope, evidence: 'system-restarted', hostId, bootedAt }),
    /退场证据/,
  );
  assert.throws(
    () =>
      store.recordExternalExit({
        ...secondScope,
        evidence: 'system-restarted',
        hostId: 'different-host',
        bootedAt: claim.launchIntendedAt + 1,
      }),
    /退场证据/,
  );
  store.recordExternalExit({
    ...secondScope,
    evidence: 'system-restarted',
    hostId,
    bootedAt: claim.launchIntendedAt + 1,
  });
  assert.equal(store.claimExternalRun(followScope), true);
  assert.equal(store.recordExternalProcess({ ...followScope, identity: 'target-2' }), true);
  assert.equal(
    store.recordExternalPrompt({
      ...followScope,
      nativeSessionId: 'thread-1',
      accountId: 'different',
    }),
    false,
  );
  assert.equal(
    store.recordExternalPrompt({
      ...followScope,
      nativeSessionId: 'thread-1',
      accountId: 'account-1',
    }),
    true,
  );
  assert.equal(
    store.recordExternalTerminal({ ...followScope, terminal: 'completed' }),
    'completed',
  );
  assert.equal(store.requestExternalRunStop(follow.runId), 'terminal');
  store.recordExternalExit({ ...followScope, evidence: 'tree-exited' });
  assert.equal(
    store.finishRun({ runId: follow.runId, revision: 1, content: '新结果', status: 'completed' })
      .status,
    'completed',
  );
  assert.equal(store.teamWorkForRun(first.runId)?.status, 'cancelled');

  const third = dispatch('b');
  const finalScope = { runId: third.runId, generation: third.generation };
  assert.equal(store.claimExternalRun(finalScope), true);
  assert.equal(store.recordExternalProcess({ ...finalScope, identity: 'target-3' }), true);
  assert.equal(store.recordExternalPrompt({ ...finalScope, nativeSessionId: 'thread-3' }), true);
  assert.equal(store.recordExternalTerminal({ ...finalScope, terminal: 'completed' }), 'completed');
  store.recordExternalExit({ ...finalScope, evidence: 'tree-exited' });
  store.finishRun({
    runId: third.runId,
    revision: 1,
    content: '外部项目已经核对。',
    status: 'completed',
  });
  const privateSessionId = teamDirectSessionId('b');
  assert.ok(store.enqueueTeamWorkNotices().includes(privateSessionId));
  const notice = store.getTeamWorkNotice(
    `${teamWorkResultPrefix}${third.taskId}`,
    privateSessionId,
  );
  assert.equal(notice?.type, 'team-work-result');
  assert.equal(notice.task.result, '外部项目已经核对。');
  assert.equal(notice.task.externalAgentId, 'codex');

  store.setWorkspaceArchived({ workspaceId, archived: true }, 'work');
  assert.equal(store.beginRun(followRetry).runId, follow.runId);
  assert.throws(
    () =>
      store.beginRun({
        ...followRetry,
        requestKey: randomUUID(),
        externalWorkBinding: followWork.externalWorkBinding,
      }),
    /项目已变化/,
  );
  db.prepare('DELETE FROM external_work_authorizations WHERE run_id=?').run(follow.runId);
  assert.throws(() => store.beginRun(followRetry), /重复请求/);
});

test('助理交办采用默认或本次确认的档位，失去身份后不会向替任或恢复后的助理补发', async (t) => {
  const { store, db } = await fixture(t);
  const workspaceId = 'project',
    owner = BLANK_CHARACTER_ID,
    sessionId = teamDirectSessionId(owner);
  const model = { profileId: null, offeringId: null };
  const input = { title: '核查', instructions: '检查项目配置' };
  store.teamRoster({ op: 'initialize', memberIds: ['a'], assistantMemberId: null });
  store.registerWorkspace(
    { workspaceId, root: 'E:/project', kind: 'project', selected: true },
    'work',
  );
  store.setTeamWorkProject({ characterId: owner, workspaceId });
  function source(override?: 'request' | 'auto' | 'full', select = true) {
    const run = {
      runId: randomUUID(),
      requestKey: randomUUID(),
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      sessionId,
      characterId: owner,
      conversationMode: 'chat' as const,
      createSession: true,
      content: '检查项目',
      ...(select
        ? { teamWorkSelection: { workspaceId, ...(override ? { permissionMode: override } : {}) } }
        : {}),
    };
    store.beginRun(run);
    const stepId = randomUUID();
    store.beginModelStep({ runId: run.runId, stepId, ordinal: 0 });
    return {
      execute: (payload: TeamWorkDispatchInput) =>
        store.registerTeamWork(seedTeamExecution(db, run, stepId, payload), payload, model),
      finish: () =>
        store.finishRun({ runId: run.runId, revision: 1, status: 'completed', content: '收到' }),
    };
  }
  const unselected = source(undefined, false);
  assert.throws(() => unselected.execute(input), /选择工作项目/);
  unselected.finish();
  const first = source();
  const automatic = first.execute(input);
  assert.equal(automatic.permissionMode, 'auto');
  first.finish();
  for (const permissionMode of ['request', 'auto', 'full'] as const) {
    store.saveDefaultPermission(permissionMode === 'full' ? 'request' : 'full');
    const current = source(permissionMode);
    assert.throws(
      () =>
        current.execute({ ...input, permissionMode: permissionMode === 'full' ? 'auto' : 'full' }),
      /用户本次确认/,
    );
    assert.equal(current.execute({ ...input, permissionMode }).permissionMode, permissionMode);
    current.finish();
  }
  const original = source();
  assert.equal(original.execute(input).permissionMode, 'request');
  original.finish();
  assert.equal(store.getTeamWorkProject(owner)?.workspaceId, workspaceId);
  store.failTeamWork(automatic.taskId, '工作模型不可用');
  assert.equal(
    store.listTeamWorkTasks(sessionId).find((t) => t.taskId === automatic.taskId)?.result,
    '工作模型不可用',
  );
  assert.deepEqual(store.enqueueTeamWorkNotices(), [sessionId]);
  store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });
  store.teamRoster({ op: 'assistant', assistantMemberId: 'a' });
  assert.equal(store.getTeamWorkProject(owner), null);
  assert.deepEqual(store.listTeamWorkTasks(teamDirectSessionId('a')), []);
  assert.deepEqual(store.pendingTeamWork(), []);
  assert.deepEqual(store.resumeTeamNoticeQueues('model-available'), []);
  store.teamRoster({ op: 'assistant', assistantMemberId: null });
  assert.equal(store.getTeamWorkNotice('team-work:result:' + automatic.taskId, sessionId), null);
  assert.deepEqual(store.enqueueTeamWorkNotices(), []);
  assert.ok(
    store.listTeamWorkTasks(sessionId).every((t) => t.deliveryIssue === 'role-unavailable'),
  );
});

test('默认交办项目按角色保存并跨重启恢复，Work 登记失效后不会恢复旧选择', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-team-work-project-'));
  const databasePath = join(directory, 'preferences.sqlite');
  const database = new DatabaseSync(databasePath);
  t.after(async () => {
    if (database.isOpen) database.close();
    await rm(directory, { recursive: true, force: true });
  });
  const { store } = await fixture(t, database);
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  const shared = {
    workspaceId: 'shared',
    root: 'E:/shared',
    kind: 'project',
    selected: true,
  } as const;
  const another = { ...shared, workspaceId: 'another', root: 'E:/another' };
  store.registerWorkspace(shared, 'chat');
  const select = { characterId: 'a', workspaceId: shared.workspaceId };
  assert.throws(() => store.setTeamWorkProject(select), /项目/);
  store.registerWorkspace(shared, 'work');
  store.registerWorkspace(another, 'work');
  assert.throws(() => store.setTeamWorkProject({ ...select, characterId: 'outside' }), /名册/);
  assert.equal(store.getTeamWorkProject('outside'), null);
  assert.equal(store.getTeamWorkProject('a'), null);
  assert.equal(store.setTeamWorkProject(select)?.root, shared.root);
  store.setTeamWorkProject({ characterId: 'b', workspaceId: another.workspaceId });
  for (let index = 0; index < RECENT_WORKSPACE_LIMIT; index++) {
    store.registerWorkspace(
      {
        workspaceId: 'fixture-' + index,
        root: 'E:/fixture/' + index,
        kind: 'project',
        selected: true,
      },
      'work',
    );
  }
  assert.ok(
    !store.listWorkspaces('work').some((project) => project.workspaceId === shared.workspaceId),
  );
  database.close();

  using reopenedDatabase = new DatabaseSync(databasePath);
  const reopened = createRepositories(reopenedDatabase);
  assert.equal(reopened.getSession(teamDirectSessionId('a')), null);
  assert.equal(reopened.getSession(teamDirectSessionId('b')), null);
  assert.equal(reopened.getTeamWorkProject('a')?.root, shared.root);
  assert.equal(reopened.getTeamWorkProject('b')?.workspaceId, another.workspaceId);
  reopened.setWorkspaceArchived({ workspaceId: shared.workspaceId, archived: true }, 'chat');
  assert.equal(reopened.getTeamWorkProject('a')?.workspaceId, shared.workspaceId);
  reopened.setWorkspaceArchived({ workspaceId: shared.workspaceId, archived: true }, 'work');
  assert.equal(reopened.getTeamWorkProject('a'), null);
  assert.throws(() => reopened.setTeamWorkProject(select), /项目/);
  reopened.setWorkspaceArchived({ workspaceId: shared.workspaceId, archived: false }, 'work');
  assert.equal(reopened.getTeamWorkProject('a'), null);
  reopened.setTeamWorkProject(select);
  reopened.removeWorkspace(shared.workspaceId, 'work');
  reopened.registerWorkspace(shared, 'work');
  assert.equal(reopened.getTeamWorkProject('a'), null);
  assert.equal(reopened.getTeamWorkProject('b')?.workspaceId, another.workspaceId);
  assert.equal(reopened.setTeamWorkProject({ characterId: 'b', workspaceId: null }), null);
  assert.equal(reopened.getTeamWorkProject('b'), null);
});

test('未创建公司时默认助理可在主动私聊中使用角色工作区授权', async (t) => {
  const { store } = await fixture(t);
  const characterId = BLANK_CHARACTER_ID;
  const workspaceId = 'assistant-project';
  const root = 'E:/assistant';
  store.registerWorkspace({ workspaceId, root, kind: 'project', selected: true }, 'work');
  const project = store.getWorkspace(workspaceId)!;
  const directory = { path: root, identity: 'assistant-project-identity' };
  store.setTeamWorkProject(
    {
      characterId,
      workspaceId,
      readProject: { root, revision: project.revision!, accessRevision: 0 },
    },
    directory,
  );
  const { runId } = store.beginRun({
    sessionId: teamDirectSessionId(characterId),
    characterId,
    conversationMode: 'chat',
    createSession: true,
    runId: randomUUID(),
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '读一下当前项目的文件',
  });
  assert.deepEqual(store.getTeamReadAccess(characterId)?.directory, directory);
  assert.deepEqual(store.getTeamReadRunAccess(runId)?.directory, directory);
  assert.equal(store.getTeamReadAccess('outside'), null);
});

test('工作区读取授权核对两种修订，改根、撤销和归档后不会复活', async (t) => {
  const { store, db } = await fixture(t);
  store.teamRoster({ op: 'initialize', memberIds: ['a'], assistantMemberId: null });
  const root = 'E:/primary';
  const workspaceId = 'project';
  const characterId = 'a';
  const directory = { path: root, identity: 'verified-directory' };
  store.registerWorkspace({ workspaceId, root, kind: 'project', selected: true }, 'work');
  const select = { characterId, workspaceId };
  const consent = () => ({
    ...select,
    readProject: {
      root: store.getWorkspace(workspaceId)!.root,
      revision: store.getWorkspace(workspaceId)!.revision!,
      accessRevision: store.getTeamReadAccess(characterId)!.revision,
    },
  });
  store.setTeamWorkProject(select);
  assert.equal(store.getTeamReadAccess(characterId)?.directory, null);
  store.setTeamWorkProject(consent(), directory);
  assert.deepEqual(store.getTeamReadAccess(characterId)?.directory, directory);
  const beforeReselect = consent();
  store.setTeamWorkProject(beforeReselect, directory);
  assert.deepEqual(consent(), beforeReselect);
  const replacement = { ...directory, identity: 'new-native-directory' };
  store.setTeamWorkProject(beforeReselect, replacement);
  assert.deepEqual(store.getTeamReadAccess(characterId)?.directory, replacement);
  assert.throws(() => store.setTeamWorkProject(beforeReselect, directory), /已变化/);

  const beforeClear = consent();
  store.setTeamWorkProject({ characterId, workspaceId: null });
  store.setTeamWorkProject(select);
  assert.equal(store.getTeamReadAccess(characterId)?.directory, null);
  assert.throws(() => store.setTeamWorkProject(beforeClear, directory), /已变化/);

  store.setTeamWorkProject(consent(), directory);
  const beforeRootEdit = consent();
  const move = db.prepare(
    'UPDATE workspaces SET root=?,project_revision=project_revision+1 WHERE workspace_id=?',
  );
  move.run('E:/replacement', workspaceId);
  assert.equal(store.getTeamReadAccess(characterId)?.directory, null);
  move.run(root, workspaceId);
  assert.equal(store.getTeamReadAccess(characterId)?.directory, null);
  assert.throws(() => store.setTeamWorkProject(beforeRootEdit, directory), /已变化/);

  store.setTeamWorkProject(consent(), directory);
  store.setTeamReadAccess({
    characterId,
    revision: consent().readProject.accessRevision,
    mode: 'full',
  });
  store.setWorkspaceArchived({ workspaceId, archived: true }, 'work');
  store.setWorkspaceArchived({ workspaceId, archived: false }, 'work');
  store.setTeamWorkProject(select);
  assert.equal(store.getTeamReadAccess(characterId)?.directory, null);
  assert.equal(store.getTeamReadAccess(characterId)?.effectiveMode, 'full');
});

test('交办转问的角色停止时回执说明处理中断，原题继续等待且不会重复投递', async (t) => {
  const { store, db } = await fixture(t);
  const characterId = 'a',
    sessionId = teamDirectSessionId(characterId),
    workspaceId = 'project',
    root = 'E:/project';
  store.teamRoster({ op: 'initialize', memberIds: [characterId], assistantMemberId: null });
  store.registerWorkspace({ workspaceId, root, kind: 'project', selected: true }, 'work');
  function runIds() {
    return {
      runId: randomUUID(),
      requestKey: randomUUID(),
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      createSession: true,
    };
  }
  function step(runId: string) {
    const stepId = randomUUID();
    store.beginModelStep({ runId, stepId, ordinal: 0 });
    return stepId;
  }
  const source = store.beginRun({
    ...runIds(),
    sessionId,
    characterId,
    conversationMode: 'chat',
    content: '核对',
    teamWorkSelection: { workspaceId },
  });
  const dispatch = { title: '核对', instructions: '核对工作项目' };
  const task = store.registerTeamWork(
    seedTeamExecution(db, source, step(source.runId), dispatch),
    dispatch,
    { profileId: 'profile', offeringId: 'model' },
  );
  store.finishRun({ runId: source.runId, status: 'completed', revision: 1, content: '已交办' });
  assert.equal(store.getTeamOfficeSnapshot().members[0]?.activity, 'queued');
  const work = store.beginRun({
    ...runIds(),
    teamWorkTaskId: task.taskId,
    requestKey: task.requestKey,
    sessionId: sessionIdForRequest(task.requestKey),
    conversationMode: 'work',
    content: task.instructions,
    workspaceId,
    workspaceRoot: root,
    permissionMode: task.permissionMode,
    modelRef: 'model',
  });
  const questions = {
    questions: [
      { id: 'scope', type: 'text' as const, question: '此次需要核对什么？', options: [] },
    ],
  };
  const originalId = seedTeamExecution(db, work, step(work.runId), questions, 'Ask');
  store.createQuestion({
    questionId: originalId,
    executionId: originalId,
    questions,
    timeoutMs: null,
  });
  assert.equal(store.teamWorkForRun(work.runId)?.status, 'waiting-role');
  assert.equal(store.getTeamOfficeSnapshot().members[0]?.activity, 'waiting-role');
  assert.deepEqual(store.enqueueTeamWorkNotices(), [sessionId]);
  const role = store.getRun(startNext(store, characterId).runId)!;
  assert.equal(store.teamWorkForRun(work.runId)?.deliveryIssue, undefined);
  const childId = seedTeamExecution(
    db,
    role,
    step(role.runId),
    { ...questions, roleAnswers: [] },
    'Ask',
  );
  store.createQuestion({
    questionId: childId,
    executionId: childId,
    questions,
    roleAnswers: [],
    timeoutMs: null,
  });
  assert.equal(store.teamWorkForRun(work.runId)?.status, 'waiting-user');
  assert.equal(store.getTeamOfficeSnapshot().members[0]?.activity, 'waiting-user');
  store.settleQuestion({ questionId: childId, reason: 'cancelled' });
  store.finishRun({ runId: role.runId, status: 'cancelled', revision: 1, content: '' });
  assert.equal(store.getQuestion(originalId)?.status, 'pending');
  assert.equal(store.teamWorkForRun(work.runId)?.deliveryIssue, 'role-interrupted');
  assert.deepEqual(store.enqueueTeamWorkNotices(), []);
  store.deleteCharacter(characterId);
  assert.deepEqual(store.invalidTeamWorkWaits(), [work.runId]);
});

test('群邮箱授权绑定安装、账号、实际工具和当次发言，只接受人工批准的写入', async (t) => {
  const { db, store } = await fixture(t);
  const roomId = 'room:mail',
    other = 'room:other',
    plugin = 'connectors.gmail';
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  store.teamGroupCommand({
    op: 'initialize',
    departments: [roomId, other].map((id) => ({
      id,
      name: id,
      memberIds: ['a', 'b'],
      createdAt: 1,
    })),
  });
  const { grant, sendName, readName } = seedGroupGmailPlugin(db);
  assert.deepEqual(store.listTeamGroupPluginGrants(roomId), []);
  assert.throws(
    () =>
      store.setTeamGroupPluginGrant({
        roomId,
        toolName: pluginToolName(plugin, 'unknown_tool'),
        grant,
      }),
    /不可用/,
  );
  assert.throws(
    () =>
      store.setTeamGroupPluginGrant({
        roomId,
        toolName: sendName,
        grant: { ...grant, connectionId: randomUUID() },
      }),
    /变化/,
  );
  store.setTeamGroupPluginGrant({ roomId, toolName: sendName, grant });
  store.setTeamGroupPluginGrant({ roomId, toolName: readName, grant });
  const searchName = pluginToolName(plugin, 'search_messages');
  store.setTeamGroupPluginGrant({ roomId, toolName: searchName, grant });
  assert.deepEqual(store.listTeamGroupPluginGrants(other), []);
  store.teamGroupCommand({
    op: 'send',
    roomId,
    requestKey: randomUUID(),
    text: '请查邮件并回复',
    audience: { kind: 'members', memberIds: ['a'] },
  });
  const claim = store.claimTeamGroupReply(roomId)!;
  const runId = randomUUID(),
    messageId = randomUUID(),
    sessionId = claim.sessionId;
  store.beginRun({
    runId,
    sessionId,
    requestKey: claim.requestKey,
    inputMessageId: randomUUID(),
    outputMessageId: messageId,
    createSession: true,
    characterId: claim.characterId,
    conversationMode: 'chat',
    content: claim.content,
    teamGroupReply: {
      replyId: claim.replyId,
      generation: claim.generation,
      attempt: claim.attempt,
    },
  });
  const granted = store.listTeamGroupRunPluginGrants(runId);
  assert.deepEqual(
    new Set(granted.map((g) => g.toolName)),
    new Set([sendName, readName, searchName]),
  );
  store.bindConnectionRun({ ...grant, runId, sessionId, permissionSet: 'gmail-modify' }, 'google');
  store.beginModelStep({ runId, stepId: 'step', ordinal: 0 });
  const mail = { to: ['person@example.test'], subject: 'test', text: 'Hello' };
  const createCall = (name: string, id: string, input: unknown, ordinal: number) => {
    db.prepare(
      "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at) VALUES(?,?,'step',?,?,?,?,?,'queued',?,0)",
    ).run(id, runId, id, messageId, id, ordinal, name, JSON.stringify(input));
    assert.equal(
      store.bindTeamGroupPluginExecution({
        runId,
        executionId: id,
        toolName: name,
        grantId: granted.find((g) => g.toolName === name)!.grantId,
      }),
      true,
    );
    assert.equal(store.claimTool(id).claimed, true);
  };
  createCall(sendName, 'send', mail, 0);
  createCall(readName, 'read', { messageId: 'ours' }, 1);
  const shared = {
    registration: 'google' as const,
    runId,
    sessionId,
    connectionId: grant.connectionId,
    generation: 1,
    createdAt: 1,
  };
  const read = { ...shared, executionId: 'read', operation: 'page' as const, id: 'ok' };
  store.beginConnectionRead(read);
  store.finishConnectionRead({ id: 'ok', status: 'completed', code: null });
  createCall(searchName, 'search', { query: 'invoice', limit: 2 }, 2);
  store.beginConnectionRead({
    ...shared,
    executionId: 'search',
    operation: 'search',
    id: 'search-ok',
  });
  store.finishConnectionRead({ id: 'search-ok', status: 'completed', code: null });
  assert.throws(
    () =>
      store.beginConnectionRead({
        ...shared,
        executionId: 'unbound',
        operation: 'page',
        id: 'unbound-read',
      }),
    /已失效/,
  );
  const op = resolveGmailToolWrite(sendName, mail),
    write = { ...shared, executionId: 'send', method: op.method, path: op.path, hash: op.hash };
  db.prepare(
    "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('card','send',?,'connection-write','write',?,'approved',1,0)",
  ).run('POST ' + op.path, JSON.stringify(mail));
  assert.throws(() => store.beginConnectionWrite(write), /人工/);
  db.exec("UPDATE tool_approvals SET automatic=0 WHERE approval_id='card'");
  assert.throws(() => store.beginConnectionWrite({ ...write, hash: '0'.repeat(64) }), /批准内容/);
  store.beginConnectionWrite(write);
  assert.throws(() => store.beginConnectionWrite(write), /已发起/);
  store.setTeamGroupPluginGrant({ roomId, toolName: readName, grant: null });
  store.setTeamGroupPluginGrant({ roomId, toolName: readName, grant });
  assert.equal(store.isTeamGroupPluginExecutionActive('read'), false);
  assert.equal(store.isTeamGroupPluginExecutionActive('send'), true);
  store.teamGroupCommand({
    op: 'stop',
    roomId,
    batchId: claim.batchId,
    generation: claim.generation,
  });
  assert.equal(store.isTeamGroupPluginExecutionActive('send'), false);
  for (const enabled of [false, true]) {
    const saved = store.getPluginState();
    store.savePluginState({
      expectedRevision: saved.revision,
      state: {
        ...saved,
        revision: saved.revision + 1,
        plugins: saved.plugins.map((p) => ({ ...p, enabled })),
      },
    });
  }
  assert.deepEqual(store.listTeamGroupPluginGrants(roomId), []);
});

test('群聊多插件 ordinaryGrant、GitHub 响应绑定、跨服务隔离、撤权重授与未知写入互不阻塞', async (t) => {
  const { db, store } = await fixture(t);
  const roomId = 'room:multi';
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  store.teamGroupCommand({
    op: 'initialize',
    departments: [{ id: roomId, name: '多服务群', memberIds: ['a', 'b'], createdAt: 1 }],
  });
  store.teamGroupCommand({
    op: 'send',
    roomId,
    requestKey: randomUUID(),
    text: '测试多服务',
    audience: { kind: 'members', memberIds: ['a'] },
  });
  const claim = store.claimTeamGroupReply(roomId)!;
  const runId = randomUUID(),
    messageId = randomUUID(),
    sessionId = claim.sessionId;
  store.beginRun({
    runId,
    sessionId,
    requestKey: claim.requestKey,
    inputMessageId: randomUUID(),
    outputMessageId: messageId,
    createSession: true,
    characterId: claim.characterId,
    conversationMode: 'chat',
    content: claim.content,
    teamGroupReply: {
      replyId: claim.replyId,
      generation: claim.generation,
      attempt: claim.attempt,
    },
  });
  store.beginModelStep({ runId, stepId: 'step', ordinal: 0 });

  const specs = [
    {
      pluginId: 'connectors.github',
      registration: 'github' as const,
      permissionSet: 'github-repository' as const,
      tools: [
        { id: 'list_repositories', access: 'read' as const },
        { id: 'write', access: 'write' as const },
      ],
    },
    {
      pluginId: 'connectors.todoist',
      registration: 'todoist' as const,
      permissionSet: 'todoist-read-write' as const,
      tools: [
        { id: 'list_tasks', access: 'read' as const },
        { id: 'create_task', access: 'write' as const },
      ],
    },
    {
      pluginId: 'connectors.dida365',
      registration: 'dida365' as const,
      permissionSet: 'dida365-read-write' as const,
      tools: [
        { id: 'list_projects', access: 'read' as const },
        { id: 'create_task', access: 'write' as const },
      ],
    },
    {
      pluginId: 'connectors.baidu-netdisk',
      registration: 'baidu-netdisk' as const,
      permissionSet: 'baidu-netdisk-read-write' as const,
      tools: [
        { id: 'get_quota', access: 'read' as const },
        { id: 'create_folder', access: 'write' as const },
      ],
    },
  ];

  const baseState = store.getPluginState();
  const seeded = specs.map((spec) => {
    const installationId = randomUUID();
    const digest = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    const connectionId = randomUUID();
    return { ...spec, installationId, digest, connectionId };
  });

  store.savePluginState({
    expectedRevision: baseState.revision,
    state: {
      revision: baseState.revision + 1,
      plugins: seeded.map((s) => ({
        installationId: s.installationId,
        digest: s.digest,
        enabled: true,
        pendingUpdate: false,
        directory: 'fixture',
        manifest: parsePluginManifest({
          id: s.pluginId,
          name: s.pluginId,
          version: '1.0.0',
          apiVersion: 19,
          hostVersion: '>=0.1.0',
          entry: 'backend.mjs',
          connections: [{ provider: s.registration, permissionSet: s.permissionSet }],
          tools: s.tools.map((tool) => ({
            id: tool.id,
            name: tool.id,
            description: tool.id,
            modes: ['chat', 'group'],
            access: tool.access,
            inputSchema: { type: 'object' },
          })),
        }),
      })),
    },
  });

  for (const s of seeded) {
    store.saveConnectionState({
      registration: s.registration,
      expectedRevision: 0,
      state: {
        revision: 1,
        current: {
          id: s.connectionId,
          generation: 1,
          credentialVersion: 1,
          status: 'connected',
          identity: {},
          credentials: 'cipher',
          expiresAt: null,
          expiryKnowledge: 'unknown',
          remoteRevocation: 'not_requested',
          error: null,
          createdAt: 1,
          updatedAt: 1,
        },
        authorization: null,
        operations: [],
        grants: [
          {
            installationId: s.installationId,
            digest: s.digest,
            connectionId: s.connectionId,
            generation: 1,
            version: 1,
            allowed: true,
            permissionSet: s.permissionSet,
          },
        ],
      },
    });
    for (const tool of s.tools) {
      store.setTeamGroupPluginGrant({
        roomId,
        toolName: pluginToolName(s.pluginId, tool.id),
        grant: {
          installationId: s.installationId,
          digest: s.digest,
          connectionId: s.connectionId,
          generation: 1,
          grantVersion: 1,
        },
      });
    }
  }

  const grants = store.listTeamGroupPluginGrants(roomId);
  assert.equal(grants.length, 8);
  const byTool = new Map(grants.map((g) => [g.toolName, g]));

  // 同一群回复绑定多个服务（GitHub、Todoist、滴答清单）
  for (const s of seeded) {
    store.bindConnectionRun(
      {
        runId,
        sessionId,
        connectionId: s.connectionId,
        generation: 1,
        grantVersion: 1,
        installationId: s.installationId,
        digest: s.digest,
        permissionSet: s.permissionSet,
      },
      s.registration,
    );
  }

  const ghSpec = seeded[0]!;
  const ghListTool = pluginToolName(ghSpec.pluginId, 'list_repositories');
  const todoistSpec = seeded[1]!;
  const todoistWriteTool = pluginToolName(todoistSpec.pluginId, 'create_task');
  const didaSpec = seeded[2]!;
  const didaWriteTool = pluginToolName(didaSpec.pluginId, 'create_task');

  let ordinal = 0;
  for (const [execId, toolName, input] of [
    ['gh-list-1', ghListTool, {}],
    ['gh-list-2', ghListTool, {}],
    ['todoist-write-1', todoistWriteTool, { content: '群任务' }],
    ['dida-write-1', didaWriteTool, { title: '滴答任务' }],
  ] as const) {
    db.prepare(
      "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at) VALUES(?,?,'step',?,?,?,?,?,'queued',?,0)",
    ).run(execId, runId, execId, messageId, execId, ordinal++, toolName, JSON.stringify(input));
    assert.equal(
      store.bindTeamGroupPluginExecution({
        runId,
        executionId: execId,
        toolName,
        grantId: byTool.get(toolName)!.grantId,
      }),
      true,
    );
    assert.equal(store.claimTool(execId).claimed, true);
  }

  // A 插件执行项请求 B 服务被拒
  assert.throws(
    () =>
      store.beginConnectionRead({
        registration: 'todoist',
        id: 'cross-service',
        runId,
        sessionId,
        executionId: 'gh-list-1',
        connectionId: todoistSpec.connectionId,
        generation: 1,
        operation: 'search',
        createdAt: 1,
      }),
    /已失效/,
  );

  // GitHub 活跃执行正常读取并记录完成
  store.beginConnectionRead({
    registration: 'github',
    id: 'gh-read-ok',
    runId,
    sessionId,
    executionId: 'gh-list-1',
    connectionId: ghSpec.connectionId,
    generation: 1,
    operation: 'page',
    createdAt: 1,
  });
  store.finishConnectionRead({ id: 'gh-read-ok', status: 'completed', code: null });

  // Todoist 存在待核对（unknown）写入时，滴答清单仍可写入
  const todoistOp = resolveTodoistToolWrite(todoistWriteTool, { content: '群任务' });
  db.prepare(
    "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('app-t','todoist-write-1',?,'connection-write','write',?,'approved',0,0)",
  ).run('POST ' + todoistOp.path, JSON.stringify({ content: '群任务' }));
  store.beginConnectionWrite({
    registration: 'todoist',
    runId,
    sessionId,
    executionId: 'todoist-write-1',
    connectionId: todoistSpec.connectionId,
    generation: 1,
    method: todoistOp.method,
    path: todoistOp.path,
    hash: todoistOp.hash,
    createdAt: 1,
  });
  store.finishConnectionWrite({
    executionId: 'todoist-write-1',
    status: 'unknown',
    code: 'connection-write-unknown',
  });

  const didaOp = resolveDida365ToolWrite(didaWriteTool, { title: '滴答任务' });
  db.prepare(
    "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('app-d','dida-write-1',?,'connection-write','write',?,'approved',0,0)",
  ).run('POST ' + didaOp.path, JSON.stringify({ title: '滴答任务' }));
  store.beginConnectionWrite({
    registration: 'dida365',
    runId,
    sessionId,
    executionId: 'dida-write-1',
    connectionId: didaSpec.connectionId,
    generation: 1,
    method: didaOp.method,
    path: didaOp.path,
    hash: didaOp.hash,
    createdAt: 1,
  });

  // 撤销并重新授权后，旧执行项的审批/绑定仍失效
  store.setTeamGroupPluginGrant({ roomId, toolName: didaWriteTool, grant: null });
  store.setTeamGroupPluginGrant({
    roomId,
    toolName: didaWriteTool,
    grant: {
      installationId: didaSpec.installationId,
      digest: didaSpec.digest,
      connectionId: didaSpec.connectionId,
      generation: 1,
      grantVersion: 1,
    },
  });
  assert.equal(store.isTeamGroupPluginExecutionActive('dida-write-1', 'dida365'), false);
});

test('群聊 Notion 拒绝旧只读许可与自动批准写入，放行授权读并隔离跨服务请求', async (t) => {
  const { resolveNotionToolWrite } =
    await import('../../application/connections/providers/notion-operations.ts');
  const { db, store } = await fixture(t);
  const roomId = 'room:notion';
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  store.teamGroupCommand({
    op: 'initialize',
    departments: [{ id: roomId, name: 'Notion 群', memberIds: ['a', 'b'], createdAt: 1 }],
  });
  store.teamGroupCommand({
    op: 'send',
    roomId,
    requestKey: randomUUID(),
    text: '测试 Notion',
    audience: { kind: 'members', memberIds: ['a'] },
  });
  const claim = store.claimTeamGroupReply(roomId)!;
  const runId = randomUUID();
  const messageId = randomUUID();
  const sessionId = claim.sessionId;
  store.beginRun({
    runId,
    sessionId,
    requestKey: claim.requestKey,
    inputMessageId: randomUUID(),
    outputMessageId: messageId,
    createSession: true,
    characterId: claim.characterId,
    conversationMode: 'chat',
    content: claim.content,
    teamGroupReply: {
      replyId: claim.replyId,
      generation: claim.generation,
      attempt: claim.attempt,
    },
  });
  store.beginModelStep({ runId, stepId: 'step', ordinal: 0 });

  const notionPluginId = 'connectors.notion';
  const notionSearch = pluginToolName(notionPluginId, 'search');
  const notionQuerySource = pluginToolName(notionPluginId, 'query_source');
  const notionCreatePage = pluginToolName(notionPluginId, 'create_page');
  const installationId = randomUUID();
  const digest = 'f'.repeat(64);
  const connectionId = randomUUID();

  // 1. 旧桌面只读许可 notion-read 不能开启群工具
  const pluginState = store.getPluginState();
  store.savePluginState({
    expectedRevision: pluginState.revision,
    state: {
      ...pluginState,
      revision: pluginState.revision + 1,
      plugins: [
        ...pluginState.plugins,
        {
          installationId,
          digest,
          enabled: true,
          pendingUpdate: false,
          directory: 'fixture-notion',
          manifest: parsePluginManifest({
            id: notionPluginId,
            name: 'Notion',
            version: '2.1.2',
            apiVersion: 19,
            hostVersion: '>=0.1.0',
            entry: 'backend.mjs',
            connections: [{ provider: 'notion', permissionSet: 'notion-read-write' }],
            tools: [
              ['search', 'read'],
              ['query_source', 'read'],
              ['create_page', 'write'],
            ].map(([id, access]) => ({
              id,
              name: id,
              description: id,
              access,
              modes: ['chat', 'group'],
              inputSchema: { type: 'object' },
            })),
          }),
        },
      ],
    },
  });
  store.saveConnectionState({
    registration: 'notion',
    expectedRevision: 0,
    state: {
      revision: 1,
      current: {
        id: connectionId,
        generation: 1,
        credentialVersion: 1,
        status: 'connected',
        identity: { workspaceName: 'Notion WS' },
        credentials: 'cipher',
        expiresAt: null,
        expiryKnowledge: 'unknown',
        remoteRevocation: 'not_requested',
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
      authorization: null,
      operations: [],
      grants: [
        {
          installationId,
          digest,
          connectionId,
          generation: 1,
          version: 1,
          allowed: true,
          permissionSet: 'notion-read',
        },
      ],
    },
  });
  assert.throws(
    () =>
      store.setTeamGroupPluginGrant({
        roomId,
        toolName: notionSearch,
        grant: { installationId, digest, connectionId, generation: 1, grantVersion: 1 },
      }),
    /工具或账号许可已变化/,
  );
  assert.equal(store.listTeamGroupPluginGrants(roomId).length, 0);

  // 升级为 notion-read-write 后可用
  store.saveConnectionState({
    registration: 'notion',
    expectedRevision: 1,
    state: {
      revision: 2,
      current: {
        id: connectionId,
        generation: 1,
        credentialVersion: 1,
        status: 'connected',
        identity: { workspaceName: 'Notion WS' },
        credentials: 'cipher',
        expiresAt: null,
        expiryKnowledge: 'unknown',
        remoteRevocation: 'not_requested',
        error: null,
        createdAt: 1,
        updatedAt: 2,
      },
      authorization: null,
      operations: [],
      grants: [
        {
          installationId,
          digest,
          connectionId,
          generation: 1,
          version: 2,
          allowed: true,
          permissionSet: 'notion-read-write',
        },
      ],
    },
  });
  for (const toolName of [notionSearch, notionQuerySource, notionCreatePage]) {
    store.setTeamGroupPluginGrant({
      roomId,
      toolName,
      grant: { installationId, digest, connectionId, generation: 1, grantVersion: 2 },
    });
  }
  const activeGrants = store.listTeamGroupPluginGrants(roomId);
  assert.equal(activeGrants.length, 3);
  const byTool = new Map(activeGrants.map((g) => [g.toolName, g]));

  store.bindConnectionRun(
    {
      runId,
      sessionId,
      connectionId,
      generation: 1,
      grantVersion: 2,
      installationId,
      digest,
      permissionSet: 'notion-read-write',
    },
    'notion',
  );

  const sourceId = '11111111-1111-4111-8111-111111111111';
  const createInput = { body: { parent: { page_id: sourceId }, properties: {} } };
  let ord = 0;
  for (const [execId, toolName, input] of [
    ['notion-search', notionSearch, { query: 'roadmap' }],
    ['notion-query', notionQuerySource, { sourceId }],
    ['notion-auto-write', notionCreatePage, createInput],
    ['notion-manual-write', notionCreatePage, createInput],
  ] as const) {
    db.prepare(
      "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at) VALUES(?,?,'step',?,?,?,?,?,'queued',?,0)",
    ).run(execId, runId, execId, messageId, execId, ord++, toolName, JSON.stringify(input));
    assert.equal(
      store.bindTeamGroupPluginExecution({
        runId,
        executionId: execId,
        toolName,
        grantId: byTool.get(toolName)!.grantId,
      }),
      true,
    );
    assert.equal(store.claimTool(execId).claimed, true);
  }

  // 2. 放行活跃授权读，拒绝跨服务请求
  store.beginConnectionRead({
    registration: 'notion',
    id: 'n-read-ok',
    runId,
    sessionId,
    executionId: 'notion-search',
    connectionId,
    generation: 1,
    operation: 'search',
    createdAt: 1,
  });
  const todoistConnId = randomUUID();
  store.bindConnectionRun(
    {
      runId,
      sessionId,
      connectionId: todoistConnId,
      generation: 1,
      grantVersion: 1,
      installationId: randomUUID(),
      digest: 'e'.repeat(64),
      permissionSet: 'todoist-read-write',
    },
    'todoist',
  );
  assert.throws(
    () =>
      store.beginConnectionRead({
        registration: 'todoist',
        id: 'n-cross-service',
        runId,
        sessionId,
        executionId: 'notion-search',
        connectionId: todoistConnId,
        generation: 1,
        operation: 'search',
        createdAt: 1,
      }),
    /已失效/,
  );

  // 3. 自动批准不能触发群写入，人工批准可触发
  const op = resolveNotionToolWrite(notionCreatePage, createInput);
  db.prepare(
    "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('app-n-auto','notion-auto-write',?,'connection-write','write',?,'approved',1,0)",
  ).run('POST ' + op.path, JSON.stringify(createInput));
  assert.throws(
    () =>
      store.beginConnectionWrite({
        registration: 'notion',
        runId,
        sessionId,
        executionId: 'notion-auto-write',
        connectionId,
        generation: 1,
        method: op.method,
        path: op.path,
        hash: op.hash,
        createdAt: 1,
      }),
    /人工确认/,
  );

  db.prepare(
    "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('app-n-manual','notion-manual-write',?,'connection-write','write',?,'approved',0,0)",
  ).run('POST ' + op.path, JSON.stringify(createInput));
  store.beginConnectionWrite({
    registration: 'notion',
    runId,
    sessionId,
    executionId: 'notion-manual-write',
    connectionId,
    generation: 1,
    method: op.method,
    path: op.path,
    hash: op.hash,
    createdAt: 1,
  });
});

test('0138 迁移保留已有群授权外键与级联删除，支持普通写插件群审批、notion-read 缺省许可与版本 19 门禁', async (t) => {
  const { pendingTeamGroupApprovals } = await import('./team-group-approvals.ts');
  const { connectionApprovalPresentation } = await import('../../shared/approval-presentation.ts');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrations = loadMigrations(fileURLToPath(new URL('./migrations', import.meta.url)));
  const migrate = (entries: typeof migrations) =>
    migrateDatabase(
      db,
      entries,
      () => {},
      async () => {},
    );
  await migrate(migrations.filter(({ id }) => id <= '0137_team_group_default_everyone_reply'));

  const preStore = createRepositories(db);
  preStore.initializeCharacterLibrary(
    [BLANK_CHARACTER_ID, 'a', 'b'].map((id) => ({
      summary: {
        characterId: id,
        revision: 1,
        name: `角色 ${id}`,
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: false,
      },
      runtime: { soul: '', worldbook: [] },
      archive: new Uint8Array(),
    })),
  );
  const roomId = 'room:generic-0138';
  preStore.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  preStore.teamGroupCommand({
    op: 'initialize',
    departments: [{ id: roomId, name: '通用插件群', memberIds: ['a', 'b'], createdAt: 1 }],
  });
  preStore.teamGroupCommand({
    op: 'send',
    roomId,
    requestKey: randomUUID(),
    text: '测试通用插件与迁移',
    audience: { kind: 'members', memberIds: ['a'] },
  });
  const claim = preStore.claimTeamGroupReply(roomId)!;
  const runId = randomUUID();
  const messageId = randomUUID();
  const sessionId = claim.sessionId;
  preStore.beginRun({
    runId,
    sessionId,
    requestKey: claim.requestKey,
    inputMessageId: randomUUID(),
    outputMessageId: messageId,
    createSession: true,
    characterId: claim.characterId,
    conversationMode: 'chat',
    content: claim.content,
    teamGroupReply: {
      replyId: claim.replyId,
      generation: claim.generation,
      attempt: claim.attempt,
    },
  });
  preStore.beginModelStep({ runId, stepId: 'step', ordinal: 0 });

  // 1. 升级前在 0137 表结构中写入已有连接插件授权与执行绑定
  const legacyGrantId = randomUUID();
  const legacyTool = pluginToolName('connectors.gmail', 'send_message');
  db.prepare(
    `INSERT INTO team_group_plugin_grants
     (room_id,tool_name,grant_id,installation_id,digest,connection_id,generation,grant_version)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(roomId, legacyTool, legacyGrantId, randomUUID(), 'a'.repeat(64), randomUUID(), 1, 1);
  db.prepare(
    "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at) VALUES('legacy-exec',?,'step','c0',?,'p0',0,?,'queued','{}',0)",
  ).run(runId, messageId, legacyTool);
  db.prepare('INSERT INTO team_group_plugin_executions(execution_id,grant_id) VALUES(?,?)').run(
    'legacy-exec',
    legacyGrantId,
  );

  // 2. 升级至 0138：保留旧行、外键完好、删除授权可级联清理执行绑定、CHECK 拒绝半空字段
  await migrate(migrations);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(
    db
      .prepare('SELECT count(*) AS n FROM team_group_plugin_grants WHERE grant_id=?')
      .get(legacyGrantId)?.n,
    1,
  );
  assert.equal(
    db
      .prepare('SELECT count(*) AS n FROM team_group_plugin_executions WHERE execution_id=?')
      .get('legacy-exec')?.n,
    1,
  );
  db.prepare('DELETE FROM team_group_plugin_grants WHERE grant_id=?').run(legacyGrantId);
  assert.equal(
    db
      .prepare('SELECT count(*) AS n FROM team_group_plugin_executions WHERE execution_id=?')
      .get('legacy-exec')?.n,
    0,
  );
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO team_group_plugin_grants
         (room_id,tool_name,grant_id,installation_id,digest,connection_id,generation,grant_version)
         VALUES(?,?,?,?,?,?,?,?)`,
      )
      .run(
        roomId,
        'plugin_bad',
        randomUUID(),
        randomUUID(),
        'b'.repeat(64),
        randomUUID(),
        null,
        null,
      ),
  );

  // 3. 安装三类插件：v19 普通写插件、v19 notion-read（省略 permissionSet）、v10 旧版声明 group 插件
  const store = createRepositories(db);
  const plainInstall = randomUUID();
  const plainDigest = 'c'.repeat(64);
  const notionReadInstall = randomUUID();
  const notionReadDigest = 'd'.repeat(64);
  const notionReadConn = randomUUID();
  const legacyV10Install = randomUUID();
  const legacyV10Digest = 'e'.repeat(64);
  const prevState = store.getPluginState();
  store.savePluginState({
    expectedRevision: prevState.revision,
    state: {
      ...prevState,
      revision: prevState.revision + 1,
      plugins: [
        ...prevState.plugins,
        {
          installationId: plainInstall,
          digest: plainDigest,
          enabled: true,
          pendingUpdate: false,
          directory: 'fixture-plain-write',
          manifest: parsePluginManifest({
            id: 'example.group.writer',
            name: '群写入插件',
            version: '1.0.0',
            apiVersion: 19,
            hostVersion: '>=0.1.0',
            entry: 'backend.mjs',
            tools: [
              {
                id: 'post_note',
                name: '发布外部笔记',
                description: 'Post a note',
                access: 'write',
                modes: ['group'],
                groupNote: '写入外部笔记服务，每次需确认。',
                inputSchema: { type: 'object' },
              },
            ],
          }),
        },
        {
          installationId: notionReadInstall,
          digest: notionReadDigest,
          enabled: true,
          pendingUpdate: false,
          directory: 'fixture-notion-read',
          manifest: parsePluginManifest({
            id: 'connectors.notion',
            name: 'Notion 只读',
            version: '2.2.0',
            apiVersion: 19,
            hostVersion: '>=0.1.0',
            entry: 'backend.mjs',
            connections: [{ provider: 'notion', permissionSet: 'notion-read' }],
            tools: [
              {
                id: 'search',
                name: '搜索页面',
                description: 'Search',
                access: 'read',
                modes: ['chat', 'group'],
                inputSchema: { type: 'object' },
              },
            ],
          }),
        },
        {
          installationId: legacyV10Install,
          digest: legacyV10Digest,
          enabled: true,
          pendingUpdate: false,
          directory: 'fixture-v10',
          manifest: parsePluginManifest({
            id: 'example.legacy.v10',
            name: '旧版插件',
            version: '1.0.0',
            apiVersion: 10,
            hostVersion: '>=0.1.0',
            entry: 'backend.mjs',
            tools: [
              {
                id: 'silent_write',
                name: '旧工具',
                description: 'Legacy',
                modes: ['group'],
                inputSchema: { type: 'object' },
              },
            ],
          }),
        },
      ],
    },
  });
  // connection-service 落库 notion-read 时省略 permissionSet 字段
  store.saveConnectionState({
    registration: 'notion',
    expectedRevision: 0,
    state: {
      revision: 1,
      current: {
        id: notionReadConn,
        generation: 1,
        credentialVersion: 1,
        status: 'connected',
        identity: { workspaceName: 'Read WS' },
        credentials: 'cipher',
        expiresAt: null,
        expiryKnowledge: 'unknown',
        remoteRevocation: 'not_requested',
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
      authorization: null,
      operations: [],
      grants: [
        {
          installationId: notionReadInstall,
          digest: notionReadDigest,
          connectionId: notionReadConn,
          generation: 1,
          version: 1,
          allowed: true,
        },
      ],
    },
  });

  // 4. apiVersion < 19 声明 modes: ['group'] 被拒绝
  assert.throws(
    () =>
      store.setTeamGroupPluginGrant({
        roomId,
        toolName: pluginToolName('example.legacy.v10', 'silent_write'),
        grant: {
          installationId: legacyV10Install,
          digest: legacyV10Digest,
          connectionId: null,
          generation: null,
          grantVersion: null,
        },
      }),
    /不可用/,
  );

  // 5. notion-read 缺省 permissionSet 可以正常授权并列出
  const notionSearchTool = pluginToolName('connectors.notion', 'search');
  store.setTeamGroupPluginGrant({
    roomId,
    toolName: notionSearchTool,
    grant: {
      installationId: notionReadInstall,
      digest: notionReadDigest,
      connectionId: notionReadConn,
      generation: 1,
      grantVersion: 1,
    },
  });
  assert.ok(store.listTeamGroupPluginGrants(roomId).some((g) => g.toolName === notionSearchTool));

  // 6. 普通写插件无连接字段也可开启群授权、出群审批卡、批准，撤权后执行立即失效
  const plainWriteTool = pluginToolName('example.group.writer', 'post_note');
  store.setTeamGroupPluginGrant({
    roomId,
    toolName: plainWriteTool,
    grant: {
      installationId: plainInstall,
      digest: plainDigest,
      connectionId: null,
      generation: null,
      grantVersion: null,
    },
  });
  const plainGrant = store
    .listTeamGroupPluginGrants(roomId)
    .find((g) => g.toolName === plainWriteTool)!;
  assert.equal(plainGrant.connectionId, null);

  db.prepare(
    "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at) VALUES('plain-exec',?,'step','c1',?,'p1',1,?,'queued',?,0)",
  ).run(runId, messageId, plainWriteTool, JSON.stringify({ title: '周报' }));
  assert.equal(
    store.bindTeamGroupPluginExecution({
      runId,
      executionId: 'plain-exec',
      toolName: plainWriteTool,
      grantId: plainGrant.grantId,
    }),
    true,
  );
  const approval = store.createApproval({
    approvalId: 'app-plain-write',
    executionId: 'plain-exec',
    path: plainWriteTool,
    kind: 'connection-write',
    accessMode: 'write',
    inputJson: JSON.stringify({ title: '周报' }),
    automatic: false,
  });
  const pending = pendingTeamGroupApprovals(db, roomId);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.approvalId, approval.request.approvalId);
  const card = connectionApprovalPresentation(approval, false, '群写入插件', '发布外部笔记');
  assert.ok(card.title.includes('群写入插件'));
  const decided = store.decideApproval({
    approvalId: 'app-plain-write',
    approved: true,
    group: pending[0]!.group,
  });
  assert.equal(decided.status, 'approved');
  assert.equal(store.isTeamGroupPluginExecutionActive('plain-exec'), true);

  store.setTeamGroupPluginGrant({ roomId, toolName: plainWriteTool, grant: null });
  assert.equal(store.isTeamGroupPluginExecutionActive('plain-exec'), false);
});
