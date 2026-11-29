import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRepositories } from './repositories.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { sessionIdForRequest } from '../../application/conversations/request-session-id.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { SESSION_INPUT_LIMITS } from '../../shared/contracts/session-inputs.ts';
import type { TeamWorkDispatchInput } from '../../shared/contracts/team-work.ts';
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
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { RunStore } from '../../harness/ports/run-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import {
  teamCanCall,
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

test('旧名册只导入一次，留言在同一事务核实身份、执行意图并去重', async (t) => {
  const { store, db, claim } = await fixture(t);
  const roster = { memberIds: ['a', 'b'], assistantMemberId: null };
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
  assert.throws(blank.deliver);
  assert.equal(store.teamLetterStatus(blank.executionId), null);
  store.teamRoster({ op: 'assistant', assistantMemberId: null });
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
