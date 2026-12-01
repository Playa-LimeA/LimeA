import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { readMimoReferenceAudio } from '../../infrastructure/filesystem/mimo-reference-audio.ts';
import { createSpeechService } from './speech-service.ts';
import { createPluginSearchFixture } from '../../../tests/fixtures/plugin-search.ts';
import {
  speechDescriptorSchema,
  type MimoReferenceSelection,
} from '../../shared/contracts/speech-channels.ts';
import {
  MIMO_MAX_REFERENCE_BYTES,
  MIMO_PROVIDER_ID,
  MIMO_REFERENCE_FIELD,
} from '../../shared/contracts/mimo-speech.ts';
import {
  DEFAULT_SPEECH_CONFIG,
  SPEECH_MAX_AUDIO_BYTES,
  type SpeechEvent,
} from '../../shared/contracts/speech.ts';
import type { SpeechChannelProvider } from '@limea/plugin-api';
import type { SpeechProvider } from '../ports/speech-provider.ts';
import type { SpeechStore } from '../ports/speech-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';

async function fixture(t: test.TestContext, mimoFetch?: typeof fetch) {
  const root = await mkdtemp(join(tmpdir(), 'limea-speech-channels-'));
  const db = await openDatabase({
    databasePath: join(root, 'limea.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = Object.fromEntries(
    Object.entries(db.store).map(([name, method]) => [
      name,
      async (...args: unknown[]) => (method as (...args: unknown[]) => unknown)(...args),
    ]),
  ) as unknown as SpeechStore & Pick<ConversationStore, 'getMessage'>;
  const services = createPluginSearchFixture({
    store: db.store as never,
    dataDirectory: root,
    resolveCredential: async () => null,
  });
  await services.initialize();
  const provider: SpeechProvider = {
    id: 'limea.minimax',
    listVoices: async () => [],
    synthesize: async () => Uint8Array.of(1),
    upload: async () => '',
    clone: async (input) => ({ voiceId: input.voiceId }),
  };
  const events: SpeechEvent[] = [];
  const service = createSpeechService({
    store,
    host: services.host,
    provider,
    readMimoReference: readMimoReferenceAudio,
    ...(mimoFetch ? { mimoFetch } : {}),
    dataDirectory: root,
    resolveCredential: async (ciphertext, binding) =>
      binding?.providerId === MIMO_PROVIDER_ID && ciphertext === 'sealed-mimo' ? 'test-mimo' : null,
    emit: (e) => events.push(e),
  });
  await service.initialize();
  t.after(async () => {
    await service.dispose();
    await services.dispose();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const register = (
    changes: Partial<SpeechChannelProvider> = {},
    descriptor: Record<string, unknown> = {},
  ) => {
    const p: SpeechChannelProvider = {
      id: 'test.speech.channel',
      checkConfig: () => ({ status: 'ready' }),
      validateConfig: () => ({ status: 'ready' }),
      synthesize: async () => ({ audio: Uint8Array.of(1, 2), format: 'mp3' }),
      ...changes,
    };
    services.host.registerSpeechBuiltin(
      p,
      speechDescriptorSchema.parse({
        id: p.id,
        name: 'Test speech',
        serviceType: 'local',
        serviceIdentity: p.id,
        schemaVersion: 1,
        fields: [],
        capabilities: {},
        ...descriptor,
      }),
    );
    return p;
  };
  const select = async (id: string, options: Record<string, string | number | boolean> = {}) => {
    const v = await service.channels();
    return service.saveChannel(
      {
        providerId: id,
        expectedRevision: v.revision,
        enabled: true,
        autoRead: false,
        streaming: false,
        options,
        secrets: {},
      },
      {},
    );
  };
  const terminal = async (id: string) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const e = events.find((e) => e.requestId === id && !['chunk', 'progress'].includes(e.type));
      if (e) return e;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('Missing terminal event');
  };
  return { root, db, store, service, services, events, register, select, terminal };
}

test('真实安装包贡献两个渠道，重启元数据一致，停用保留选中占位且不回退', async (t) => {
  const f = await fixture(t);
  const imported = await f.services.plugins.import(resolve('examples/speech-plugin'));
  assert.equal(imported.plugins.length, 1);
  assert.equal(f.services.host.speechProviders.size, 2);
  await f.services.plugins.enable('example.speech', true);
  let view = await f.service.channels();
  assert.equal(view.channels.length, 4);
  assert.equal(f.services.plugins.resources().length, 1);
  await f.select('example.speech.form', { frequency: 440, duration: 0.2, model: 'sine' });
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: 'test' });
  const result = await f.terminal(id);
  assert.equal(result.type, 'complete');
  if (result.type !== 'complete') return;
  const audio = await f.service.audio(result.cacheKey);
  assert.equal(audio.format, 'wav');
  assert.equal(Buffer.from(audio.base64, 'base64').toString('ascii', 0, 4), 'RIFF');
  await f.services.plugins.enable('example.speech', false);
  view = await f.service.channels();
  assert.equal(view.selectedProviderId, 'example.speech.form');
  assert.equal(
    view.channels.find((c) => c.descriptor.id === view.selectedProviderId)?.status,
    'disabled',
  );
  assert.equal(f.services.plugins.resources().length, 0);
  const muted = await f.service.savePreferences({
    expectedRevision: view.revision,
    enabled: false,
    autoRead: false,
    streaming: false,
  });
  assert.equal(muted.enabled, false);
  assert.equal(muted.selectedProviderId, 'example.speech.form');
  await assert.rejects(f.service.start({ requestId: crypto.randomUUID(), text: 'no fallback' }), {
    code: 'speech-provider-unavailable',
  });
  assert.equal((await f.service.audio(result.cacheKey)).base64, audio.base64);
});

test('音色档案固定所属渠道，编辑其他渠道或停用插件时不会更换合成引擎', async (t) => {
  const f = await fixture(t);
  await f.services.plugins.import(resolve('examples/speech-plugin'));
  await f.services.plugins.enable('example.speech', true);
  const profileId = crypto.randomUUID();
  let view = await f.service.channels();
  await f.service.saveChannel(
    {
      expectedRevision: view.revision,
      providerId: 'example.speech.form',
      enabled: true,
      autoRead: false,
      streaming: false,
      options: { frequency: 440, duration: 0.1, model: 'sine' },
      secrets: {},
      profile: { profileId, name: '本机音色' },
    },
    {},
  );
  let otherCalls = 0;
  f.register({
    synthesize: async () => {
      otherCalls++;
      return { audio: Uint8Array.of(1), format: 'mp3' };
    },
  });
  await f.select('test.speech.channel');
  const requestId = crypto.randomUUID();
  await f.service.start({ requestId, text: '试听', profileId });
  const result = await f.terminal(requestId);
  assert.equal(result.type, 'complete');
  assert.equal(otherCalls, 0);
  await f.services.plugins.enable('example.speech', false);
  view = await f.service.channels();
  assert.equal(view.profiles[0]?.name, '本机音色');
  assert.equal(
    view.channels.find((channel) => channel.descriptor.id === 'example.speech.form')?.status,
    'disabled',
  );
  await assert.rejects(
    f.service.start({ requestId: crypto.randomUUID(), text: '再试听', profileId }),
    { code: 'speech-provider-unavailable' },
  );
  assert.equal(otherCalls, 0);
});

test('启用卡片与语音开关分离，配置和密钥状态不会串到另一渠道', async (t) => {
  const f = await fixture(t);
  f.register();
  let v = await f.service.channels();
  assert.equal(v.enabled, false);
  assert.equal(v.selectedProviderId, 'limea.minimax');
  await f.select('test.speech.channel');
  v = await f.service.channels();
  assert.equal(v.selectedProviderId, 'test.speech.channel');
  assert.equal(
    v.channels.find((c) => c.descriptor.id === 'limea.minimax')?.configuration.credentials[
      'apiKey'
    ],
    false,
  );
  assert.equal(JSON.stringify(v).includes('ciphertext'), false);
});

test('宿主拒绝隐藏非法字段、未知凭据槽及旧版本写入', async (t) => {
  const f = await fixture(t);
  f.register(
    {},
    { fields: [{ key: 'amount', type: 'number', label: 'Amount', min: 1, max: 2, default: 1 }] },
  );
  let v = await f.select('test.speech.channel', { amount: 1 });
  for (const options of [{ amount: 3 }, { amount: 1, apiKey: 'do-not-persist' }])
    await assert.rejects(
      f.service.saveChannel(
        {
          providerId: v.selectedProviderId,
          expectedRevision: v.revision,
          enabled: true,
          autoRead: false,
          streaming: false,
          options,
          secrets: {},
        },
        {},
      ),
      { code: 'speech-config-invalid' },
    );
  await assert.rejects(
    f.service.saveChannel(
      {
        providerId: v.selectedProviderId,
        expectedRevision: v.revision,
        enabled: true,
        autoRead: false,
        streaming: false,
        options: { amount: 1 },
        secrets: { unknown: 'configured' },
      },
      { unknown: 'cipher' },
    ),
    { code: 'speech-config-invalid' },
  );
  await assert.rejects(
    f.service.saveChannel(
      {
        providerId: v.selectedProviderId,
        expectedRevision: 0,
        enabled: true,
        autoRead: false,
        streaming: false,
        options: { amount: 1 },
        secrets: {},
      },
      {},
    ),
    { code: 'speech-settings-conflict' },
  );
  v = await f.service.channels();
  assert.equal(
    v.channels.find((c) => c.descriptor.id === v.selectedProviderId)?.configuration.options[
      'amount'
    ],
    1,
  );
});

test('流式累计在未开启播放时仍受限，最终小结果不能掩盖超限', async (t) => {
  const f = await fixture(t);
  f.register(
    {
      async synthesize(input) {
        try {
          input.onChunk(new Uint8Array(SPEECH_MAX_AUDIO_BYTES));
          input.onChunk(Uint8Array.of(1));
        } catch {
          /* 模拟插件吞掉异常。 */
        }
        return { audio: Uint8Array.of(1), format: 'mp3' };
      },
    },
    { capabilities: { streaming: true } },
  );
  await f.select('test.speech.channel');
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: 'bounded' });
  assert.deepEqual(await f.terminal(id), {
    requestId: id,
    type: 'error',
    code: 'speech-response-too-large',
  });
  assert.equal(
    f.events.some((e) => e.type === 'chunk'),
    false,
  );
  assert.equal(f.db.store.listSpeechCache().length, 0);
  assert.equal(f.db.store.getSpeechTask(id)?.status, 'failed');
});

test('同一音频的流式与完整结果不重复相加', async (t) => {
  const f = await fixture(t);
  f.register(
    {
      async synthesize(input) {
        const audio = new Uint8Array(9 * 1024 * 1024);
        input.onChunk(audio);
        return { audio, format: 'mp3' };
      },
    },
    { capabilities: { streaming: true } },
  );
  await f.select('test.speech.channel');
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: 'bounded' });
  assert.equal((await f.terminal(id)).type, 'complete');
});

test('朗读和模型查询使用两个槽，同一类操作不扩大并发', async (t) => {
  const f = await fixture(t);
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>(),
    scan = Promise.withResolvers<void>();
  f.register(
    {
      async synthesize() {
        started.resolve();
        await release.promise;
        return { audio: Uint8Array.of(1), format: 'mp3' };
      },
      async listModels() {
        await scan.promise;
        return [{ value: 'a', label: 'A' }];
      },
    },
    { capabilities: { listModels: true } },
  );
  const v = await f.select('test.speech.channel');
  const c = v.channels.find((c) => c.descriptor.id === v.selectedProviderId)!;
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: 'first' });
  await started.promise;
  const query = f.service.action({
    providerId: c.descriptor.id,
    revision: c.configuration.revision,
    name: 'listModels',
    input: null,
  });
  await new Promise((r) => setImmediate(r));
  await assert.rejects(
    f.service.action({
      providerId: c.descriptor.id,
      revision: c.configuration.revision,
      name: 'listModels',
      input: null,
    }),
    { code: 'speech-query-busy' },
  );
  await assert.rejects(f.service.start({ requestId: crypto.randomUUID(), text: 'second' }), {
    code: 'speech-busy',
  });
  scan.resolve();
  assert.deepEqual(await query, [{ value: 'a', label: 'A' }]);
  release.resolve();
  assert.equal((await f.terminal(id)).type, 'complete');
});

test('共享音色查询只运行一次，取消一个订阅者不会停止另一个', async (t) => {
  const f = await fixture(t);
  const started = Promise.withResolvers<void>(),
    done = Promise.withResolvers<void>();
  let calls = 0;
  f.register(
    {
      async listVoices() {
        calls++;
        started.resolve();
        await done.promise;
        return [{ voiceId: 'v', name: 'V', kind: 'other', description: [], createdTime: null }];
      },
    },
    { capabilities: { listVoices: true } },
  );
  await f.select('test.speech.channel');
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const first = f.service.refreshVoices(a);
  void first.catch(() => {});
  await started.promise;
  const second = f.service.refreshVoices(b);
  await new Promise((r) => setImmediate(r));
  await f.service.cancel(a);
  await assert.rejects(first, { code: 'speech-cancelled' });
  done.resolve();
  assert.equal((await second).voices.length, 1);
  assert.equal(calls, 1);
});

test('带副作用的专属动作记录意图，参数和结果均由渠道校验，进度有界', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  f.register(
    {
      actions: {
        perform: {
          validateInput: (v) => v === 'allowed',
          validateOutput: (v) => v === true,
          async run(_input, context) {
            calls++;
            assert.equal(f.db.store.getSpeechTask(id)?.status, 'running');
            for (let i = 0; i < 100; i++)
              context.reportProgress({ fraction: i / 100, message: 'progress' });
            return true;
          },
        },
      },
    },
    {
      actions: [
        {
          name: 'perform',
          label: 'Perform',
          readOnly: false,
          timeoutMs: 1000,
          maxInputBytes: 128,
          maxOutputBytes: 128,
        },
      ],
    },
  );
  const v = await f.select('test.speech.channel');
  const c = v.channels.find((c) => c.descriptor.id === v.selectedProviderId)!;
  const id = crypto.randomUUID();
  await assert.rejects(
    f.service.action({
      providerId: c.descriptor.id,
      revision: c.configuration.revision,
      name: 'perform',
      input: 'denied',
    }),
    { code: 'speech-action-invalid' },
  );
  assert.equal(calls, 0);
  assert.equal(
    await f.service.action({
      requestId: id,
      providerId: c.descriptor.id,
      revision: c.configuration.revision,
      name: 'perform',
      input: 'allowed',
    }),
    true,
  );
  assert.equal(f.events.filter((e) => e.type === 'progress').length, 64);
  assert.equal(f.db.store.getSpeechTask(id)?.status, 'succeeded');
});

test('已选择文件引用持久化且绑定渠道，替换文件后拒绝读取', async (t) => {
  const f = await fixture(t);
  let used = 0;
  f.register(
    {
      actions: {
        read: {
          validateInput: (v) => typeof v === 'string',
          validateOutput: () => true,
          async run(reference, context) {
            await context.files.read(String(reference));
            used++;
            return true;
          },
        },
      },
    },
    {
      actions: [
        {
          name: 'read',
          label: 'Read',
          readOnly: true,
          timeoutMs: 1000,
          maxInputBytes: 256,
          maxOutputBytes: 128,
        },
      ],
    },
  );
  const v = await f.select('test.speech.channel');
  const c = v.channels.find((c) => c.descriptor.id === v.selectedProviderId)!;
  const file = join(f.root, 'selected.txt');
  await writeFile(file, 'chosen');
  const ref = await f.service.chooseFile(file);
  assert.equal(f.db.store.getSpeechFile(ref)?.providerId, c.descriptor.id);
  await f.service.action({
    providerId: c.descriptor.id,
    revision: c.configuration.revision,
    name: 'read',
    input: ref,
  });
  assert.equal(used, 1);
  await writeFile(file, 'changed contents');
  await assert.rejects(
    f.service.action({
      providerId: c.descriptor.id,
      revision: c.configuration.revision,
      name: 'read',
      input: ref,
    }),
    { code: 'speech-reference-invalid' },
  );
});

test('0016 升级保留原密文、绑定和音色目录，冻结迁移不修改', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-speech-upgrade-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const migrations = resolve('src/infrastructure/database/migrations'),
    old = join(root, 'old');
  await mkdir(old);
  const manifest = JSON.parse(await readFile(join(migrations, 'manifest.json'), 'utf8')) as {
    file: string;
    id: string;
  }[];
  const previous = manifest.filter((v) => v.id < '0017');
  await writeFile(join(old, 'manifest.json'), JSON.stringify(previous));
  for (const item of previous) await copyFile(join(migrations, item.file), join(old, item.file));
  let db = await openDatabase({ databasePath: join(root, 'db.sqlite'), migrationsDirectory: old });
  const ciphertext = 'opaque-bound-ciphertext';
  await db.store.saveSpeechState({
    expectedRevision: 0,
    state: {
      revision: 1,
      config: { ...DEFAULT_SPEECH_CONFIG, voiceId: 'old', enabled: true },
      credential: ciphertext,
    },
  });
  const scope = createHash('sha256').update(ciphertext).digest('hex');
  await db.store.replaceSpeechVoices({
    providerId: 'limea.minimax',
    credentialScope: scope,
    expectedRevision: 1,
    refreshedAt: 123,
    voices: [
      {
        providerId: 'limea.minimax',
        voiceId: 'old',
        name: 'Preserved voice',
        kind: 'cloned',
        description: [],
        createdTime: null,
      },
    ],
  });
  db.close();
  const connection = new DatabaseSync(join(root, 'db.sqlite'));
  connection.prepare('INSERT INTO speech_cache VALUES(?,?,?)').run('a'.repeat(64), 3, 12);
  connection.close();
  db = await openDatabase({
    databasePath: join(root, 'db.sqlite'),
    migrationsDirectory: migrations,
  });
  const library = db.store.getSpeechLibrary();
  assert.equal(library?.configurations['limea.minimax']?.credentials['apiKey'], ciphertext);
  assert.equal(library?.configurations['limea.minimax']?.options['voiceId'], 'old');
  assert.equal(library?.enabled, true);
  assert.equal(
    db.store.getSpeechVoiceCatalog({ providerId: 'limea.minimax', credentialScope: scope })
      .voices[0]?.name,
    'Preserved voice',
  );
  assert.deepEqual(
    db.store.listSpeechCache().map((e) => ({ ...e })),
    [{ cacheKey: 'a'.repeat(64), bytes: 3, usedAt: 12, format: 'mp3' }],
  );
  db.close();
});

test('服务条件变化清除旧凭据，不将旧密钥发送给新端点', async (t) => {
  const f = await fixture(t);
  f.register(
    {},
    {
      scopeFields: ['endpoint'],
      fields: [
        {
          key: 'endpoint',
          type: 'text',
          label: 'Endpoint',
          required: true,
          default: 'https://one.invalid',
        },
        { key: 'token', type: 'secret', label: 'Token', required: true, maxLength: 5 },
      ],
    },
  );
  const view = await f.service.channels();
  const first = {
    providerId: 'test.speech.channel',
    expectedRevision: view.revision,
    enabled: true,
    autoRead: false,
    streaming: false,
    options: { endpoint: 'https://one.invalid' },
    secrets: { token: 'configured' },
  };
  assert.equal(f.service.prepareChannel(first).secretLimits['token'], 5);
  const saved = await f.service.saveChannel(first, { token: 'opaque-ciphertext' });
  assert.equal(
    saved.channels.find((c) => c.descriptor.id === saved.selectedProviderId)?.configuration
      .credentials['token'],
    true,
  );
  const second = await f.service.saveChannel(
    {
      ...first,
      expectedRevision: saved.revision,
      options: { endpoint: 'https://two.invalid' },
      secrets: {},
    },
    {},
  );
  assert.equal(
    second.channels.find((c) => c.descriptor.id === second.selectedProviderId)?.configuration
      .credentials['token'],
    undefined,
  );
});

test('专属面板的标准音色、上传和复刻动作复用宿主链路，不要求 MiniMax 字段', async (t) => {
  const f = await fixture(t);
  f.register(
    {
      async listVoices() {
        return [
          { voiceId: 'v1', name: 'Voice', kind: 'other', description: [], createdTime: null },
        ];
      },
      async uploadReference(input, context) {
        const file = await context.files.read(input.reference);
        return { fileId: 'cloud:reference', name: file.name };
      },
      async cloneVoice(input) {
        return { voiceId: input.voiceId };
      },
    },
    {
      voiceField: 'speaker',
      fields: [{ key: 'speaker', type: 'text', label: 'Speaker', default: 'v0' }],
      capabilities: { listVoices: true, uploadReference: true, cloneVoice: true },
    },
  );
  const v = await f.select('test.speech.channel', { speaker: 'v0' });
  const c = v.channels.find((c) => c.descriptor.id === v.selectedProviderId)!;
  const invoke = (
    name: string,
    input: import('@limea/plugin-api').JsonValue,
    requestId = crypto.randomUUID(),
  ) =>
    f.service.action({
      requestId,
      providerId: c.descriptor.id,
      revision: c.configuration.revision,
      name,
      input,
    });
  const catalog = (await invoke('listVoices', null)) as { voices: { voiceId: string }[] };
  assert.equal(catalog.voices[0]?.voiceId, 'v1');
  const file = join(f.root, 'reference.wav');
  await writeFile(file, 'local reference');
  const reference = await f.service.chooseFile(file);
  const uploaded = (await invoke('uploadReference', { reference })) as { fileId: string };
  assert.equal(uploaded.fileId, 'cloud:reference');
  const requestId = crypto.randomUUID();
  assert.deepEqual(
    await invoke(
      'cloneVoice',
      { fileId: uploaded.fileId, voiceId: 'v2', text: 'hello' },
      requestId,
    ),
    { voiceId: 'v2' },
  );
  const intent = JSON.parse(f.db.store.getSpeechTask(requestId)!.input);
  assert.equal(intent.providerId, c.descriptor.id);
  assert.equal(intent.pluginDigest, 'builtin');
  assert.equal(intent.options.speaker, 'v0');
  assert.equal(
    (await f.service.channels()).channels.find((c) => c.descriptor.id === v.selectedProviderId)
      ?.configuration.options['speaker'],
    'v0',
  );
});

test('拒绝异步配置检查与失败的结构转换，不产生未处理拒绝或重置原配置', async (t) => {
  const f = await fixture(t);
  const p = f.register();
  const v = await f.select(p.id);
  const before = f.db.store.getSpeechLibrary();
  const entry = f.services.host.speechProviders.get(p.id)!;
  entry.descriptor.schemaVersion = 2;
  entry.provider.migrateConfig = (() =>
    Promise.reject(new Error('private diagnostic'))) as unknown as NonNullable<
    SpeechChannelProvider['migrateConfig']
  >;
  let view = await f.service.channels();
  assert.equal(
    view.channels.find((c) => c.descriptor.id === v.selectedProviderId)?.reason,
    'speech-config-migration-failed',
  );
  assert.deepEqual(f.db.store.getSpeechLibrary(), before);
  entry.descriptor.schemaVersion = 1;
  entry.provider.checkConfig = (() =>
    Promise.reject(
      new Error('private diagnostic'),
    )) as unknown as SpeechChannelProvider['checkConfig'];
  view = await f.service.channels();
  assert.equal(
    view.channels.find((c) => c.descriptor.id === v.selectedProviderId)?.status,
    'invalid',
  );
  await new Promise((r) => setImmediate(r));
});

test('插件忽略取消时保存未知结果并暂停后续准入，不把未确认副作用当成可重试', async (t) => {
  const f = await fixture(t);
  const started = Promise.withResolvers<void>();
  const p = f.register({
    async synthesize() {
      started.resolve();
      return new Promise(() => {});
    },
  });
  f.services.host.speechProviders.get(p.id)!.pluginId = 'example.external';
  await f.select(p.id);
  const requestId = crypto.randomUUID();
  await f.service.start({ requestId, text: 'unconfirmed' });
  await started.promise;
  await f.service.cancel(requestId);
  assert.equal(f.db.store.getSpeechTask(requestId)?.status, 'unknown');
  await assert.rejects(f.service.start({ requestId: crypto.randomUUID(), text: 'do not retry' }), {
    code: 'speech-provider-unavailable',
  });
});

test('未知插件错误即使符合命名格式也不回显，专属动作不保存原始输入', async (t) => {
  const f = await fixture(t);
  f.register(
    {
      async synthesize() {
        throw Object.assign(new Error('speech-private-key-value'), {
          code: 'speech-private-key-value',
        });
      },
      actions: {
        custom: {
          validateInput: () => true,
          validateOutput: () => true,
          async run() {
            return true;
          },
        },
      },
    },
    {
      actions: [
        {
          name: 'custom',
          label: 'Custom',
          readOnly: false,
          timeoutMs: 1000,
          maxInputBytes: 128,
          maxOutputBytes: 128,
        },
      ],
    },
  );
  const v = await f.select('test.speech.channel');
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: 'test' });
  assert.deepEqual(await f.terminal(id), {
    requestId: id,
    type: 'error',
    code: 'speech-operation-failed',
  });
  const actionId = crypto.randomUUID(),
    configuration = v.channels.find((c) => c.descriptor.id === v.selectedProviderId)!.configuration;
  await f.service.action({
    requestId: actionId,
    providerId: v.selectedProviderId,
    revision: configuration.revision,
    name: 'custom',
    input: { unknownSecret: 'do-not-save-this' },
  });
  assert.equal(f.db.store.getSpeechTask(actionId)!.input.includes('do-not-save-this'), false);
});

function referenceWave(value: number) {
  // One 16-bit, 24 kHz sample in a complete WAV container.
  const bytes = Buffer.from(
    'UklGRiYAAABXQVZFZm10IBAAAAABAAEAwF0AAIC7AAACABAAZGF0YQIAAAAAAA==',
    'base64',
  );
  bytes.writeInt16LE(value, 44);
  return bytes;
}

test('MiMo 样本随档案保存和备份，替换后避开旧缓存并保护在途快照', async (t) => {
  const firstAudio = referenceWave(100);
  const secondAudio = referenceWave(200);
  const sent: string[] = [];
  const f = await fixture(t, async (_url, init) => {
    const payload = JSON.parse(String(init?.body));
    sent.push(payload.audio.voice);
    return Response.json({
      choices: [
        { finish_reason: 'stop', message: { audio: { data: firstAudio.toString('base64') } } },
      ],
    });
  });
  const profileId = crypto.randomUUID();
  const path = join(f.root, 'voice.wav');
  await writeFile(path, firstAudio);
  const initial = await f.service.channels();
  const scope: MimoReferenceSelection = {
    providerId: MIMO_PROVIDER_ID,
    expectedRevision: initial.revision,
    profileId,
  };
  f.service.prepareMimoReference(scope);
  const first = await f.service.stageMimoReference(scope, path);
  const save = (reference: string, expectedRevision: number, id = profileId, withKey = false) =>
    f.service.saveChannel(
      {
        providerId: MIMO_PROVIDER_ID,
        expectedRevision,
        enabled: true,
        autoRead: false,
        streaming: true,
        options: { [MIMO_REFERENCE_FIELD]: reference },
        profile: { profileId: id, name: '本地录音' },
        secrets: withKey ? { apiKey: 'configured' } : {},
      },
      withKey ? { apiKey: 'sealed-mimo' } : {},
    );
  await assert.rejects(save(first, initial.revision, crypto.randomUUID()), {
    code: 'speech-reference-invalid',
  });
  assert.equal(f.db.store.getSpeechReferenceAudio(first, profileId), null);

  const view = await save(first, initial.revision, profileId, true);
  const channel = view.channels.find((entry) => entry.descriptor.id === MIMO_PROVIDER_ID)!;
  assert.equal(channel.status, 'ready');
  assert.equal(channel.configuration.options[MIMO_REFERENCE_FIELD], undefined);
  assert.equal(view.profiles[0]?.options[MIMO_REFERENCE_FIELD], first);
  assert.deepEqual(
    f.db.store.getSpeechReferenceAudio(first, profileId)?.audio,
    Uint8Array.from(firstAudio),
  );
  assert.equal(f.db.store.getSpeechReferenceAudio(first, crypto.randomUUID()), null);
  await rm(path);

  const backup = join(f.root, 'speech-backup.sqlite');
  await f.db.backup(backup);
  const restored = await openDatabase({
    databasePath: backup,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  try {
    assert.equal(
      restored.store.getSpeechLibrary()?.profiles[profileId]?.options[MIMO_REFERENCE_FIELD],
      first,
    );
    assert.deepEqual(
      restored.store.getSpeechReferenceAudio(first, profileId)?.audio,
      Uint8Array.from(firstAudio),
    );
  } finally {
    restored.close();
  }
  await f.service.initialize();
  const noProfile = crypto.randomUUID();
  await assert.rejects(f.service.start({ requestId: noProfile, text: '试音' }), {
    code: 'speech-reference-invalid',
  });
  assert.equal(f.db.store.getSpeechTask(noProfile), null);

  const reading = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  t.after(() => resume.resolve());
  const originalRead = f.store.getSpeechReferenceAudio;
  f.store.getSpeechReferenceAudio = async (reference, owner) => {
    if (reference === first) {
      reading.resolve();
      await resume.promise;
    }
    return originalRead(reference, owner);
  };
  const speak = async (requestId = crypto.randomUUID()) => {
    await f.service.start({ requestId, profileId, text: '试音' });
    const event = await f.terminal(requestId);
    assert.ok(event.type === 'complete', JSON.stringify(event));
    return event;
  };
  const active = speak();
  try {
    await Promise.race([reading.promise, active.then(() => assert.fail('请求应读取参考音频'))]);
    await writeFile(path, secondAudio);
    const second = await f.service.stageMimoReference(
      { ...scope, expectedRevision: view.revision },
      path,
    );
    const changed = await save(second, view.revision);
    assert.equal(changed.profiles[0]?.options[MIMO_REFERENCE_FIELD], second);
  } finally {
    resume.resolve();
  }
  const oldResult = await active;
  const newResult = await speak();
  assert.notEqual(oldResult.cacheKey, newResult.cacheKey);
  assert.deepEqual(
    sent,
    [firstAudio, secondAudio].map((bytes) => 'data:audio/wav;base64,' + bytes.toString('base64')),
  );
  assert.equal((await speak()).cached, true);
  assert.equal(sent.length, 2);
  await f.service.initialize();
  assert.equal(f.db.store.getSpeechReferenceAudio(first, profileId), null);
});

test('MiMo 拒绝非法音频，窗口取消使暂存与迟到选择都失效', async (t) => {
  const f = await fixture(t);
  const initial = await f.service.channels();
  const profileId = crypto.randomUUID();
  const scope: MimoReferenceSelection = {
    providerId: MIMO_PROVIDER_ID,
    expectedRevision: initial.revision,
    profileId,
  };
  const path = join(f.root, 'reference.wav');
  await writeFile(path, 'not a wave');
  await assert.rejects(f.service.stageMimoReference(scope, path), {
    code: 'speech-reference-invalid',
  });
  await writeFile(path, referenceWave(100).subarray(0, -1));
  await assert.rejects(f.service.stageMimoReference(scope, path), {
    code: 'speech-reference-invalid',
  });
  await writeFile(path, Buffer.alloc(MIMO_MAX_REFERENCE_BYTES + 1));
  await assert.rejects(f.service.stageMimoReference(scope, path), {
    code: 'speech-reference-invalid',
  });
  await writeFile(path, referenceWave(100));
  const selected = await f.service.stageMimoReference(scope, path);
  const late = assert.rejects(f.service.stageMimoReference(scope, path), {
    code: 'speech-cancelled',
  });
  await f.service.cancel();
  await late;
  await assert.rejects(
    f.service.saveChannel(
      {
        providerId: MIMO_PROVIDER_ID,
        expectedRevision: initial.revision,
        enabled: true,
        autoRead: false,
        streaming: true,
        options: { [MIMO_REFERENCE_FIELD]: selected },
        profile: { profileId, name: '已过期样本' },
        secrets: {},
      },
      {},
    ),
    { code: 'speech-reference-invalid' },
  );
  assert.equal(f.db.store.getSpeechReferenceAudio(selected, profileId), null);
  assert.deepEqual((await f.service.channels()).profiles, []);
});
