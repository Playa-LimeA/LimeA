import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { TownEventPolishInput } from '@limea/plugin-api';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { StoredCharacterRevision } from '../ports/character-library-store.ts';
import type { SyncTownEventsStore, TownEventsStore } from '../ports/town-events-store.ts';
import { createTownEventService } from './town-event-service.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

function card(id: string): StoredCharacterRevision {
  return {
    summary: {
      characterId: id,
      revision: 1,
      name: `住客${id}`,
      description: `公开简介_${id}`,
      version: '1',
      avatar: null,
      cover: null,
      builtin: false,
    },
    runtime: {
      system: `公开系统_${id}`,
      soul: `公开性格_${id}`,
      voiceExamples: `公开语气_${id}`,
      worldbook: [],
    },
    archive: new Uint8Array(),
  };
}

function asyncTownStore(syncStore: SyncTownEventsStore): TownEventsStore {
  return {
    getTownEventSettings: async () => syncStore.getTownEventSettings(),
    updateTownEventSettings: async (input) => syncStore.updateTownEventSettings(input),
    claimTownEventPolish: async (input) => syncStore.claimTownEventPolish(input),
    startTownEventPolishJob: async (input) => syncStore.startTownEventPolishJob(input),
    settleTownEventPolishJob: async (input) => syncStore.settleTownEventPolishJob(input),
    skipClaimedTownEventPolishJobs: async (input) =>
      syncStore.skipClaimedTownEventPolishJobs(input),
    recoverTownEventPolishJobs: async () => syncStore.recoverTownEventPolishJobs(),
  };
}

function createFakeModel(
  handler: (input: {
    prompt: string;
    maxOutputTokens?: number;
    signal: AbortSignal;
  }) => Promise<string>,
): ModelDriver {
  return {
    contextWindow: 8192,
    async *stream(request) {
      const prompt = request.messages
        .map((message) => (typeof message.content === 'string' ? message.content : ''))
        .join('\n');
      const text = await handler({
        prompt,
        ...(request.summaryMaxOutputTokens !== undefined
          ? { maxOutputTokens: request.summaryMaxOutputTokens }
          : {}),
        signal: request.signal,
      });
      yield { type: 'text-delta', delta: text };
      yield { type: 'finish', finishReason: 'stop', toolCalls: false };
    },
  };
}

function sampleInput(eventKey: string, aliceGeneration = 2): TownEventPolishInput {
  return {
    eventKey,
    eventType: 'encounter',
    scene: 'cafe',
    participants: [
      { characterId: 'alice', residentGeneration: aliceGeneration },
      { characterId: 'bob', residentGeneration: 3 },
    ],
    templateText: '住客alice 和住客bob 在咖啡厅门口偶遇，顺口聊了几句。',
    recentPublicSummaries: ['昨天两人在公园打过招呼。'],
    affinityHint: 'acquaintance',
  };
}

async function setupDb(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'limea-town-event-svc-'));
  const dbPath = join(dir, 'data.sqlite');
  let database = await openDatabase({ databasePath: dbPath, migrationsDirectory });
  t.after(async () => {
    database.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  database.store.initializeCharacterLibrary([card(BLANK_CHARACTER_ID), card('alice'), card('bob')]);
  return {
    dbPath,
    get database() {
      return database;
    },
    get store() {
      return asyncTownStore(database.store);
    },
    async restart() {
      database.close();
      database = await openDatabase({ databasePath: dbPath, migrationsDirectory });
    },
  };
}

test('并发请求不超每日配额，相同 eventKey 幂等且不重复调模型，输出截断且 maxOutputTokens <= 256', async (t) => {
  const env = await setupDb(t);
  let calls = 0;
  let observedMaxTokens = 0;
  const service = createTownEventService({
    store: env.store,
    getModel: async () =>
      createFakeModel(async ({ maxOutputTokens }) => {
        calls++;
        observedMaxTokens = maxOutputTokens ?? 0;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
        return JSON.stringify({ text: '啊'.repeat(260) });
      }),
    verifyResident: async () => true,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 0),
  });

  // 默认关闭时不调模型
  assert.deepEqual(await service.polish('digest-1', sampleInput('k-off')), { status: 'disabled' });
  assert.equal(calls, 0);

  await service.updateSettings({ enabled: true, dailyPolishLimit: 2 });

  // 4 个并发请求竞争 2 个配额，最多只有 2 个调用模型并成功
  const results = await Promise.all([
    service.polish('digest-1', sampleInput('k-c1')),
    service.polish('digest-1', sampleInput('k-c2')),
    service.polish('digest-1', sampleInput('k-c3')),
    service.polish('digest-1', sampleInput('k-c4')),
  ]);
  const polished = results.filter((item) => item.status === 'polished');
  const exceeded = results.filter((item) => item.status === 'quota-exceeded');
  assert.equal(polished.length, 2);
  assert.equal(exceeded.length, 2);
  assert.equal(calls, 2);
  assert.ok(observedMaxTokens > 0 && observedMaxTokens <= 256);
  for (const item of polished) {
    assert.equal([...item.text].length, 200);
  }

  // 重复请求同一个 eventKey 直接返回已有结果，不重复调模型
  const replay = await service.polish('digest-1', sampleInput('k-c1'));
  assert.deepEqual(replay, polished[0]);
  assert.equal(calls, 2);
});

test('隐私断言：提示词绝不包含私聊消息、记忆表、团队来信与群消息中的密文', async (t) => {
  const env = await setupDb(t);
  const secrets = {
    privateChat: 'SECRET_PRIVATE_CHAT_TOKEN_9911',
    memoryEntry: 'SECRET_MEMORY_ENTRY_TOKEN_8822',
    teamLetter: 'SECRET_TEAM_LETTER_TOKEN_7733',
    teamGroup: 'SECRET_TEAM_GROUP_TOKEN_6644',
  };

  // 直接写入真实 SQLite 的私聊、记忆、团队来信与群消息表
  const rawDb = new DatabaseSync(env.dbPath);
  try {
    rawDb.exec('PRAGMA foreign_keys = OFF;');
    rawDb.exec(`
      INSERT INTO sessions (session_id, title, created_at, updated_at, conversation_mode)
      VALUES ('s1', '私聊', 1, 1, 'chat');
      INSERT INTO messages (message_id, session_id, run_id, role, content, status, sequence, created_at, updated_at)
      VALUES ('m1', 's1', 'r1', 'user', '${secrets.privateChat}', 'complete', 1, 1, 1);
      INSERT INTO message_parts (message_id, part_id, ordinal, kind, content, state, started_at, ended_at)
      VALUES ('m1', 'm1:text:0', 0, 'text', '${secrets.privateChat}', 'complete', 1, 1);
      INSERT INTO memory_buckets (bucket_id, kind, scope_key, enabled, version, learning_epoch, created_at, updated_at)
      VALUES ('mb1', 'character', 'alice', 1, 1, 1, 1, 1);
      INSERT INTO memory_entries (entry_id, bucket_id, current_revision, state, locked, position, created_at, updated_at)
      VALUES ('me1', 'mb1', 1, 'active', 0, 0, 1, 1);
      INSERT INTO memory_entry_revisions (bucket_id, entry_id, revision, body, body_hash, classification, origin_mutation_id, created_at)
      VALUES ('mb1', 'me1', 1, '${secrets.memoryEntry}', 'hash1', 'fact', 'mut1', 1);
      INSERT INTO team_letters (execution_id, run_id, sender_id, sender_name, recipient_id, recipient_name, content, created_at)
      VALUES ('tl1', 'r1', 'alice', '住客alice', 'bob', '住客bob', '${secrets.teamLetter}', 1);
      INSERT INTO team_groups (room_id, name, created_at)
      VALUES ('gr1', '研发部', 1);
      INSERT INTO team_group_messages (message_id, room_id, request_key, request_payload, text, sequence, created_at)
      VALUES ('gm1', 'gr1', 'rk1', '{}', '${secrets.teamGroup}', 1, 1);
    `);
  } finally {
    rawDb.close();
  }

  let capturedPrompt = '';
  const service = createTownEventService({
    store: env.store,
    getModel: async () =>
      createFakeModel(async ({ prompt }) => {
        capturedPrompt = prompt;
        return JSON.stringify({ text: '两人在咖啡厅窗边碰面，各自点了热拿铁。' });
      }),
    verifyResident: async () => true,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 0),
  });

  await service.updateSettings({ enabled: true, dailyPolishLimit: 3 });
  const result = await service.polish('digest-1', sampleInput('k-privacy'));
  assert.equal(result.status, 'polished');
  assert.ok(capturedPrompt.includes('住客alice'));
  assert.ok(capturedPrompt.includes('公开性格_alice'));
  for (const [label, secret] of Object.entries(secrets)) {
    assert.equal(capturedPrompt.includes(secret), false, `prompt must not leak ${label}`);
  }
});

test('关闭开关、删除角色与插件停用中止信号均将进行中任务标为 skip 并丢弃文本', async (t) => {
  const env = await setupDb(t);
  await env.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 1 });

  // 1) 关闭开关取消进行中的任务
  let calls = 0;
  const releaseFirst = Promise.withResolvers<void>();
  const firstStarted = Promise.withResolvers<void>();
  const service = createTownEventService({
    store: env.store,
    getModel: async () =>
      createFakeModel(async () => {
        calls++;
        firstStarted.resolve();
        await releaseFirst.promise;
        return JSON.stringify({ text: '应该被丢弃的文本' });
      }),
    verifyResident: async () => true,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 0),
  });

  const pendingDisable = service.polish('digest-1', sampleInput('k-cancel-disable'));
  await firstStarted.promise;
  await service.updateSettings({ enabled: false });
  releaseFirst.resolve();
  assert.deepEqual(await pendingDisable, { status: 'disabled' });
  await service.updateSettings({ enabled: true });
  assert.deepEqual(
    await env.store.claimTownEventPolish({
      eventKey: 'k-cancel-disable',
      pluginDigest: 'digest-1',
      participants: sampleInput('k-cancel-disable').participants,
      localDay: '2026-04-01',
      now: Date.UTC(2026, 3, 1, 10, 0, 1),
    }),
    { status: 'existing', state: 'skip', polishedText: null },
  );
  assert.deepEqual(await service.polish('digest-1', sampleInput('k-after-cancel')), {
    status: 'quota-exceeded',
  });
  assert.equal(calls, 1);

  // 2) 插件停用 AbortSignal 取消
  await service.updateSettings({ dailyPolishLimit: 5 });
  const pluginAbort = new AbortController();
  const secondStarted = Promise.withResolvers<void>();
  const service2 = createTownEventService({
    store: env.store,
    getModel: async () =>
      createFakeModel(async ({ signal }) => {
        secondStarted.resolve();
        await new Promise<void>((resolveWait) => {
          signal.addEventListener('abort', () => resolveWait(), { once: true });
        });
        return JSON.stringify({ text: '停用后丢弃' });
      }),
    verifyResident: async () => true,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 2),
  });
  const pendingAbort = service2.polish(
    'digest-1',
    sampleInput('k-cancel-abort'),
    pluginAbort.signal,
  );
  await secondStarted.promise;
  pluginAbort.abort();
  assert.deepEqual(await pendingAbort, { status: 'disabled' });
  assert.deepEqual(
    await env.store.claimTownEventPolish({
      eventKey: 'k-cancel-abort',
      pluginDigest: 'digest-1',
      participants: sampleInput('k-cancel-abort').participants,
      localDay: '2026-04-01',
      now: Date.UTC(2026, 3, 1, 10, 0, 3),
    }),
    { status: 'existing', state: 'skip', polishedText: null },
  );

  // 3) 删除角色取消
  const thirdStarted = Promise.withResolvers<void>();
  const service3 = createTownEventService({
    store: env.store,
    getModel: async () =>
      createFakeModel(async ({ signal }) => {
        thirdStarted.resolve();
        await new Promise<void>((resolveWait) => {
          signal.addEventListener('abort', () => resolveWait(), { once: true });
        });
        return JSON.stringify({ text: '删卡后丢弃' });
      }),
    verifyResident: async () => true,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 4),
  });
  const pendingDelete = service3.polish('digest-1', sampleInput('k-cancel-delete'));
  await thirdStarted.promise;
  env.database.store.deleteCharacter('bob');
  await service3.onCharacterDeleted('bob');
  assert.deepEqual(await pendingDelete, { status: 'invalid-resident' });
  assert.deepEqual(
    await env.store.claimTownEventPolish({
      eventKey: 'k-cancel-delete',
      pluginDigest: 'digest-1',
      participants: sampleInput('k-cancel-delete').participants,
      localDay: '2026-04-01',
      now: Date.UTC(2026, 3, 1, 10, 0, 5),
    }),
    { status: 'existing', state: 'skip', polishedText: null },
  );
});

test('等待模型配置期间切换到纯模板模式会阻止已有预约发出请求', async (t) => {
  const env = await setupDb(t);
  const preparing = Promise.withResolvers<void>();
  const modelReady = Promise.withResolvers<void>();
  let calls = 0;
  const service = createTownEventService({
    store: env.store,
    getModel: async () => {
      preparing.resolve();
      await modelReady.promise;
      return createFakeModel(async () => {
        calls++;
        return '{"text":"已润色"}';
      });
    },
    verifyResident: async () => true,
  });

  await service.updateSettings({ enabled: true });
  const pending = service.polish('digest-1', sampleInput('k-template-only'));
  await preparing.promise;
  await service.updateSettings({ dailyPolishLimit: 0 });
  modelReady.resolve();
  assert.deepEqual(await pending, { status: 'quota-exceeded' });
  assert.equal(calls, 0);
});

test('发送前和返回文案前都会复核参与角色原来的入住代次', async (t) => {
  const env = await setupDb(t);
  const preparing = Promise.withResolvers<void>();
  const modelReady = Promise.withResolvers<void>();
  let aliceGeneration: number | undefined = 2;
  let calls = 0;
  let model = createFakeModel(async () => {
    calls++;
    return '{"text":"旧住客事件"}';
  });
  const service = createTownEventService({
    store: env.store,
    getModel: async () => {
      preparing.resolve();
      await modelReady.promise;
      return model;
    },
    verifyResident: async (characterId, generation) =>
      characterId === 'alice' ? generation === aliceGeneration : generation === 3,
  });

  await service.updateSettings({ enabled: true });
  const beforeDispatch = service.polish('digest-1', sampleInput('k-before-dispatch'));
  await preparing.promise;
  aliceGeneration = 3;
  modelReady.resolve();
  assert.deepEqual(await beforeDispatch, { status: 'invalid-resident' });
  assert.equal(calls, 0);

  const started = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  model = createFakeModel(async () => {
    calls++;
    started.resolve();
    await finished.promise;
    return '{"text":"退出后应该丢弃的文案"}';
  });
  const inFlight = service.polish('digest-1', sampleInput('k-resident-left', 3));
  await started.promise;
  aliceGeneration = undefined;
  finished.resolve();
  assert.deepEqual(await inFlight, { status: 'invalid-resident' });
  assert.equal(calls, 1);
});

test('最后写入前关闭开关时，未成功保存的润色文案不会返回给插件', async (t) => {
  const env = await setupDb(t);
  const store = env.store;
  let committed: boolean | undefined;
  const service = createTownEventService({
    store: {
      ...store,
      async settleTownEventPolishJob(input) {
        if (input.state !== 'polished') return store.settleTownEventPolishJob(input);
        await store.updateTownEventSettings({ enabled: false });
        committed = await store.settleTownEventPolishJob(input);
        return committed;
      },
    },
    getModel: async () => createFakeModel(async () => '{"text":"不会交付"}'),
    verifyResident: async () => true,
  });

  await service.updateSettings({ enabled: true });
  assert.deepEqual(await service.polish('digest-1', sampleInput('k-settle-race')), {
    status: 'disabled',
  });
  assert.equal(committed, false);
});

test('模型不可用、非法 JSON、模型抛错与住客代次校验失败均安全降级', async (t) => {
  const env = await setupDb(t);
  await env.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 5 });

  // residentGeneration 复核失败
  const badResident = createTownEventService({
    store: env.store,
    getModel: async () => createFakeModel(async () => '{"text":"不会调用"}'),
    verifyResident: async () => false,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 0),
  });
  assert.deepEqual(await badResident.polish('digest-1', sampleInput('k-bad-res')), {
    status: 'invalid-resident',
  });

  // 模型不可用 -> no-model
  const noModel = createTownEventService({
    store: env.store,
    getModel: async () => null,
    verifyResident: async () => true,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 0),
  });
  assert.deepEqual(await noModel.polish('digest-1', sampleInput('k-no-model')), {
    status: 'no-model',
  });

  // 模型返回非法 JSON -> failed
  const badJson = createTownEventService({
    store: env.store,
    getModel: async () => createFakeModel(async () => 'not-json'),
    verifyResident: async () => true,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 0),
  });
  assert.deepEqual(await badJson.polish('digest-1', sampleInput('k-bad-json')), {
    status: 'failed',
  });

  // 模型抛出异常 -> failed
  const throwing = createTownEventService({
    store: env.store,
    getModel: async () =>
      createFakeModel(async () => {
        throw new Error('upstream 500');
      }),
    verifyResident: async () => true,
    now: () => Date.UTC(2026, 3, 1, 10, 0, 0),
  });
  assert.deepEqual(await throwing.polish('digest-1', sampleInput('k-throw')), {
    status: 'failed',
  });
});
