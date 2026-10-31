import assert from 'node:assert/strict';
import test from 'node:test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from './open-database.ts';

test('旧会话归 Work；模式过滤在分页前生效，归档、重启和重复提交保留模式', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-modes-'));
  const resources = resolve('src/infrastructure/database/migrations');
  const oldResources = join(directory, 'old-migrations');
  let database: Awaited<ReturnType<typeof openDatabase>> | undefined;
  try {
    await mkdir(oldResources);
    const manifest = JSON.parse(await readFile(join(resources, 'manifest.json'), 'utf8')) as {
      id: string;
      file: string;
    }[];
    const old = manifest.filter((entry) => entry.id < '0035');
    for (const entry of old) await cp(join(resources, entry.file), join(oldResources, entry.file));
    await writeFile(join(oldResources, 'manifest.json'), JSON.stringify(old));
    const databasePath = join(directory, 'test.sqlite');
    database = await openDatabase({ databasePath, migrationsDirectory: oldResources });
    database.store.createSession({ sessionId: 'legacy', title: '旧会话' });
    database.close();
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    let store = database.store;
    assert.equal(store.getSession('legacy')?.conversationMode, 'work');
    for (let index = 0; index < 4; index++)
      store.createSession({ sessionId: `chat-${index}`, title: '聊天', conversationMode: 'chat' });
    assert.deepEqual(
      store.listSessions({ limit: 1 }).items.map((item) => item.sessionId),
      ['legacy'],
    );
    const first = store.listSessions({ conversationMode: 'chat', limit: 2 });
    assert.equal(first.items.length, 2);
    const second = store.listSessions({
      conversationMode: 'chat',
      limit: 2,
      before: first.nextCursor!,
    });
    assert.equal(new Set([...first.items, ...second.items].map((item) => item.sessionId)).size, 4);
    assert.equal(second.nextCursor, null);
    store.updateSessionSidebar({ sessionId: 'chat-0', archived: true });
    assert.deepEqual(store.listSessions({ archived: true }).items, []);
    assert.equal(
      store.listSessions({ archived: true, conversationMode: 'chat' }).items[0]?.sessionId,
      'chat-0',
    );
    const input = {
      sessionId: 'chat-1',
      runId: 'run-chat',
      requestKey: 'key-chat',
      inputMessageId: 'user-chat',
      outputMessageId: 'assistant-chat',
      content: '聊天',
      conversationMode: 'chat' as const,
    };
    assert.equal(store.beginRun(input).conversationMode, 'chat');
    assert.equal(store.beginRun(input).runId, 'run-chat');
    assert.throws(() => store.beginRun({ ...input, conversationMode: 'work' }), /模式/);
    assert.throws(() =>
      store.createSession({ sessionId: 'chat-1', title: '聊天', conversationMode: 'work' }),
    );
    // 占位模式不能通过直接调用仓储创建会话。
    assert.throws(() =>
      store.createSession({
        sessionId: 'future',
        title: '占位',
        conversationMode: 'group' as 'work',
      }),
    );
    database.close();
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    store = database.store;
    assert.equal(store.getRun('run-chat')?.conversationMode, 'chat');
    assert.equal(store.getRun('run-chat')?.status, 'interrupted');
    store.createSession({ sessionId: 'learn', title: '抽查', conversationMode: 'learn' });
    store.beginRun({
      ...input,
      sessionId: 'learn',
      runId: 'run-learn',
      inputMessageId: 'user-learn',
      outputMessageId: 'assistant-learn',
      conversationMode: 'learn',
    });
    database.close();
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    store = database.store;
    assert.equal(store.getSession('learn')?.conversationMode, 'learn');
    assert.equal(store.getRun('run-learn')?.conversationMode, 'learn');
    assert.deepEqual(
      store.listSessions({ conversationMode: 'learn' }).items.map((s) => s.sessionId),
      ['learn'],
    );
    assert.equal(store.listSessions({ conversationMode: 'chat' }).items.length, 3);
    assert.equal(store.listSessions({}).items.length, 1);
  } finally {
    database?.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-modes-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
