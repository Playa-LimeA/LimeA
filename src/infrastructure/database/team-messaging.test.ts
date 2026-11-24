import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRepositories } from './repositories.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { enqueueSessionInput } from './session-inputs.ts';

async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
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
