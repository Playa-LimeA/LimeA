import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { TeamGroupClaim } from '../../application/ports/team-group-store.ts';
import type { SavedGroupScheduleAudience } from '../../shared/contracts/automations.ts';
import type {
  TeamGroupAudience,
  TeamGroupRequest,
  TeamGroupResult,
} from '../../shared/contracts/team-group.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { createRepositories } from './repositories.ts';
import { seedGroupGmailPlugin } from '../../../tests/fixtures/group-gmail-grant.ts';

const mainRoom = 'room:main';
const otherRoom = 'room:other';
const roster = ['a', 'b', 'c', 'd', 'ghost'];
const revision = (id: string) => ({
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
});
const oldDepartment = (id: string, memberIds = roster) => ({
  id,
  name: id,
  createdAt: 5,
  memberIds,
});

function roomResult(result: TeamGroupResult) {
  assert.equal(result.kind, 'room');
  return result.room;
}

function departmentResult(result: TeamGroupResult) {
  assert.equal(result.kind, 'departments');
  return result.departments;
}

async function fixture(t: TestContext, init = true) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrations = loadMigrations(fileURLToPath(new URL('./migrations', import.meta.url)));
  await migrateDatabase(
    db,
    migrations,
    () => {},
    async () => {},
  );
  const store = createRepositories(db);
  store.initializeCharacterLibrary(
    [BLANK_CHARACTER_ID, 'a', 'b', 'c', 'd', 'outside'].map(revision),
  );
  const execute = (request: TeamGroupRequest) => store.teamGroupCommand(request).result;
  const open = (roomId = mainRoom) => roomResult(execute({ op: 'open', roomId }));
  if (init) {
    store.teamRoster({ op: 'initialize', memberIds: roster, assistantMemberId: null });
    execute({
      op: 'initialize',
      departments: [oldDepartment(mainRoom), oldDepartment(otherRoom, ['a'])],
    });
  }
  const send = (
    text: string,
    audience: TeamGroupAudience = { kind: 'none' },
    roomId = mainRoom,
    replyToId?: string,
  ) => {
    const batch = open(roomId).batch;
    return execute({
      op: 'send',
      roomId,
      requestKey: randomUUID(),
      text,
      audience,
      ...(replyToId ? { replyToId } : {}),
      ...(audience.kind === 'none' && batch
        ? { guidanceTarget: { batchId: batch.id, generation: batch.generation } }
        : {}),
    });
  };
  return { db, store, execute, open, send };
}

type Store = Awaited<ReturnType<typeof fixture>>['store'];

function take(store: Store, roomId = mainRoom) {
  const claim = store.claimTeamGroupReply(roomId);
  assert.ok(claim);
  return claim;
}

function inputFor(claim: TeamGroupClaim) {
  const { replyId, attempt, generation } = claim;
  return {
    teamGroupReply: { replyId, attempt, generation },
    sessionId: claim.sessionId,
    requestKey: claim.requestKey,
    runId: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    conversationMode: 'chat' as const,
    characterId: claim.characterId,
    createSession: true,
    content: claim.content,
  };
}

function publish(store: Store, claim: TeamGroupClaim, content: string) {
  const input = inputFor(claim);
  const run = store.beginRun(input);
  assert.equal(store.beginRun({ ...input, runId: randomUUID() }).runId, run.runId);
  return store.finishRun({ runId: run.runId, revision: 1, status: 'completed', content });
}

// Start with a persisted plan: these tests exercise scheduler admission and group recovery.
function dueGroupPlan(
  { db, store }: Awaited<ReturnType<typeof fixture>>,
  audience: SavedGroupScheduleAudience,
) {
  const now = Date.now();
  const plan = store.insertAutomation({
    automationId: randomUUID(),
    title: '同步进度',
    prompt: 'internal-schedule-instruction',
    cronExpr: '0 9 * * *',
    nextRunAt: now,
    now,
    origin: 'chat',
    recurring: true,
    workspaceId: null,
    permissionMode: 'auto',
  });
  db.prepare(
    'UPDATE automations SET owner_character_id=?,group_room_id=?,group_audience=? WHERE automation_id=?',
  ).run('a', mainRoom, JSON.stringify(audience), plan.automationId);
  const [receipt] = store.claimDueAutomations({ now, misfireGraceMs: 60000 });
  assert.ok(receipt);
  return {
    id: plan.automationId,
    history: () => store.listAutomationRuns({ automationId: plan.automationId, limit: 10 }).items,
  };
}

test('群计划等原轮结束后入场，重启及单成员补发均沿用同一触发消息', async (t) => {
  const f = await fixture(t);
  const { store, open, execute, send } = f;
  send('先处理眼前的事', { kind: 'members', memberIds: ['b'] });
  const ordinary = take(store);
  const plan = dueGroupPlan(f, { kind: 'members', memberIds: ['a', 'b'] });
  assert.equal(store.claimTeamGroupReply(otherRoom), null);
  assert.equal(store.claimTeamGroupReply(mainRoom), null);
  assert.equal(open().messages.length, 1);
  publish(store, ordinary, '讨论已完成');
  const first = take(store);
  assert.equal(first.characterId, 'a');
  assert.equal(first.content, 'internal-schedule-instruction');
  assert.equal(first.scheduleMembers, undefined);
  const timeline = open().messages;
  assert.deepEqual(timeline[1]?.schedule, { automationId: plan.id, title: '同步进度' });
  assert.ok(!JSON.stringify(timeline).includes(first.content));
  assert.equal(plan.history()[0]?.groupMessageId, timeline[1]?.id);
  assert.equal(plan.history()[0]?.outcome, 'running');
  publish(store, first, '这里是公开进度');
  store.recoverTeamGroupReplies();
  const batch = open().batch!;
  assert.equal(batch.status, 'paused');
  assert.equal(store.claimTeamGroupReply(mainRoom), null);
  execute({ op: 'continue', roomId: mainRoom, batchId: batch.id, generation: batch.generation });
  const second = take(store);
  assert.equal(second.characterId, 'b');
  assert.ok(second.context.some((line) => line.text === '这里是公开进度'));
  assert.ok(store.failTeamGroupReply({ ...second, errorCode: 'model-unavailable' }));
  assert.equal(plan.history()[0]?.outcome, 'failed');
  execute({ op: 'retry', roomId: mainRoom, replyId: second.replyId, attempt: second.attempt });
  const retry = take(store);
  assert.equal(retry.replyId, second.replyId);
  publish(store, retry, '已补充');
  assert.equal(plan.history().length, 1);
  assert.equal(open().messages.length, 2);
  send('继续聊', { kind: 'members', memberIds: ['c'] }, mainRoom, timeline[1]!.id);
  const next = take(store);
  assert.deepEqual(next.reference, { speaker: 'Scheduled task', text: '同步进度' });
  assert.ok(next.scheduleMembers?.some((member) => member.id === 'a'));
  assert.ok(!JSON.stringify(next.context).includes(first.content));
  assert.ok(next.context.some((line) => line.text === '已补充'));
});

test('群聊只为已发布回复暴露朗读引用，引用指向该成员的输出消息', async (t) => {
  const f = await fixture(t);
  const { store, open, send } = f;
  send('大家好', { kind: 'members', memberIds: ['a', 'b'] });
  const first = take(store);
  assert.equal(open().messages[0]?.replies[0]?.messageId, undefined);
  const input = inputFor(first);
  publish(store, first, '已公开');
  const [reply, other] = open().messages[0]!.replies;
  assert.equal(reply?.sessionId, first.sessionId);
  assert.ok(reply?.messageId);
  assert.equal(store.getMessage(reply.messageId)?.content, '已公开');
  assert.equal(store.getMessage(reply.messageId)?.sessionId, input.sessionId);
  assert.equal(other?.messageId, undefined);
});

test('成员正文失败后仍可共享已执行事实，单槽补发沿用首次快照并单独核对自己旧尝试', async (t) => {
  const { db, store, execute, send } = await fixture(t);
  send('分工', { kind: 'members', memberIds: ['a', 'b'] });
  const a = take(store);
  assert.equal(a.pluginToolsAllowed, true);
  assert.equal(a.earlierTools, undefined);
  const run = store.beginRun(inputFor(a));
  const stepId = randomUUID();
  store.beginModelStep({ runId: run.runId, stepId, ordinal: 0 });
  store.finishModelStep(stepId);
  const plugin = 'plugin_1234567890abcdef_send';
  function put(tool: string, status: string, started: boolean, title?: string) {
    const id = randomUUID();
    const result =
      status === 'succeeded'
        ? JSON.stringify({
            type: 'plugin',
            title,
            pluginId: 'mail',
            toolId: 'send',
            data: 'private-reply',
          })
        : null;
    db.prepare(
      `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,result_json,created_at,started_at,finished_at)
        VALUES (?,?,?,?,?,?,0,?,?,'{"secret":"private-address"}',?,1,?,2)`,
    ).run(
      id,
      run.runId,
      stepId,
      id,
      run.outputMessageId,
      id,
      tool,
      status,
      result,
      started ? 1 : null,
    );
    return id;
  }
  const receipt = put('GroupSchedule', 'unknown', true);
  db.prepare(
    `INSERT INTO team_group_schedule_receipts(execution_id,room_id,message_id,reply_id,automation_id,title,intent_key)
    VALUES (?,?,?,?,?,'private-title','test-key')`,
  ).run(receipt, mainRoom, a.batchId, a.replyId, 'test-plan');
  const mail = put(plugin, 'succeeded', true, 'Send\u202E mail');
  db.prepare(
    `INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at)
    VALUES (?,?,'test',1,'test','completed',1)`,
  ).run(mail, run.runId);
  const uncertain = put(plugin, 'unknown', true);
  db.prepare(
    `INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at)
    VALUES (?,?,'test',1,'previous','resolved',1)`,
  ).run(uncertain, run.runId);
  put(plugin, 'failed', false);
  put('Read', 'cancelled', true);
  put('Read', 'failed', true);
  put('Read', 'failed', true);
  store.finishRun({
    runId: run.runId,
    revision: 1,
    status: 'failed',
    content: '',
    errorCode: 'no-text',
  });

  const b = take(store);
  assert.deepEqual(
    b.earlierTools?.facts.map(({ tool, status, count }) => [tool, status, count]),
    [
      [plugin, 'outcome-unknown', 1],
      ['GroupSchedule', 'schedule-created', 1],
      [plugin, 'write-confirmed', 1],
      ['Read', 'call-cancelled', 1],
      ['Read', 'call-failed', 2],
    ],
  );
  assert.equal(
    b.earlierTools?.facts.find((f) => f.status === 'write-confirmed')?.title,
    'Send  mail',
  );
  assert.doesNotMatch(JSON.stringify(b.earlierTools), /private-|\u202E/);
  assert.equal(store.claimTeamGroupReply(otherRoom), null);
  assert.ok(store.failTeamGroupReply({ ...b, errorCode: 'model-unavailable' }));
  execute({ op: 'retry', roomId: mainRoom, replyId: a.replyId, attempt: a.attempt });
  const retryA = take(store);
  assert.equal(retryA.pluginToolsAllowed, undefined);
  assert.equal(retryA.textOnlyRetry, true);
  assert.equal(retryA.scheduleMembers, undefined);
  assert.equal(retryA.earlierTools, undefined);
  assert.deepEqual(retryA.previousAttemptTools, b.earlierTools);
  publish(store, retryA, '补交正文');

  // The prior slot's live evidence can change after B's first claim.
  db.prepare("UPDATE connection_writes SET status='unknown' WHERE execution_id=?").run(mail);
  execute({ op: 'retry', roomId: mainRoom, replyId: b.replyId, attempt: b.attempt });
  const retryB = take(store);
  assert.deepEqual(retryB.earlierTools, b.earlierTools);
  assert.equal(retryB.previousAttemptTools, undefined);
  assert.ok(store.failTeamGroupReply({ ...retryB, errorCode: 'model-unavailable' }));
  // A claimed slot upgraded from before the snapshot migration has a text boundary but no tool facts.
  db.prepare('UPDATE team_group_replies SET tool_snapshot=NULL WHERE reply_id=?').run(b.replyId);
  execute({ op: 'retry', roomId: mainRoom, replyId: b.replyId, attempt: retryB.attempt });
  const legacy = take(store);
  assert.equal(legacy.earlierTools, undefined);
  publish(store, legacy, '结束');
  send('新一轮', { kind: 'members', memberIds: ['b'] });
  assert.equal(take(store).earlierTools, undefined);
  send('另一群', { kind: 'members', memberIds: ['a'] }, otherRoom);
  assert.equal(take(store, otherRoom).earlierTools, undefined);
});

test('全员计划在入场时展开，已发布内容在停止及删除计划后可追溯', async (t) => {
  const f = await fixture(t);
  const { store, open, execute } = f;
  const plan = dueGroupPlan(f, { kind: 'everyone' });
  execute({ op: 'removeMember', roomId: mainRoom, memberId: 'c' });
  const first = take(store);
  assert.deepEqual(
    open().messages[0]?.replies.map((item) => item.characterId),
    ['a', 'b', 'd'],
  );
  publish(store, first, '已公开');
  const batch = open().batch!;
  execute({ op: 'stop', roomId: mainRoom, batchId: batch.id, generation: batch.generation });
  assert.equal(plan.history()[0]?.outcome, 'stopped');
  store.deleteAutomation(plan.id);
  assert.equal(open().messages[0]?.schedule?.title, '同步进度');
  assert.equal(open().messages[0]?.replies[0]?.text, '已公开');
  assert.equal(store.claimTeamGroupReply(mainRoom), null);
});

test('同群两个到期计划依次交付各自的快照，暂停首个计划仍能收完已领取的一轮', async (t) => {
  const f = await fixture(t);
  const first = dueGroupPlan(f, { kind: 'members', memberIds: ['a'] });
  const second = dueGroupPlan(f, { kind: 'members', memberIds: ['b'] });
  f.store.updateAutomation({
    automationId: first.id,
    title: '明天的标题',
    prompt: '明天的内容',
    lifecycleStatus: 'paused',
    now: Date.now(),
  });
  f.store.recoverAutomations({ now: Date.now() });
  const firstClaim = take(f.store);
  assert.equal(firstClaim.characterId, 'a');
  assert.equal(firstClaim.content, 'internal-schedule-instruction');
  assert.deepEqual(f.open().messages[0]?.schedule, { automationId: first.id, title: '同步进度' });
  assert.equal(f.store.claimTeamGroupReply(mainRoom), null);
  publish(f.store, firstClaim, '第一份');
  assert.equal(f.store.getAutomation(first.id)?.lifecycleStatus, 'paused');
  const secondClaim = take(f.store);
  assert.equal(secondClaim.characterId, 'b');
  publish(f.store, secondClaim, '第二份');
  assert.deepEqual(
    f.open().messages.map((message) => message.schedule?.automationId),
    [first.id, second.id],
  );
  assert.equal(first.history()[0]?.outcome, 'succeeded');
  assert.equal(second.history()[0]?.outcome, 'succeeded');
});

test('旧部门只在公司就绪后原子导入，保留空部门、缺卡成员和顺序', async (t) => {
  const { db, store, execute } = await fixture(t, false);
  assert.deepEqual(execute({ op: 'initialize', departments: [] }), {
    kind: 'error',
    code: 'team-group-company-unavailable',
  });
  store.teamRoster({ op: 'initialize', memberIds: roster, assistantMemberId: null });
  assert.throws(
    () =>
      execute({
        op: 'initialize',
        departments: [oldDepartment(mainRoom), oldDepartment(mainRoom)],
      }),
    /UNIQUE/,
  );
  assert.equal(db.prepare('SELECT * FROM team_groups').all().length, 0);
  const departments = departmentResult(
    execute({
      op: 'initialize',
      departments: [
        oldDepartment(mainRoom, ['b', 'outside', 'ghost', 'c']),
        oldDepartment(otherRoom, []),
      ],
    }),
  );
  const first = departments.find((department) => department.id === mainRoom);
  assert.deepEqual(first?.memberIds, ['b', 'ghost', 'c']);
  assert.deepEqual(first?.eligibleMemberIds, ['b', 'c']);
  assert.equal(first?.createdAt, 5);
  assert.deepEqual(departments.find((department) => department.id === otherRoom)?.memberIds, []);
  assert.deepEqual(departmentResult(execute({ op: 'initialize', departments: [] })), departments);
});

test('全员发送原子校验预览，回执重试从已接收请求读回，后加角色不进入旧批次', async (t) => {
  const { store, execute, open } = await fixture(t);
  const request: TeamGroupRequest = {
    op: 'send',
    roomId: mainRoom,
    requestKey: randomUUID(),
    text: '给所有人',
    audience: { kind: 'everyone', expectedMemberIds: ['a', 'b', 'c', 'd'] },
  };
  assert.deepEqual(
    execute({
      ...request,
      audience: { kind: 'everyone', expectedMemberIds: ['b', 'a', 'c', 'd'] },
    }),
    { kind: 'error', code: 'team-group-members-changed' },
  );
  assert.equal(open().messages.length, 0);
  const accepted = roomResult(execute(request));
  assert.deepEqual(
    accepted.messages[0]?.replies.map((reply) => reply.characterId),
    ['a', 'b', 'c', 'd'],
  );
  store.saveCharacterRevision({ ...revision('ghost'), expectedRevision: 0 });
  assert.equal(roomResult(execute(request)).messages[0]?.id, accepted.messages[0]?.id);
  assert.deepEqual(execute({ ...request, text: '变更内容' }), {
    kind: 'error',
    code: 'team-group-request-conflict',
  });
  assert.equal(open().messages.length, 1);
  assert.deepEqual(
    open().messages[0]?.replies.map((reply) => reply.characterId),
    ['a', 'b', 'c', 'd'],
  );
});

test('升级将未手动改过的旧默认群切为全员回复，保留手动设置与历史，新群默认所有人都回复', async (t) => {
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
  await migrate(migrations.filter(({ id }) => id <= '0110_team_group_chats'));
  db.exec(`
    INSERT INTO team_groups(room_id,name,created_at,next_sequence) VALUES('room:main','旧群',5,2);
    INSERT INTO team_group_import VALUES(1);
  `);
  const oldSendKey = randomUUID();
  const oldSend: TeamGroupRequest = {
    op: 'send',
    roomId: mainRoom,
    requestKey: oldSendKey,
    text: '旧消息',
    audience: { kind: 'none' },
  };
  db.prepare('INSERT INTO team_group_messages VALUES(?,?,?,?,?,NULL,1,5)').run(
    randomUUID(),
    mainRoom,
    oldSendKey,
    JSON.stringify(oldSend),
    oldSend.text,
  );
  await migrate(migrations.filter(({ id }) => id <= '0136_world_transfer_days'));
  db.exec(`
    INSERT INTO team_groups(room_id,name,created_at,reply_mode,reply_mode_revision)
      VALUES('room:default-member','默认单人群',6,'{"kind":"member"}',0);
    INSERT INTO team_groups(room_id,name,created_at,reply_mode,reply_mode_revision)
      VALUES('room:manual-mentions','手动仅提及群',7,'{"kind":"mentions"}',1);
    INSERT INTO team_groups(room_id,name,created_at,reply_mode,reply_mode_revision)
      VALUES('room:manual-member','手动指定群',8,'{"kind":"member","memberId":"a"}',1);
  `);
  await migrate(migrations);
  const store = createRepositories(db);
  store.initializeCharacterLibrary([BLANK_CHARACTER_ID, 'a', 'b'].map(revision));
  store.teamRoster({ op: 'initialize', memberIds: ['ghost', 'b', 'a'], assistantMemberId: null });
  const execute = (command: TeamGroupRequest) => store.teamGroupCommand(command).result;
  const oldGroup = roomResult(execute(oldSend));
  assert.deepEqual(oldGroup.replyMode, { kind: 'everyone' });
  assert.equal(oldGroup.replyModeRevision, 0);
  assert.deepEqual(
    oldGroup.messages.map(({ text }) => text),
    ['旧消息'],
  );
  assert.equal(oldGroup.batch, null);
  assert.deepEqual(roomResult(execute({ op: 'open', roomId: 'room:default-member' })).replyMode, {
    kind: 'everyone',
  });
  assert.deepEqual(roomResult(execute({ op: 'open', roomId: 'room:manual-mentions' })).replyMode, {
    kind: 'mentions',
  });
  assert.deepEqual(roomResult(execute({ op: 'open', roomId: 'room:manual-member' })).replyMode, {
    kind: 'member',
    memberId: 'a',
  });
  const created = execute({
    op: 'create',
    name: '新群',
    memberIds: ['ghost', 'b', 'a'],
  });
  assert.equal(created.kind, 'departments');
  const group = created.departments.find(({ id }) => id === created.createdRoomId)!;
  assert.deepEqual(group.replyMode, { kind: 'everyone' });
  const posted = roomResult(
    execute({
      ...oldSend,
      roomId: group.id,
      requestKey: randomUUID(),
      audience: {
        kind: 'default',
        expectedRevision: group.replyModeRevision,
        expectedMemberIds: ['b', 'a'],
      },
    }),
  );
  assert.deepEqual(
    posted.messages[0]?.replies.map(({ characterId }) => characterId),
    ['b', 'a'],
  );
});

test('默认收件意图检查群模式及名单，已有回执与显式点名不受模式变更影响', async (t) => {
  const { execute, open, send } = await fixture(t);
  const setMentions = {
    op: 'setReplyMode',
    roomId: mainRoom,
    expectedRevision: 0,
    replyMode: { kind: 'mentions' },
  } as const;
  departmentResult(execute(setMentions));
  const stale = { kind: 'error', code: 'team-group-reply-mode-changed' };
  assert.deepEqual(execute(setMentions), stale);
  assert.deepEqual(
    send('旧窗口的草稿', {
      kind: 'default',
      expectedRevision: 0,
      expectedMemberIds: ['a', 'b', 'c', 'd'],
    }),
    stale,
  );
  departmentResult(
    execute({ ...setMentions, expectedRevision: 1, replyMode: { kind: 'everyone' } }),
  );
  const request: TeamGroupRequest = {
    op: 'send',
    roomId: mainRoom,
    requestKey: randomUUID(),
    text: '早上好',
    audience: { kind: 'default', expectedRevision: 2, expectedMemberIds: ['a', 'b', 'c', 'd'] },
  };
  assert.deepEqual(
    execute({
      ...request,
      audience: { kind: 'default', expectedRevision: 2, expectedMemberIds: ['a'] },
    }),
    { kind: 'error', code: 'team-group-members-changed' },
  );
  const accepted = roomResult(execute(request));
  assert.deepEqual(
    accepted.messages[0]?.replies.map(({ characterId }) => characterId),
    ['a', 'b', 'c', 'd'],
  );
  departmentResult(
    execute({ ...setMentions, expectedRevision: 2, replyMode: { kind: 'member', memberId: 'c' } }),
  );
  assert.deepEqual(roomResult(execute(request)).messages, accepted.messages);
  const { id: batchId, generation } = accepted.batch!;
  roomResult(execute({ op: 'stop', roomId: mainRoom, batchId, generation }));
  const explicit = roomResult(send('点名优先', { kind: 'members', memberIds: ['b'] }));
  assert.deepEqual(
    explicit.messages[1]?.replies.map(({ characterId }) => characterId),
    ['b'],
  );
  assert.equal(open().replyModeRevision, 3);
});

test('自动选择占用批次并固定公开历史，移出再加入也无法进入原回复名单', async (t) => {
  const { execute, open, send, store } = await fixture(t);
  roomResult(send('另一个群的历史', { kind: 'none' }, otherRoom));
  for (let line = 0; line < 10; line++) roomResult(send(`旧话 ${line}`));
  roomResult(send('远'.repeat(2500)));
  departmentResult(
    execute({
      op: 'setReplyMode',
      roomId: mainRoom,
      replyMode: { kind: 'auto' },
      expectedRevision: 0,
    }),
  );
  const submitted = roomResult(
    send('请大家聊一下', {
      kind: 'default',
      expectedRevision: 1,
      expectedMemberIds: ['a', 'b', 'c', 'd'],
    }),
  );
  assert.equal(submitted.batch?.status, 'routing');
  assert.equal(store.claimTeamGroupReply(mainRoom), null);
  assert.deepEqual(send('并发提交', { kind: 'members', memberIds: ['a'] }), {
    kind: 'error',
    code: 'team-group-busy',
  });
  const routing = store.readTeamGroupRouting(mainRoom)!;
  assert.deepEqual(
    routing.candidates.map(({ id }) => id),
    ['a', 'b', 'c', 'd'],
  );
  assert.deepEqual(
    routing.context.map(({ text }) => text),
    [...['3', '4', '5', '6', '7', '8', '9'].map((line) => `旧话 ${line}`), '远'.repeat(2000)],
  );
  assert.equal(routing.content, '请大家聊一下');
  assert.equal(routing.fallbackOnly, false);
  assert.equal(store.claimTeamGroupRouting(routing), true);
  assert.equal(store.claimTeamGroupRouting(routing), false);
  assert.equal(store.readTeamGroupRouting(mainRoom)?.fallbackOnly, true);
  departmentResult(execute({ op: 'removeMember', roomId: mainRoom, memberId: 'b' }));
  departmentResult(execute({ op: 'addMembers', roomId: mainRoom, memberIds: ['b'] }));
  store.saveCharacterRevision({ ...revision('ghost'), expectedRevision: 0 });
  assert.equal(store.resolveTeamGroupRouting({ ...routing, choice: { kind: 'everyone' } }), true);
  assert.equal(store.resolveTeamGroupRouting({ ...routing, choice: { kind: 'everyone' } }), false);
  assert.deepEqual(
    open()
      .messages.at(-1)
      ?.replies.map(({ characterId }) => characterId),
    ['a', 'c', 'd'],
  );
});

test('停止拒绝迟到的自动选择，恢复继续只用发送时保存的兜底成员', async (t) => {
  const { db, execute, open, send, store } = await fixture(t);
  const selectAuto = {
    op: 'setReplyMode',
    roomId: mainRoom,
    expectedRevision: 0,
    replyMode: { kind: 'auto', fallbackMemberId: 'c' },
  } as const;
  departmentResult(execute(selectAuto));
  const audience = {
    kind: 'default',
    expectedRevision: 1,
    expectedMemberIds: ['a', 'b', 'c', 'd'],
  } as const;
  const first = roomResult(
    send('停止此轮', { ...audience, expectedMemberIds: [...audience.expectedMemberIds] }),
  );
  const { id: batchId, generation } = first.batch!;
  roomResult(execute({ op: 'stop', roomId: mainRoom, batchId, generation }));
  assert.equal(store.readTeamGroupRouting(mainRoom), null);
  assert.equal(
    store.resolveTeamGroupRouting({
      roomId: mainRoom,
      batchId,
      generation,
      choice: { kind: 'everyone' },
    }),
    false,
  );
  assert.deepEqual(open().messages[0]?.replies, []);
  roomResult(
    send('重启后继续此轮', { ...audience, expectedMemberIds: [...audience.expectedMemberIds] }),
  );
  const pending = store.readTeamGroupRouting(mainRoom)!;
  departmentResult(
    execute({
      ...selectAuto,
      expectedRevision: 1,
      replyMode: { kind: 'auto', fallbackMemberId: 'd' },
    }),
  );
  const reopened = createRepositories(db);
  reopened.recoverTeamGroupReplies();
  assert.equal(open().batch?.status, 'paused');
  assert.equal(reopened.readTeamGroupRouting(mainRoom), null);
  assert.equal(
    reopened.resolveTeamGroupRouting({ ...pending, choice: { kind: 'everyone' } }),
    false,
  );
  roomResult(
    execute({
      op: 'continue',
      roomId: mainRoom,
      batchId: pending.batchId,
      generation: pending.generation,
    }),
  );
  const resumed = reopened.readTeamGroupRouting(mainRoom)!;
  assert.equal(resumed.fallbackOnly, true);
  assert.equal(resumed.fallbackMemberId, 'c');
  assert.equal(reopened.claimTeamGroupRouting(resumed), false);
  assert.equal(
    reopened.resolveTeamGroupRouting({ ...resumed, choice: { kind: 'everyone' } }),
    true,
  );
  assert.deepEqual(
    open().messages[1]?.replies.map(({ characterId }) => characterId),
    ['c'],
  );
});

test('分组运行及引用隔离，串行公开前序正文，内核运行不进入列表或记忆', async (t) => {
  const { db, store, execute, open, send } = await fixture(t);
  const foreign = roomResult(send('别群内容', { kind: 'none' }, otherRoom)).messages[0]!;
  assert.deepEqual(send('越群引用', { kind: 'none' }, mainRoom, foreign.id), {
    kind: 'error',
    code: 'team-group-reference-invalid',
  });
  const note = roomResult(send('之前正文')).messages[0]!;
  const first = roomResult(
    send('问题', { kind: 'members', memberIds: ['b', 'a'] }, mainRoom, note.id),
  );
  const b = take(store);
  assert.equal(b.characterId, 'b');
  assert.deepEqual(b.context, []);
  assert.deepEqual(b.reference, { text: '之前正文' });
  assert.equal(store.claimTeamGroupReply(mainRoom), null);
  assert.equal(
    roomResult(send('别群并行', { kind: 'members', memberIds: ['a'] }, otherRoom)).batch?.status,
    'running',
  );
  assert.equal(take(store, otherRoom).content, '别群并行');
  assert.throws(() => {
    const { teamGroupReply: _group, ...withoutClaim } = inputFor(b);
    store.beginRun(withoutClaim);
  }, /部门群回复已失效/);
  const bRun = publish(store, b, '来自 B');
  assert.equal(store.isTeamGroupSession(b.sessionId), true);
  assert.equal(store.teamGroupRun(bRun.runId)?.replyId, b.replyId);
  assert.equal(store.listSessions({ conversationMode: 'chat' }).items.length, 0);
  assert.equal(
    db.prepare('SELECT 1 FROM memory_run_scopes WHERE run_id=?').get(bRun.runId),
    undefined,
  );
  const a = take(store);
  assert.deepEqual(a.context, [{ speaker: '角色 b', text: '来自 B' }]);
  publish(store, a, '来自 A');
  const snapshot = open();
  assert.equal(snapshot.batch, null);
  assert.equal(snapshot.messages.length, 2);
  assert.deepEqual(
    snapshot.messages.at(-1)?.replies.map(({ text }) => text),
    ['来自 B', '来自 A'],
  );
  assert.equal(snapshot.messages.at(-1)?.id, first.messages.at(-1)?.id);
  assert.equal(
    departmentResult(execute({ op: 'list' })).find(({ id }) => id === mainRoom)?.lastMessage?.text,
    '来自 A',
  );
});

test('单槽补发保留旧上下文，后续发送按实际发布时间读取', async (t) => {
  const { store, execute, open, send } = await fixture(t);
  roomResult(send('既有历史'));
  roomResult(send('同轮', { kind: 'members', memberIds: ['a', 'b'] }));
  const a = take(store);
  assert.equal(store.failTeamGroupReply({ ...a, errorCode: 'team-group-model-unavailable' }), true);
  const b = take(store);
  assert.deepEqual(b.context, [{ text: '既有历史' }]);
  publish(store, b, 'B 按当时的内容回答');
  roomResult(send('补发之前新纪录'));
  const retry = { op: 'retry', roomId: mainRoom, replyId: a.replyId, attempt: a.attempt } as const;
  assert.equal(roomResult(execute(retry)).batch?.status, 'running');
  assert.equal(roomResult(execute(retry)).batch?.status, 'running');
  const backfill = take(store);
  assert.deepEqual(backfill.context, a.context);
  assert.equal(backfill.attempt, 2);
  publish(store, backfill, 'A 后来补发');
  assert.equal(roomResult(execute(retry)).batch, null);
  assert.deepEqual(
    open().messages[1]?.replies.map(({ text }) => text),
    ['A 后来补发', 'B 按当时的内容回答'],
  );
  roomResult(send('观察发布时间', { kind: 'members', memberIds: ['c'] }));
  assert.deepEqual(take(store).context, [
    { text: '既有历史' },
    { text: '同轮' },
    { speaker: '角色 b', text: 'B 按当时的内容回答' },
    { text: '补发之前新纪录' },
    { speaker: '角色 a', text: 'A 后来补发' },
  ]);
});

test('迟到控制、并发终态和成员变化不能发表被撤销的回复', async (t) => {
  const { store, execute, open, send } = await fixture(t);
  const first = roomResult(send('旧运行', { kind: 'members', memberIds: ['a'] })).batch!;
  const previous = take(store);
  const stop = {
    op: 'stop',
    roomId: mainRoom,
    batchId: first.id,
    generation: first.generation,
  } as const;
  assert.equal(roomResult(execute(stop)).batch, null);
  assert.throws(() => store.beginRun(inputFor(previous)), /部门群回复已失效/);
  const next = roomResult(send('新运行', { kind: 'members', memberIds: ['a', 'b'] })).batch!;
  assert.equal(roomResult(execute(stop)).batch?.id, next.id);
  const a = take(store);
  const run = store.beginRun(inputFor(a));
  store.deleteCharacter('a');
  assert.deepEqual(store.listRevokedTeamGroupRuns(), [run.runId]);
  assert.equal(store.canStartTeamGroupReply(a), false);
  assert.equal(store.claimTeamGroupReply(mainRoom), null);
  store.finishRun({ runId: run.runId, revision: 1, status: 'completed', content: '迟到结果' });
  const after = open().messages.at(-1)?.replies[0];
  assert.equal(after?.status, 'cancelled');
  assert.equal(after?.text, null);
  assert.equal(take(store).characterId, 'b');
});

test('重启区分已准入中断与未认领回复，继续使旧控制动作过期', async (t) => {
  const { db, store, execute, send } = await fixture(t);
  const old = roomResult(send('可恢复', { kind: 'members', memberIds: ['a', 'b'] })).batch!;
  const a = take(store);
  store.beginRun(inputFor(a));
  store.interruptRuns('process-interrupted');
  const reopened = createRepositories(db);
  reopened.recoverTeamGroupReplies();
  const group = roomResult(reopened.teamGroupCommand({ op: 'open', roomId: mainRoom }).result);
  assert.equal(group.batch?.status, 'paused');
  assert.deepEqual(
    group.messages[0]?.replies.map((reply) => reply.status),
    ['interrupted', 'paused'],
  );
  assert.equal(
    roomResult(
      execute({ op: 'continue', roomId: mainRoom, batchId: old.id, generation: old.generation }),
    ).batch?.status,
    'running',
  );
  const late = roomResult(
    execute({ op: 'stop', roomId: mainRoom, batchId: old.id, generation: old.generation }),
  );
  assert.equal(late.batch?.status, 'running');
  assert.equal(take(reopened).characterId, 'b');
});

test('内核终态与群公开正文一起提交，失败回滚后可核对并重试收尾', async (t) => {
  const { db, store, open, send } = await fixture(t);
  roomResult(send('原子公开', { kind: 'members', memberIds: ['a'] }));
  const run = store.beginRun(inputFor(take(store)));
  db.exec(`
    CREATE TEMP TRIGGER reject_group_publish BEFORE UPDATE OF state ON team_group_replies
      WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'blocked publication'); END;
  `);
  const finish = {
    runId: run.runId,
    revision: 1,
    status: 'completed',
    content: '唯一公开正文',
  } as const;
  assert.throws(() => store.finishRun(finish), /blocked publication/);
  assert.equal(store.getRun(run.runId)?.status, 'running');
  assert.equal(store.getMessage(run.outputMessageId)?.content, '');
  assert.equal(open().messages[0]?.replies[0]?.text, null);

  db.exec('DROP TRIGGER reject_group_publish');
  assert.equal(store.finishRun(finish).status, 'completed');
  const settled = open();
  assert.equal(settled.messages[0]?.replies[0]?.text, finish.content);
  assert.equal(store.finishRun(finish).status, 'completed');
  assert.deepEqual(open(), settled);
});

test('组员移出再加入后，旧失败槽不可重跑，下一条消息仍可点名', async (t) => {
  const { store, execute, open, send } = await fixture(t);
  roomResult(send('旧请求', { kind: 'members', memberIds: ['a'] }));
  const a = take(store);
  assert.equal(store.failTeamGroupReply({ ...a, errorCode: 'model-unavailable' }), true);
  assert.equal(open().messages[0]?.replies[0]?.retryable, true);
  execute({ op: 'removeMember', roomId: mainRoom, memberId: 'a' });
  execute({ op: 'addMembers', roomId: mainRoom, memberIds: ['a'] });
  const restored = roomResult(
    execute({ op: 'retry', roomId: mainRoom, replyId: a.replyId, attempt: a.attempt }),
  );
  assert.equal(restored.batch, null);
  assert.equal(restored.messages[0]?.replies[0]?.status, 'failed');
  assert.equal(restored.messages[0]?.replies[0]?.retryable, false);
  roomResult(send('新的机会', { kind: 'members', memberIds: ['a'] }));
  assert.equal(take(store).characterId, 'a');
});

test('运行准入暂停时照常对账已接收请求，保留查询、停止及普通群消息', async (t) => {
  const { store, open } = await fixture(t);
  const command: TeamGroupRequest = {
    op: 'send',
    roomId: mainRoom,
    requestKey: randomUUID(),
    text: '已有请求',
    audience: { kind: 'members', memberIds: ['a'] },
  };
  const accepted = roomResult(store.teamGroupCommand(command).result);
  const receipt = roomResult(store.teamGroupCommand(command, true).result);
  assert.deepEqual(receipt, accepted);
  assert.deepEqual(store.teamGroupCommand({ ...command, text: '换了正文' }, true).result, {
    kind: 'error',
    code: 'team-group-request-conflict',
  });
  assert.deepEqual(
    store.teamGroupCommand({ ...command, roomId: otherRoom, requestKey: randomUUID() }, true)
      .result,
    { kind: 'error', code: 'conversation-storage-failed' },
  );
  assert.deepEqual(open(otherRoom).messages, []);
  const note = roomResult(
    store.teamGroupCommand(
      { ...command, roomId: otherRoom, requestKey: randomUUID(), audience: { kind: 'none' } },
      true,
    ).result,
  );
  assert.equal(note.messages[0]?.text, command.text);
  assert.deepEqual(note.messages[0]?.replies, []);
  assert.equal(note.batch, null);
  const { id: batchId, generation } = receipt.batch!;
  const stopped = roomResult(
    store.teamGroupCommand({ op: 'stop', roomId: mainRoom, batchId, generation }, true).result,
  );
  assert.equal(stopped.batch, null);
  assert.equal(stopped.messages[0]?.replies[0]?.status, 'cancelled');
});

test('正常退出使仍有效的回复在恢复后可重试，准入暂停阻止继续和重试', async (t) => {
  const { db, store, send } = await fixture(t);
  roomResult(send('退出前正在回答', { kind: 'members', memberIds: ['a', 'b'] }));
  const a = take(store);
  const run = store.beginRun(inputFor(a));
  store.finishRun({ runId: run.runId, revision: 1, status: 'cancelled', content: '' });

  const reopened = createRepositories(db);
  reopened.recoverTeamGroupReplies();
  const recovered = roomResult(reopened.teamGroupCommand({ op: 'open', roomId: mainRoom }).result);
  assert.equal(recovered.messages[0]?.replies[0]?.status, 'interrupted');
  assert.equal(recovered.messages[0]?.replies[0]?.retryable, true);
  assert.equal(recovered.messages[0]?.replies[1]?.status, 'paused');
  const { id: batchId, generation } = recovered.batch!;
  const resume = { op: 'continue', roomId: mainRoom, batchId, generation } as const;
  const retry = { op: 'retry', roomId: mainRoom, replyId: a.replyId, attempt: a.attempt } as const;
  for (const command of [resume, retry]) {
    assert.deepEqual(reopened.teamGroupCommand(command, true).result, {
      kind: 'error',
      code: 'conversation-storage-failed',
    });
  }
  assert.deepEqual(
    roomResult(reopened.teamGroupCommand({ op: 'open', roomId: mainRoom }, true).result),
    recovered,
  );
  const cancelled = roomResult(
    reopened.teamGroupCommand({ ...resume, op: 'cancelRemaining' }, true).result,
  );
  assert.equal(cancelled.batch, null);
  assert.equal(cancelled.messages[0]?.replies[1]?.status, 'cancelled');
  assert.equal(roomResult(reopened.teamGroupCommand(retry).result).batch?.status, 'running');
  assert.equal(take(reopened).attempt, a.attempt + 1);
});

test('批次进行中只接受纯文本 none 引导且保持 request_key 幂等，不新建批次', async (t) => {
  const { store, open, execute, send } = await fixture(t);
  execute({
    op: 'setReplyMode',
    roomId: mainRoom,
    replyMode: { kind: 'auto', fallbackMemberId: 'a' },
    expectedRevision: 0,
  });
  const routingRoom = roomResult(
    send('请自动路由并接收引导', {
      kind: 'default',
      expectedRevision: 1,
      expectedMemberIds: ['a', 'b', 'c', 'd'],
    }),
  );
  assert.equal(routingRoom.batch?.status, 'routing');
  const routingGuidance = roomResult(send('路由期引导', { kind: 'none' }));
  assert.deepEqual(routingGuidance.batch, routingRoom.batch);
  assert.equal(routingGuidance.messages.length, 2);
  assert.deepEqual(routingGuidance.messages[1]?.replies, []);
  execute({
    op: 'stop',
    roomId: mainRoom,
    batchId: routingRoom.batch!.id,
    generation: routingRoom.batch!.generation,
  });

  const start = roomResult(send('请按计划讨论', { kind: 'members', memberIds: ['a', 'b'] }));
  const batch = start.batch!;
  const a = take(store);
  assert.deepEqual(a.guidance, []);

  assert.deepEqual(send('想点名插入', { kind: 'members', memberIds: ['b'] }), {
    kind: 'error',
    code: 'team-group-busy',
  });
  assert.deepEqual(send('想引用插入', { kind: 'none' }, mainRoom, start.messages[2]!.id), {
    kind: 'error',
    code: 'team-group-busy',
  });

  const guidanceKey = randomUUID();
  const guidanceRequest: TeamGroupRequest = {
    op: 'send',
    roomId: mainRoom,
    requestKey: guidanceKey,
    text: '先给一个简化结论',
    audience: { kind: 'none' },
    guidanceTarget: { batchId: batch.id, generation: batch.generation },
  };
  assert.deepEqual(
    execute({ ...guidanceRequest, requestKey: randomUUID(), guidanceTarget: undefined }),
    { kind: 'error', code: 'team-group-busy' },
  );
  const inserted = roomResult(execute(guidanceRequest));
  assert.deepEqual(inserted.batch, batch);
  assert.equal(inserted.messages.length, 4);
  assert.equal(inserted.messages[3]?.text, '先给一个简化结论');
  assert.deepEqual(inserted.messages[3]?.replies, []);
  assert.ok(inserted.messages[3]!.sequence > inserted.messages[2]!.sequence);

  const idempotent = roomResult(execute(guidanceRequest));
  assert.deepEqual(idempotent, inserted);
  assert.deepEqual(execute({ ...guidanceRequest, text: '不同载荷' }), {
    kind: 'error',
    code: 'team-group-request-conflict',
  });
  assert.equal(open().messages.length, 4);
});

test('后续成员 claim 读得到引导，已开口成员与重新认领沿用首次 context_through', async (t) => {
  const { store, open, execute, send } = await fixture(t);
  roomResult(send('原定讨论', { kind: 'members', memberIds: ['a', 'b', 'c'] }));
  const a = take(store);
  assert.deepEqual(a.guidance, []);

  roomResult(send('引导 1'));
  assert.equal(store.failTeamGroupReply({ ...a, errorCode: 'model-unavailable' }), true);

  const b = take(store);
  assert.equal(b.characterId, 'b');
  assert.deepEqual(b.guidance, ['引导 1']);

  roomResult(send('引导 2'));
  store.recoverTeamGroupReplies();
  const pausedBatch = open().batch!;
  assert.equal(pausedBatch.status, 'paused');
  execute({
    op: 'continue',
    roomId: mainRoom,
    batchId: pausedBatch.id,
    generation: pausedBatch.generation,
  });

  const bReclaimed = take(store);
  assert.equal(bReclaimed.replyId, b.replyId);
  assert.equal(bReclaimed.attempt, 2);
  assert.equal(bReclaimed.pluginToolsAllowed, true);
  assert.deepEqual(bReclaimed.guidance, b.guidance);
  publish(store, bReclaimed, 'B 已按引导 1 回复');

  const c = take(store);
  assert.equal(c.characterId, 'c');
  assert.deepEqual(c.guidance, ['引导 1', '引导 2']);
  publish(store, c, 'C 已按两条引导回复');
  assert.equal(open().batch, null);

  execute({ op: 'retry', roomId: mainRoom, replyId: a.replyId, attempt: a.attempt });
  const aRetry = take(store);
  assert.equal(aRetry.replyId, a.replyId);
  assert.equal(aRetry.attempt, 2);
  assert.equal(aRetry.pluginToolsAllowed, undefined);
  assert.deepEqual(aRetry.guidance, []);
});

test('旧批次引导不得进入新批次，原请求键回执优先于目标校验', async (t) => {
  const { store, execute, open, send } = await fixture(t);
  const a = roomResult(send('A 轮', { kind: 'members', memberIds: ['a'] })).batch!;
  const guidance = {
    op: 'send',
    roomId: mainRoom,
    requestKey: randomUUID(),
    text: 'A 的引导',
    audience: { kind: 'none' },
    guidanceTarget: { batchId: a.id, generation: a.generation },
  } as const;
  roomResult(execute(guidance));
  publish(store, take(store), 'A 完成');
  assert.deepEqual(execute({ ...guidance, requestKey: randomUUID() }), {
    kind: 'error',
    code: 'team-group-guidance-target-changed',
  });
  const b = roomResult(send('B 轮', { kind: 'members', memberIds: ['b'] })).batch!;
  const before = open();
  assert.deepEqual(execute({ ...guidance, requestKey: randomUUID() }), {
    kind: 'error',
    code: 'team-group-guidance-target-changed',
  });
  assert.deepEqual(
    execute({
      ...guidance,
      requestKey: randomUUID(),
      guidanceTarget: { batchId: b.id, generation: b.generation - 1 },
    }),
    {
      kind: 'error',
      code: 'team-group-guidance-target-changed',
    },
  );
  assert.deepEqual(roomResult(execute(guidance)), before);
  assert.deepEqual(execute({ ...guidance, text: '改了原载荷' }), {
    kind: 'error',
    code: 'team-group-request-conflict',
  });
  assert.deepEqual(open(), before);
  const claim = take(store);
  assert.deepEqual(claim.guidance, []);
  assert.equal(claim.content, 'B 轮');
});

test('群插件审批只向当前群投递标识，并在点击时复核槽位、执行与群授权', async (t) => {
  const { db, store, send, open } = await fixture(t);
  const { grant, sendName } = seedGroupGmailPlugin(db);
  store.setTeamGroupPluginGrant({ roomId: mainRoom, toolName: sendName, grant });
  send('替我发邮件', { kind: 'members', memberIds: ['a', 'b'] });
  const claim = take(store);
  const run = store.beginRun(inputFor(claim));
  const grantId = store.listTeamGroupRunPluginGrants(run.runId)[0]!.grantId;
  const stepId = randomUUID();
  store.beginModelStep({ runId: run.runId, stepId, ordinal: 0 });
  const inputJson = JSON.stringify({
    to: ['private@example.test'],
    subject: 'private-subject',
    text: 'private-body',
  });
  function pending(ordinal: number) {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,'queued',?,1)`,
    ).run(id, run.runId, stepId, id, run.outputMessageId, id, ordinal, sendName, inputJson);
    assert.equal(
      store.bindTeamGroupPluginExecution({
        runId: run.runId,
        executionId: id,
        toolName: sendName,
        grantId,
      }),
      true,
    );
    const request = {
      approvalId: randomUUID(),
      executionId: id,
      path: 'POST /gmail/v1/users/me/messages/send',
      inputJson,
      kind: 'connection-write' as const,
      accessMode: 'write' as const,
      automatic: false,
    };
    assert.throws(() => store.createApproval({ ...request, automatic: true }));
    store.createApproval(request);
    return request.approvalId;
  }
  const approvalId = pending(0);
  const room = open();
  const cards = room.messages[0]!.replies[0]!.pendingApprovals!;
  assert.equal(cards.length, 1);
  const { group, sessionId } = cards[0]!;
  assert.equal(cards[0]!.approvalId, approvalId);
  assert.equal(sessionId, claim.sessionId);
  assert.equal(group.runId, run.runId);
  assert.equal(group.replyId, claim.replyId);
  assert.equal(group.characterId, claim.characterId);
  assert.doesNotMatch(
    JSON.stringify(room),
    /private@example|private-subject|private-body|gmail\/v1/,
  );
  assert.equal(open(otherRoom).messages.length, 0);
  assert.equal(store.getApproval(approvalId, group)?.inputJson, inputJson);
  for (const changed of [
    { roomId: otherRoom },
    { batchId: randomUUID() },
    { characterId: 'b' },
    { replyId: randomUUID() },
    { generation: group.generation + 1 },
    { attempt: group.attempt + 1 },
    { runId: randomUUID() },
    { executionId: randomUUID() },
  ]) {
    const wrong = { ...group, ...changed };
    assert.equal(store.getApproval(approvalId, wrong), null);
    assert.throws(() => store.decideApproval({ approvalId, approved: true, group: wrong }));
  }
  assert.throws(() => store.decideApproval({ approvalId, approved: true }));
  assert.equal(store.decideApproval({ approvalId, approved: true, group }).status, 'approved');
  assert.equal(store.getApproval(approvalId, group), null);
  assert.throws(() => store.decideApproval({ approvalId, approved: true, group }));
  const second = pending(1);
  const secondGroup = open().messages[0]!.replies[0]!.pendingApprovals![0]!.group;
  assert.equal(store.getApproval(second, group), null);
  store.setTeamGroupPluginGrant({ roomId: mainRoom, toolName: sendName, grant: null });
  store.setTeamGroupPluginGrant({ roomId: mainRoom, toolName: sendName, grant });
  assert.equal(open().messages[0]!.replies[0]!.pendingApprovals, undefined);
  assert.equal(store.getApproval(second, secondGroup), null);
  assert.throws(() =>
    store.decideApproval({ approvalId: second, approved: true, group: secondGroup }),
  );
});

test('跨轮工具聚合、状态判定、失败轮次、跨群隔离及 GroupSchedule 排除', async (t) => {
  const { db, store, send, open } = await fixture(t);
  const { sendName, readName } = seedGroupGmailPlugin(db);

  function addExec(
    runId: string,
    stepId: string,
    outputMessageId: string,
    ordinal: number,
    name: string,
    status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown',
    startedAt: number | null,
    opts?: {
      title?: string;
      writeStatus?: 'pending' | 'completed' | 'failed' | 'unknown' | 'resolved';
    },
  ) {
    const id = randomUUID();
    const isActive = status === 'queued' || status === 'running';
    db.prepare(
      `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,result_json,started_at,finished_at,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)`,
    ).run(
      id,
      runId,
      stepId,
      id,
      outputMessageId,
      id,
      ordinal,
      name,
      status,
      JSON.stringify({ secret: 'private-arg' }),
      status === 'succeeded'
        ? JSON.stringify({
            ...(opts?.title ? { type: 'plugin', title: opts.title } : {}),
            secret: 'private-res',
          })
        : null,
      startedAt,
      isActive ? null : 20,
    );
    if (opts?.writeStatus) {
      db.prepare(
        `INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at,registration)
         VALUES(?,?,?,?,?,?,1,'google')`,
      ).run(id, runId, 'conn-1', 1, randomUUID(), opts.writeStatus);
    }
    return id;
  }

  // 在另一群里放一条记录，验证跨群隔离
  send('其他群消息', { kind: 'members', memberIds: ['a'] }, otherRoom);
  const otherClaim = store.claimTeamGroupReply(otherRoom)!;
  const otherRun = store.beginRun(inputFor(otherClaim));
  const otherStep = randomUUID();
  store.beginModelStep({ runId: otherRun.runId, stepId: otherStep, ordinal: 0 });
  addExec(otherRun.runId, otherStep, otherRun.outputMessageId, 0, sendName, 'succeeded', 10, {
    title: '其他群工具',
    writeStatus: 'completed',
  });
  store.finishRun({
    runId: otherRun.runId,
    revision: 1,
    status: 'completed',
    content: '其他群完成',
  });

  // 第一轮：A 首次尝试成功外写（但正文失败），B 同轮发言，C 失败且有工具
  send('第一轮任务', { kind: 'members', memberIds: ['a', 'b', 'c'] });
  const claimA1 = take(store);
  const runA1 = store.beginRun(inputFor(claimA1));
  const stepA1 = randomUUID();
  store.beginModelStep({ runId: runA1.runId, stepId: stepA1, ordinal: 0 });
  // 1. write-confirmed
  addExec(runA1.runId, stepA1, runA1.outputMessageId, 0, sendName, 'succeeded', 10, {
    title: '发送邮件',
    writeStatus: 'completed',
  });
  // 2. GroupSchedule 应排除
  addExec(runA1.runId, stepA1, runA1.outputMessageId, 1, 'GroupSchedule', 'succeeded', 11);
  // 3. 拒批（started_at IS NULL）不纳入
  addExec(runA1.runId, stepA1, runA1.outputMessageId, 2, sendName, 'failed', null, {
    title: '拒批不显示',
  });
  // 4. 在途（running）不纳入
  addExec(runA1.runId, stepA1, runA1.outputMessageId, 3, readName, 'running', 12, {
    title: '在途不显示',
    writeStatus: 'pending',
  });
  // 在途时 readRoom 不应显示 running 工具，但已完成的 write-confirmed 应显示
  let room = open();
  assert.equal(room.messages[0]!.replies[0]!.toolCalls, 1);
  assert.equal(room.messages[0]!.replies[0]!.tools?.length, 1);
  // 结束在途外写为 resolved -> 应变为 outcome-unknown
  db.prepare(
    "UPDATE tool_executions SET status='succeeded',finished_at=20,result_json=? WHERE name=? AND status='running'",
  ).run(JSON.stringify({ type: 'plugin', title: '在途不显示' }), readName);
  db.prepare("UPDATE connection_writes SET status='resolved' WHERE status='pending'").run();
  // A 正文失败
  store.finishRun({
    runId: runA1.runId,
    revision: 1,
    status: 'failed',
    errorCode: 'model-error',
    content: '',
  });

  // 同轮 B 认领：A 失败但有 earlierTools
  const claimB1 = take(store);
  assert.ok((claimB1.earlierTools?.facts.length ?? 0) >= 1);
  // B 完成，且有 >4 组工具（测试截断与 total、以及 completed+cancelled -> outcome-unknown）
  const runB1 = store.beginRun(inputFor(claimB1));
  const stepB1 = randomUUID();
  store.beginModelStep({ runId: runB1.runId, stepId: stepB1, ordinal: 0 });
  addExec(runB1.runId, stepB1, runB1.outputMessageId, 0, 'Write', 'succeeded', 10);
  addExec(runB1.runId, stepB1, runB1.outputMessageId, 1, 'Read', 'succeeded', 11);
  addExec(runB1.runId, stepB1, runB1.outputMessageId, 2, 'Glob', 'failed', 12);
  addExec(runB1.runId, stepB1, runB1.outputMessageId, 3, 'Edit', 'cancelled', 13, {
    writeStatus: 'completed',
  });
  addExec(runB1.runId, stepB1, runB1.outputMessageId, 4, sendName, 'succeeded', 14, {
    writeStatus: 'completed',
  });
  addExec(runB1.runId, stepB1, runB1.outputMessageId, 5, sendName, 'succeeded', 15, {
    writeStatus: 'completed',
  });
  store.finishRun({
    runId: runB1.runId,
    revision: 1,
    status: 'completed',
    content: 'B 已处理',
  });

  // 同轮 C 执行成功工具但正文失败（用于验证下一轮 replyFailed 及移出成员）
  const claimC1 = take(store);
  const runC1 = store.beginRun(inputFor(claimC1));
  const stepC1 = randomUUID();
  store.beginModelStep({ runId: runC1.runId, stepId: stepC1, ordinal: 0 });
  addExec(runC1.runId, stepC1, runC1.outputMessageId, 0, readName, 'succeeded', 16, {
    title: '搜索邮件',
  });
  store.finishRun({
    runId: runC1.runId,
    revision: 1,
    status: 'failed',
    errorCode: 'model-error',
    content: '',
  });

  // 验证 readRoom：B 的 tools 截断为 4 组但 toolCalls=6，排序 outcome-unknown -> 失败/取消 -> write-confirmed -> 其余
  room = open();
  const replyA = room.messages[0]!.replies[0]!;
  const replyB = room.messages[0]!.replies[1]!;
  assert.equal(replyA.status, 'failed');
  assert.equal(replyA.toolCalls, 2);
  assert.equal(replyB.toolCalls, 6);
  assert.equal(replyB.tools?.length, 4);
  assert.deepEqual(
    replyB.tools?.map((tool) => tool.status),
    ['outcome-unknown', 'call-failed', 'write-confirmed', 'call-succeeded'],
  );
  assert.equal(replyB.tools?.[2]?.count, 2);

  // 第二轮：点名 D，显式引用 B 的回复
  send('情况如何', { kind: 'members', memberIds: ['d'] }, mainRoom, replyB.id);
  const claimD2 = take(store);
  // 引用行带 B 的工具
  assert.equal(claimD2.reference?.speaker, '角色 b');
  assert.equal(claimD2.reference?.tools?.length, 4);
  // context 里有 A 和 C 的 replyFailed 行，且没有其他群工具
  const failedLines = claimD2.context.filter((l) => l.replyFailed);
  assert.equal(failedLines.length, 2);
  assert.deepEqual(
    failedLines.map((l) => l.speaker),
    ['角色 a', '角色 c'],
  );
  assert.doesNotMatch(JSON.stringify(claimD2), /其他群工具|private-arg|private-res|拒批不显示/);
  store.finishRun({
    runId: store.beginRun(inputFor(claimD2)).runId,
    revision: 1,
    status: 'completed',
    content: 'D 收到',
  });

  // 补发 A，A 看到自己的 previousAttemptTools，补发成功后下一轮 A 只出现一次（含两次尝试）
  const retryA = store.teamGroupCommand({
    op: 'retry',
    roomId: mainRoom,
    replyId: replyA.id,
    attempt: 1,
  });
  assert.equal(retryA.result.kind, 'room');
  const claimA2 = take(store);
  assert.ok((claimA2.previousAttemptTools?.facts.length ?? 0) >= 1);
  const runA2 = store.beginRun(inputFor(claimA2));
  const stepA2 = randomUUID();
  store.beginModelStep({ runId: runA2.runId, stepId: stepA2, ordinal: 0 });
  addExec(runA2.runId, stepA2, runA2.outputMessageId, 0, 'Grep', 'succeeded', 45);
  store.finishRun({
    runId: runA2.runId,
    revision: 1,
    status: 'completed',
    content: 'A 补发成功',
  });

  // 移出 C 后，下一轮不应再出现 C 的 replyFailed 行，且 A 只按已发布回复出现一次
  store.teamGroupCommand({ op: 'removeMember', roomId: mainRoom, memberId: 'c' });
  send('再确认一次', { kind: 'members', memberIds: ['d'] });
  const claimD3 = take(store);
  assert.equal(claimD3.context.filter((l) => l.replyFailed).length, 0);
  const aPublished = claimD3.context.filter(
    (l) => l.speaker === '角色 a' && l.text === 'A 补发成功',
  );
  assert.equal(aPublished.length, 1);
  assert.equal(
    aPublished[0]!.tools?.some((item) => item.tool === 'Grep'),
    true,
  );
  assert.equal(
    aPublished[0]!.tools?.some((item) => item.tool === sendName),
    true,
  );
});

test('长历史下批量查询走索引且 readRoom 刷新保持低耗时', async (t) => {
  const { db, store, send, open } = await fixture(t);
  const { sendName } = seedGroupGmailPlugin(db);
  // 构造 240 条回复、1200 条工具执行
  for (let i = 0; i < 120; i++) {
    send(`第 ${i} 条消息`, { kind: 'members', memberIds: ['a', 'b'] });
    for (let m = 0; m < 2; m++) {
      const claim = take(store);
      const run = store.beginRun(inputFor(claim));
      const stepId = randomUUID();
      store.beginModelStep({ runId: run.runId, stepId, ordinal: 0 });
      const perfTools = [sendName, 'Read', 'Glob', 'Grep', 'Edit'];
      for (let j = 0; j < 5; j++) {
        const eid = randomUUID();
        db.prepare(
          `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,result_json,started_at,finished_at,created_at)
           VALUES(?,?,?,?,?,?,?,?,'succeeded','{}',1,2,1)`,
        ).run(eid, run.runId, stepId, eid, run.outputMessageId, eid, j, perfTools[j]!);
      }
      store.finishRun({
        runId: run.runId,
        revision: 1,
        status: 'completed',
        content: `回复 ${i}`,
      });
    }
  }
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT q.reply_id,e.name,e.status,w.status
       FROM team_group_replies q JOIN team_group_attempts a ON a.reply_id=q.reply_id
       JOIN tool_executions e ON e.run_id=a.run_id
       LEFT JOIN connection_writes w ON w.execution_id=e.execution_id
       WHERE q.room_id=? AND e.started_at IS NOT NULL AND e.status IN ('succeeded','failed','cancelled','unknown') AND e.name<>'GroupSchedule'`,
    )
    .all(mainRoom) as { detail: string }[];
  const details = plan.map((row) => row.detail).join('\n');
  assert.match(details, /team_group_replies/);
  assert.match(details, /team_group_attempts/);
  assert.match(details, /tools_run|tool_executions/);
  assert.doesNotMatch(details, /SCAN tool_executions|SCAN e\b/);

  const t0 = performance.now();
  const room = open();
  const elapsedMs = performance.now() - t0;
  assert.equal(room.messages.length, 120);
  assert.equal(room.messages[0]!.replies[0]!.toolCalls, 5);
  console.log(`[perf] 240 replies / 1200 tools readRoom=${elapsedMs.toFixed(2)}ms`);
  console.log(`[plan]\n${details}`);
});
