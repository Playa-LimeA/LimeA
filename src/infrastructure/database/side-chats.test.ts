import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './open-database.ts';
import type { BeginRun } from '../../harness/ports/run-store.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrations = join(project, 'src', 'infrastructure', 'database', 'migrations');

type Store = Awaited<ReturnType<typeof openDatabase>>['store'];

async function withStore(action: (store: Store) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-side-chats-'));
  const database = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory: migrations,
  });
  try {
    await action(database.store);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const run = (sessionId: string, key: string): BeginRun => ({
  sessionId,
  runId: `${sessionId}-${key}`,
  requestKey: key,
  inputMessageId: `${sessionId}-${key}-user`,
  outputMessageId: `${sessionId}-${key}-assistant`,
  content: `问题 ${key}`,
  modelRef: 'test/model',
});

const finish = (store: Store, input: BeginRun, text = `回答 ${input.requestKey}`) =>
  store.finishRun({ runId: input.runId, revision: 1, content: text, status: 'completed' });

test('侧聊会话一对一归属主会话，不进入会话列表，引用范围按主聊已完成消息截止', async () => {
  await withStore(async (store) => {
    store.createSession({ sessionId: 'main', title: '方案讨论' });
    const first = run('main', 'r1');
    store.beginRun(first);
    finish(store, first, '甲、乙、丙三个方案');

    const side = store.ensureSideChat({
      parentSessionId: 'main',
      sideSessionId: 'side',
      title: '侧边对话',
    });
    assert.equal(side.sideSessionId, 'side');
    // 重复创建返回已有侧聊，不会为同一主会话再建一条。
    assert.equal(
      store.ensureSideChat({ parentSessionId: 'main', sideSessionId: 'other', title: '侧边对话' })
        .sideSessionId,
      'side',
    );
    assert.equal(store.getSession('other'), null);
    assert.equal(store.getSideChatParent('side'), 'main');
    assert.equal(store.getSideChatParent('main'), null);
    assert.throws(
      () => store.ensureSideChat({ parentSessionId: 'side', sideSessionId: 'x', title: 't' }),
      /侧边对话不能再开侧边对话/,
    );
    assert.deepEqual(
      store.listSessions({ limit: 10 }).items.map((session) => session.sessionId),
      ['main'],
      '侧聊会话不进入会话列表',
    );

    // 主聊进行中的一轮不进入直接提问的引用范围。
    const second = run('main', 'r2');
    store.beginRun(second);
    assert.deepEqual(store.resolveSideChatReference({ parentSessionId: 'main' }), {
      parentSessionId: 'main',
      focusMessageId: null,
      throughSequence: 2,
    });
    assert.throws(
      () =>
        store.resolveSideChatReference({
          parentSessionId: 'main',
          focusMessageId: second.outputMessageId,
        }),
      /只能引用主对话中已完成的消息/,
    );
    assert.throws(
      () =>
        store.resolveSideChatReference({
          parentSessionId: 'side',
          focusMessageId: first.outputMessageId,
        }),
      /只能引用主对话中已完成的消息/,
      '选中消息必须属于该主会话',
    );
    finish(store, second, '补充丁方案');
    assert.equal(store.resolveSideChatReference({ parentSessionId: 'main' }).throughSequence, 4);

    // 每轮引用记录随侧聊运行保存，重新打开时仍对应当时的资料。
    const ask = run('side', 's1');
    store.beginRun(ask);
    store.recordSideChatTurn({
      runId: ask.runId,
      sideSessionId: 'side',
      parentSessionId: 'main',
      focusMessageId: first.outputMessageId,
      throughSequence: 2,
    });
    finish(store, ask);
    assert.throws(() =>
      store.recordSideChatTurn({
        runId: ask.runId,
        sideSessionId: 'side',
        parentSessionId: 'elsewhere',
        focusMessageId: null,
        throughSequence: 0,
      }),
    );
    const [turn] = store.listSideChatTurns('side');
    assert.equal(turn?.runId, ask.runId);
    assert.equal(turn?.throughSequence, 2);
    assert.equal(turn?.focusExcerpt, '甲、乙、丙三个方案');

    assert.deepEqual(
      store
        .readSideChatSource({
          parentSessionId: 'main',
          afterSequence: 0,
          throughSequence: 3,
          limit: 10,
        })
        .map((message) => `${message.sequence}:${message.role}:${message.content}`),
      ['3:user:问题 r2', '2:assistant:甲、乙、丙三个方案', '1:user:问题 r1'],
      '主聊来源按截止序号截断，从新到旧',
    );
  });
});
