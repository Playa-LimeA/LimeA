import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRepositories } from './repositories.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';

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
  ) {
    const runId = randomUUID(),
      executionId = randomUUID(),
      stepId = randomUUID(),
      partId = randomUUID(),
      messageId = randomUUID();
    const input = { recipientId, content: '明天开会' };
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
    return { deliver: () => store.deliverTeamLetter(executionId, input), executionId };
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
