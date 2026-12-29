import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createModelSettingsStore } from './model-settings-store.ts';
import { getOffering } from '@limea/model-catalog';
import { listModelServices } from '../../application/models/model-service-catalog.ts';
import { canCallModelProfile } from '../../shared/models/model-endpoint.ts';
import type {
  ChatModelOption,
  ModelMetadataOverrides,
  ModelReasoningOverride,
  ModelSettingsView,
  SaveModelSettingsInput,
} from '../../shared/contracts/chat.ts';
import {
  effectiveInputSupport,
  formatContextTokens,
  modelMetadataSchema,
  previewReasoningPatch,
} from '../../shared/models/model-metadata.ts';

// createModelSettingsStore 返回匿名对象类型，测试用别名引用。
type ModelSettingsStore = ReturnType<typeof createModelSettingsStore>;
// 与 createModelSettingsStore 的 SecretStorage 参数同构；该接口未导出，本地等价声明。
type SecretStorageStub = {
  isEncryptionAvailable: () => boolean;
  encryptString: (value: string) => Buffer;
  decryptString: (value: Buffer) => string;
};
// 构造深嵌套非法 patch 用的链式对象。
type NestedChain = { child?: NestedChain };
// 自定义推理映射的 patch 在契约里是宽泛 JSON；断言处收窄到用例写入的形状。
type CustomPatch = { thinking: { budget_tokens: number } };

// 便捷入参刻意放宽为 Record：部分用例传入运行期非法字段，由 store 的 zod 校验
// 拒绝；类型收敛到 SaveModelSettingsInput 只发生在 store.save 边界一次。
function saveSingle(
  store: ModelSettingsStore,
  input: Record<string, unknown>,
  validateCurrent?: (view: ModelSettingsView) => void,
) {
  const { offeringId, settings, ...rest } = input;
  return store.save(
    {
      ...rest,
      providerId: typeof offeringId === 'string' ? offeringId.split('/')[0] : 'unavailable',
      defaultOfferingId: offeringId,
      models: [{ offeringId, settings: settings ?? {} }],
    } as SaveModelSettingsInput,
    validateCurrent,
  );
}

const errorCode =
  (code: string) =>
  (error: { name?: string; code?: string }): boolean =>
    error?.name === 'ModelSettingsError' && error.code === code;

const customReasoning: ModelReasoningOverride = {
  protocol: 'chat-completions',
  levels: ['low', 'high'],
  defaultLevel: 'high',
  allowOff: true,
  mapping: 'custom',
  patches: {
    low: { thinking: { type: 'enabled', budget_tokens: 2048 } },
    high: { thinking: { type: 'enabled', budget_tokens: 8192 } },
    off: { thinking: { type: 'disabled' } },
  },
};

test('百炼中国站拆分前的缺省 Chat 连接保留千问地址，新档案清空地址后用百炼', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const offeringId = 'alibaba-token-plan-cn/qwen4-max';
  const legacyURL = 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1';
  const newURL = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
  const raw = JSON.stringify({
    version: 5,
    activeProfileId: 'old',
    activeOfferingId: offeringId,
    profiles: [
      {
        profileId: 'old',
        name: '旧套餐',
        providerId: 'alibaba-token-plan-cn',
        protocol: 'chat-completions',
        defaultOfferingId: offeringId,
        models: [{ offeringId, settings: {} }],
        encryptedApiKey: storage.encryptString('old-test-key').toString('base64'),
      },
    ],
  });
  await writeFile(filePath, raw);
  assert.equal((await store.getView()).baseURL, legacyURL);
  assert.equal((await store.getConnection()).baseURL, legacyURL);
  assert.equal(await readFile(filePath, 'utf8'), raw);
  for (const [protocol, baseURL] of [
    ['chat-completions', ''],
    ['chat-completions', 'https://gateway.example.test/v1'],
    ['anthropic', ''],
  ]) {
    await saveSingle(store, { offeringId, protocol, baseURL, apiKey: 'new-test-key' });
  }
  const restarted = createModelSettingsStore({ filePath, storage });
  const profiles = (await restarted.getView()).profiles;
  assert.deepEqual(
    profiles.map((p) => p.baseURL),
    [legacyURL, newURL, 'https://gateway.example.test/v1', null],
  );
  for (const profile of profiles) {
    const result = await restarted.getConnection({ profileId: profile.profileId, offeringId });
    assert.equal(result.baseURL ?? null, profile.baseURL);
    assert.equal(result.apiKey, profile.profileId === 'old' ? 'old-test-key' : 'new-test-key');
  }
  await restarted.dispose();
});

test('目录移除模型后旧档案仍能读回参数和凭据，不改写文件或切换默认模型', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const offeringId = 'alibaba/qwen3-vl-235b-a22b';
  assert.equal(getOffering(offeringId), undefined);
  const record = {
    version: 4,
    activeProfileId: 'removed-model-profile',
    activeOfferingId: offeringId,
    profiles: [
      {
        profileId: 'removed-model-profile',
        name: '旧档案',
        providerId: 'alibaba',
        protocol: 'chat-completions',
        defaultOfferingId: offeringId,
        models: [
          { offeringId, settings: { temperature: 0.5 }, metadata: { reasoning: customReasoning } },
        ],
        encryptedApiKey: storage.encryptString('migration-test-only').toString('base64'),
      },
    ],
  };
  const raw = JSON.stringify(record);
  await writeFile(filePath, raw);
  const view = await store.getView();
  assert.equal(view.offeringId, offeringId);
  assert.equal(view.profiles[0].defaultOfferingId, offeringId);
  assert.deepEqual(view.profiles[0].models, record.profiles[0].models);
  const connection = await store.getConnection();
  assert.equal(connection.apiKey, 'migration-test-only');
  assert.deepEqual(connection.reasoningOverride, customReasoning);
  const channel = listModelServices()
    .flatMap((vendor) => vendor.channels)
    .find((item) => item.providerId === 'alibaba');
  assert.equal(canCallModelProfile(view.profiles[0], channel), false);
  assert.equal(await readFile(filePath, 'utf8'), raw);
});

test('能力和推理覆盖按档案、模型隔离，重启保留，当前连接投影推理映射', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const metadata: ModelMetadataOverrides = {
    contextWindow: 800999,
    input: { image: true, audio: false, video: true, pdf: true },
    nativeWebSearch: true,
    structuredOutput: false,
    reasoning: customReasoning,
  };
  const first = await store.save({
    providerId: 'same',
    protocol: 'chat-completions',
    defaultOfferingId: 'same/a',
    name: '第一套',
    apiKey: 'first-key',
    models: [
      { offeringId: 'same/a', settings: { maxOutputTokens: 512 }, metadata },
      { offeringId: 'same/b', settings: {} },
    ],
  });
  const second = await store.save({
    providerId: 'same',
    protocol: 'chat-completions',
    defaultOfferingId: 'same/a',
    name: '第二套',
    apiKey: 'second-key',
    makeActive: false,
    models: [{ offeringId: 'same/a', settings: {}, metadata: { input: { image: false } } }],
  });
  assert.deepEqual(second.profiles[0].models[0].metadata, metadata);
  assert.equal(second.profiles[0].models[1].metadata, undefined);
  assert.deepEqual(second.profiles[1].models[0].metadata, { input: { image: false } });
  const restarted = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await restarted.getView(), second);
  assert.deepEqual(await restarted.getConnection(), {
    offeringId: 'same/a',
    protocol: 'chat-completions',
    apiKey: 'first-key',
    settings: { maxOutputTokens: 512 },
    contextWindow: 800999,
    imageInputEnabled: true,
    nativeWebSearch: true,
    reasoningOverride: customReasoning,
  });
  const changedView = await restarted.getView();
  const lowPatch = changedView.profiles[0].models[0].metadata.reasoning.patches.low as CustomPatch;
  lowPatch.thinking.budget_tokens = 1;
  assert.equal(
    (
      (await restarted.getView()).profiles[0].models[0].metadata.reasoning.patches
        .low as CustomPatch
    ).thinking.budget_tokens,
    2048,
  );
  await restarted.save({
    profileId: first.activeProfileId,
    providerId: 'same',
    protocol: 'responses',
    defaultOfferingId: 'same/a',
    models: first.profiles[0].models,
  });
  assert.equal(
    (await restarted.getView()).profiles[0].models[0].metadata.reasoning.protocol,
    'chat-completions',
    '切协议不能静默改写已有映射',
  );
  assert.equal(previewReasoningPatch(customReasoning, 'high', 'responses'), null);
  await restarted.save({
    profileId: first.activeProfileId,
    providerId: 'same',
    protocol: 'responses',
    defaultOfferingId: 'same/a',
    models: [{ offeringId: 'same/a', settings: {}, metadata: { input: {} } }],
  });
  assert.equal(
    (await restarted.getView()).profiles[0].models[0].metadata,
    undefined,
    '恢复继承不能留下冻结的目录快照',
  );
  await restarted.dispose();
});

test('非法能力和推理映射在主进程被拒绝，不能改变已有设置', async (t) => {
  const { store, filePath } = await fixture(t);
  const first = await saveSingle(store, { offeringId: 'same/a', apiKey: 'key' });
  const before = await readFile(filePath, 'utf8');
  const nested: NestedChain = {};
  let cursor: NestedChain = nested;
  for (let index = 0; index < 10; index += 1) {
    cursor.child = {};
    cursor = cursor.child;
  }
  // 非法元数据清单：故意传入运行期非法值，由 zod 校验拒绝，不做契约形状声明。
  const invalid: unknown[] = [
    { contextWindow: 0 },
    { contextWindow: 1.5 },
    { input: { image: 'yes' } },
    { nativeWebSearch: 'yes' },
    { reasoning: { ...customReasoning, levels: ['low', 'low'] } },
    { reasoning: { ...customReasoning, defaultLevel: 'missing' } },
    { reasoning: { ...customReasoning, levels: ['off', 'high'] } },
    { reasoning: { ...customReasoning, patches: { ...customReasoning.patches, low: [] } } },
    ...[null, true, 12, 'high'].map((patch) => ({
      reasoning: { ...customReasoning, patches: { ...customReasoning.patches, low: patch } },
    })),
    {
      reasoning: {
        ...customReasoning,
        patches: { ...customReasoning.patches, low: { messages: [] } },
      },
    },
    {
      reasoning: {
        ...customReasoning,
        patches: { ...customReasoning.patches, low: { apiKey: 'secret' } },
      },
    },
    {
      reasoning: {
        ...customReasoning,
        patches: { ...customReasoning.patches, low: { temperature: 1 } },
      },
    },
    {
      reasoning: {
        ...customReasoning,
        patches: {
          ...customReasoning.patches,
          low: JSON.parse('{"thinking":{"__proto__":{"polluted":true}}}'),
        },
      },
    },
    {
      reasoning: {
        ...customReasoning,
        patches: { ...customReasoning.patches, low: { thinking: nested } },
      },
    },
    {
      reasoning: {
        ...customReasoning,
        patches: { ...customReasoning.patches, low: { thinking: '中'.repeat(3000) } },
      },
    },
    { reasoning: { ...customReasoning, patches: { low: {}, high: {} } } },
    { reasoning: { ...customReasoning, patches: { ...customReasoning.patches, unknown: {} } } },
    {
      reasoning: {
        ...customReasoning,
        mapping: 'openai-effort',
        protocol: 'anthropic',
        patches: undefined,
      },
    },
  ];
  for (const metadata of invalid) {
    await assert.rejects(
      store.save({
        profileId: first.activeProfileId,
        providerId: 'same',
        protocol: 'chat-completions',
        defaultOfferingId: 'same/a',
        models: [
          { offeringId: 'same/a', settings: {}, metadata: metadata as ModelMetadataOverrides },
        ],
      }),
      errorCode('invalid-model-settings'),
    );
    assert.equal(await readFile(filePath, 'utf8'), before);
  }
  const corrupted = JSON.parse(before);
  corrupted.profiles[0].models[0].metadata = { contextWindow: -1 };
  const corruptedText = JSON.stringify(corrupted);
  await writeFile(filePath, corruptedText);
  await assert.rejects(store.getView(), errorCode('model-settings-corrupt'));
  assert.equal(
    await readFile(filePath, 'utf8'),
    corruptedText,
    '读取无效新版本元数据不得覆盖原文件',
  );
});

test('目录输入缺失保持未知，显式关闭与继承不同，K/M 展示不丢保存整数', () => {
  // effectiveInputSupport 只读取目录项的 inputModalities，这里断言到契约类型。
  const model = { inputModalities: ['text', 'image'] } as ChatModelOption;
  assert.equal(effectiveInputSupport(model, undefined, 'image'), 'supported');
  assert.equal(effectiveInputSupport(model, undefined, 'audio'), 'unknown');
  assert.equal(effectiveInputSupport(model, { input: { image: false } }, 'image'), 'unsupported');
  assert.equal(effectiveInputSupport(model, { input: { audio: true } }, 'audio'), 'supported');
  assert.equal(formatContextTokens(800999), '800K');
  assert.equal(formatContextTokens(999999), '999K');
  assert.equal(formatContextTokens(1000000), '1M');
  assert.equal(formatContextTokens(1048576), '1M');
  assert.equal(formatContextTokens(1050000), '1M');
  assert.equal(formatContextTokens(1999999), '1M');
  assert.equal(formatContextTokens(2000000), '2M');
  assert.equal(modelMetadataSchema.parse({ contextWindow: 800999 }).contextWindow, 800999);
  assert.equal(modelMetadataSchema.parse({ contextWindow: 1050000 }).contextWindow, 1050000);
  assert.deepEqual(previewReasoningPatch(customReasoning, 'off'), {
    thinking: { type: 'disabled' },
  });
  const preset: ModelReasoningOverride = {
    protocol: 'chat-completions',
    levels: ['low', 'high'],
    defaultLevel: 'low',
    allowOff: true,
    mapping: 'openai-effort',
  };
  assert.deepEqual(previewReasoningPatch(preset, 'high'), { reasoning_effort: 'high' });
  assert.deepEqual(previewReasoningPatch({ ...preset, protocol: 'responses' }, 'off'), {
    reasoning: { effort: 'none' },
  });
  assert.equal(previewReasoningPatch(preset, 'missing'), null);
});

async function fixture(t: TestContext, fileName = 'model-settings.json') {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-settings-'));
  const encryptionKey = randomBytes(32);
  const secretState = { available: true, encryptFails: false, decryptFails: false };
  const storage: SecretStorageStub = {
    isEncryptionAvailable: () => secretState.available,
    encryptString(value) {
      if (secretState.encryptFails) throw new Error('Simulated encryption failure');
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', encryptionKey, nonce);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
    },
    decryptString(value) {
      if (secretState.decryptFails) throw new Error('Simulated decryption failure');
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString(
        'utf8',
      );
    },
  };
  const filePath = join(directory, fileName);
  const store = createModelSettingsStore({
    filePath,
    storage,
    resolveProviderId: (offeringId) =>
      offeringId.includes('/') ? offeringId.split('/')[0] : undefined,
  });
  t.after(async () => {
    await store.dispose();
    const cleanupTarget = resolve(directory);
    const fromTemporaryRoot = relative(resolve(tmpdir()), cleanupTarget);
    assert.ok(!fromTemporaryRoot.startsWith('..') && !fromTemporaryRoot.includes(sep));
    assert.ok(fromTemporaryRoot.startsWith('limea-model-settings-'));
    await rm(cleanupTarget, { recursive: true, force: true });
  });
  return { directory, filePath, storage, secretState, store };
}

test('空设置与首次配置有稳定编号，公开视图不返回密钥，重启后保留连接', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  assert.deepEqual(await store.getView(), {
    configured: false,
    offeringId: null,
    baseURL: null,
    settings: {},
    activeProfileId: null,
    profiles: [],
  });
  await assert.rejects(store.getConnection(), errorCode('model-not-configured'));
  const view = await saveSingle(store, {
    offeringId: 'provider/model',
    name: '  日常模型  ',
    apiKey: 'alpha-secret',
    baseURL: '  https://gateway.example.test/v1/  ',
    settings: { maxOutputTokens: 4096, temperature: 0 },
  });
  assert.equal(view.profiles.length, 1);
  const profile = view.profiles[0];
  assert.equal(view.configured, true);
  assert.equal(view.activeProfileId, profile.profileId);
  assert.equal(profile.name, '日常模型');
  assert.equal(profile.baseURL, 'https://gateway.example.test/v1/');
  assert.deepEqual(Object.keys(profile).sort(), [
    'baseURL',
    'defaultOfferingId',
    'models',
    'name',
    'profileId',
    'protocol',
    'providerId',
  ]);
  assert.ok(!JSON.stringify(view).includes('alpha-secret'));
  const raw = await readFile(filePath, 'utf8');
  assert.ok(!raw.includes('alpha-secret'));
  assert.equal(JSON.parse(raw).version, 5);
  const restarted = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await restarted.getView(), view);
  assert.deepEqual(await restarted.getConnection(), {
    offeringId: 'provider/model',
    protocol: 'chat-completions',
    apiKey: 'alpha-secret',
    baseURL: 'https://gateway.example.test/v1/',
    settings: { maxOutputTokens: 4096, temperature: 0 },
  });
  await restarted.dispose();
});

test('旧单配置读取不改写，首次修改升级版本且保持旧密钥和编号', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const legacy = JSON.stringify({
    version: 1,
    offeringId: 'legacy/model',
    encryptedApiKey: storage.encryptString('legacy-secret').toString('base64'),
    baseURL: 'http://localhost:8080/v1',
    settings: { temperature: 0.5 },
  });
  await writeFile(filePath, legacy);
  const view = await store.getView();
  assert.equal(view.activeProfileId, 'legacy-default');
  assert.equal(view.profiles[0].profileId, 'legacy-default');
  assert.equal((await store.getConnection()).apiKey, 'legacy-secret');
  assert.equal(await readFile(filePath, 'utf8'), legacy);
  const upgraded = await saveSingle(store, {
    profileId: 'legacy-default',
    offeringId: 'legacy/model',
    name: '旧模型',
    apiKey: '',
    baseURL: view.baseURL,
    settings: view.settings,
  });
  const record = JSON.parse(await readFile(filePath, 'utf8'));
  assert.equal(record.version, 5);
  assert.equal(record.profiles.length, 1);
  assert.equal(upgraded.activeProfileId, 'legacy-default');
  assert.equal(upgraded.profiles[0].name, '旧模型');
  assert.equal(upgraded.profiles[0].providerId, 'legacy');
  assert.equal(upgraded.profiles[0].protocol, 'chat-completions');
  assert.deepEqual(upgraded.profiles[0].models, [
    { offeringId: 'legacy/model', settings: { temperature: 0.5 } },
  ]);
  assert.equal((await store.getConnection()).apiKey, 'legacy-secret');
});

test('同一档案的多个模型共享密钥和接口，各自参数与活动选择重启后保留', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  // 省略 protocol 时由 store 的 zod 缺省为 chat-completions；显式 undefined 与省略等价。
  const saved = await store.save({
    providerId: 'shared',
    protocol: undefined,
    name: '日常模型',
    defaultOfferingId: 'shared/fast',
    models: [
      { offeringId: 'shared/fast', settings: { maxOutputTokens: 512, temperature: 0.2 } },
      { offeringId: 'shared/deep', settings: { maxOutputTokens: 8192, temperature: 0.8 } },
    ],
    apiKey: 'shared-secret',
    baseURL: 'https://shared.example.test/v1',
  });
  const profileId = saved.activeProfileId;
  assert.equal(saved.profiles.length, 1);
  assert.equal(saved.profiles[0].models.length, 2);
  assert.equal(saved.offeringId, 'shared/fast');
  assert.deepEqual(saved.settings, { maxOutputTokens: 512, temperature: 0.2 });
  const selected = await store.selectProfile(profileId, 'shared/deep');
  assert.equal(selected.offeringId, 'shared/deep');
  assert.deepEqual(selected.settings, { maxOutputTokens: 8192, temperature: 0.8 });
  assert.deepEqual(await store.getConnection(), {
    offeringId: 'shared/deep',
    protocol: 'chat-completions',
    apiKey: 'shared-secret',
    baseURL: 'https://shared.example.test/v1',
    settings: { maxOutputTokens: 8192, temperature: 0.8 },
  });
  const record = JSON.parse(await readFile(filePath, 'utf8'));
  assert.equal(record.version, 5);
  assert.equal(record.activeOfferingId, 'shared/deep');
  assert.equal(record.profiles.length, 1);
  assert.ok(!JSON.stringify(selected).includes('shared-secret'));
  assert.ok(!('encryptedApiKey' in selected.profiles[0]));
  const restarted = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await restarted.getView(), selected);
  assert.deepEqual(await restarted.getConnection(), await store.getConnection());
  const defaultSelection = await restarted.selectProfile(profileId);
  assert.equal(defaultSelection.offeringId, 'shared/fast');
  assert.equal((await restarted.getConnection()).apiKey, 'shared-secret');
  await restarted.dispose();
});

test('编辑档案保留清单内的活动模型，移除活动模型后改用档案默认', async (t) => {
  const { store } = await fixture(t);
  const saved = await store.save({
    providerId: 'shared',
    protocol: undefined,
    defaultOfferingId: 'shared/fast',
    apiKey: 'same-key',
    models: [
      { offeringId: 'shared/fast', settings: {} },
      { offeringId: 'shared/deep', settings: {} },
    ],
  });
  const profileId = saved.activeProfileId;
  await store.selectProfile(profileId, 'shared/deep');
  const updated = await store.save({
    profileId,
    providerId: 'shared',
    protocol: undefined,
    defaultOfferingId: 'shared/fast',
    makeActive: true,
    models: [
      { offeringId: 'shared/fast', settings: {} },
      { offeringId: 'shared/deep', settings: { temperature: 0.5 } },
    ],
  });
  assert.equal(updated.offeringId, 'shared/deep');
  assert.deepEqual(updated.settings, { temperature: 0.5 });
  const removed = await store.save({
    profileId,
    providerId: 'shared',
    protocol: undefined,
    defaultOfferingId: 'shared/new',
    makeActive: false,
    models: [
      { offeringId: 'shared/fast', settings: {} },
      { offeringId: 'shared/new', settings: { maxOutputTokens: 1024 } },
    ],
  });
  assert.equal(removed.offeringId, 'shared/new');
  assert.deepEqual(removed.settings, { maxOutputTokens: 1024 });
  assert.equal((await store.getConnection()).apiKey, 'same-key');
  const second = await saveSingle(store, {
    offeringId: 'second/model',
    apiKey: 'second-key',
    makeActive: true,
  });
  const editingInactive = await store.save({
    profileId,
    providerId: 'shared',
    protocol: undefined,
    defaultOfferingId: 'shared/new',
    makeActive: false,
    models: [{ offeringId: 'shared/new', settings: { maxOutputTokens: 2048 } }],
  });
  assert.equal(editingInactive.activeProfileId, second.activeProfileId);
  assert.equal(editingInactive.offeringId, 'second/model');
  assert.equal((await store.getConnection()).apiKey, 'second-key');
});

test('显式选择只能使用对应档案的成员，不会借用另一个档案的模型或密钥', async (t) => {
  const { store, filePath } = await fixture(t);
  await store.save({
    providerId: 'first',
    protocol: undefined,
    defaultOfferingId: 'first/one',
    apiKey: 'first-key',
    models: [
      { offeringId: 'first/one', settings: {} },
      { offeringId: 'first/two', settings: {} },
    ],
  });
  const view = await saveSingle(store, { offeringId: 'second/one', apiKey: 'second-key' });
  const [first, second] = view.profiles;
  const original = await readFile(filePath, 'utf8');
  await assert.rejects(
    store.selectProfile(first.profileId, 'second/one'),
    errorCode('model-profile-model-not-found'),
  );
  await assert.rejects(
    store.selectProfile(second.profileId, 'first/two'),
    errorCode('model-profile-model-not-found'),
  );
  await assert.rejects(
    store.selectProfile(first.profileId, 'missing'),
    errorCode('model-profile-model-not-found'),
  );
  await assert.rejects(
    store.selectProfile(first.profileId, ''),
    errorCode('invalid-model-settings'),
  );
  assert.equal(await readFile(filePath, 'utf8'), original);
  assert.equal((await store.getConnection()).apiKey, 'first-key');
  await store.selectProfile(first.profileId, 'first/two');
  assert.equal((await store.getConnection()).apiKey, 'first-key');
  await store.selectProfile(second.profileId);
  assert.equal((await store.getConnection()).apiKey, 'second-key');
});

test('旧多配置各自升级为单模型档案，密钥不同不合并，孤儿记录保留', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const legacy = JSON.stringify({
    version: 2,
    activeProfileId: 'second-profile',
    profiles: [
      {
        profileId: 'first-profile',
        name: '第一套',
        offeringId: 'same/model',
        encryptedApiKey: storage.encryptString('first-key').toString('base64'),
      },
      {
        profileId: 'second-profile',
        name: '第二套',
        offeringId: 'same/model',
        encryptedApiKey: storage.encryptString('second-key').toString('base64'),
        baseURL: 'https://second.example.test/v1',
        settings: { temperature: 0.6 },
      },
      {
        profileId: 'orphan-profile',
        name: '旧孤儿',
        offeringId: 'removed-model',
        encryptedApiKey: storage.encryptString('orphan-key').toString('base64'),
      },
    ],
  });
  await writeFile(filePath, legacy);
  const view = await store.getView();
  assert.equal(await readFile(filePath, 'utf8'), legacy);
  assert.equal(view.profiles.length, 3);
  assert.equal(view.profiles[0].providerId, 'same');
  assert.equal(view.profiles[0].protocol, 'chat-completions');
  assert.equal(view.profiles[1].providerId, 'same');
  assert.equal(view.profiles[1].protocol, 'chat-completions');
  assert.equal(view.profiles[2].providerId, 'unavailable');
  assert.deepEqual(view.profiles[1].models, [
    { offeringId: 'same/model', settings: { temperature: 0.6 } },
  ]);
  assert.equal(view.offeringId, 'same/model');
  assert.equal((await store.getConnection()).apiKey, 'second-key');
  await store.selectProfile('first-profile');
  assert.equal((await store.getConnection()).apiKey, 'first-key');
  const record = JSON.parse(await readFile(filePath, 'utf8'));
  assert.equal(record.version, 5);
  assert.equal(record.activeOfferingId, 'same/model');
  assert.equal(record.profiles.length, 3);
  assert.equal(record.profiles[2].providerId, 'unavailable');
  await store.selectProfile('orphan-profile');
  assert.equal((await store.getConnection()).apiKey, 'orphan-key');
  const restarted = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await restarted.getView(), await store.getView());
  await restarted.dispose();
});

test('旧 version 3 缺省协议固定 Chat，不按厂商推断协议或静默改写', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const legacy = JSON.stringify({
    version: 3,
    activeProfileId: 'anthropic-profile',
    activeOfferingId: 'anthropic/old-model',
    profiles: [
      {
        profileId: 'anthropic-profile',
        name: '旧协议',
        providerId: 'anthropic',
        defaultOfferingId: 'anthropic/old-model',
        models: [{ offeringId: 'anthropic/old-model', settings: {} }],
        encryptedApiKey: storage.encryptString('old-key').toString('base64'),
      },
    ],
  });
  await writeFile(filePath, legacy);
  const view = await store.getView();
  assert.equal(view.profiles[0].protocol, 'chat-completions');
  assert.equal((await store.getConnection()).protocol, 'chat-completions');
  assert.equal(await readFile(filePath, 'utf8'), legacy);
  await store.selectProfile('anthropic-profile');
  const record = JSON.parse(await readFile(filePath, 'utf8'));
  assert.equal(record.version, 5);
  assert.equal(record.profiles[0].protocol, 'chat-completions');
});

test('三个协议各自持久保存，重启和读取连接保留选择，策略可以拒绝未接通选用', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  for (const protocol of ['chat-completions', 'anthropic', 'responses']) {
    await saveSingle(store, {
      offeringId: 'provider/model',
      protocol,
      apiKey: `${protocol}-key`,
      name: protocol,
      makeActive: false,
    });
  }
  const view = await store.getView();
  assert.deepEqual(
    view.profiles.map((profile) => profile.protocol),
    ['chat-completions', 'anthropic', 'responses'],
  );
  assert.equal(view.activeProfileId, null);
  const restarted = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await restarted.getView(), view);
  const responsesProfile = view.profiles[2];
  const original = await readFile(filePath, 'utf8');
  await assert.rejects(
    restarted.selectProfile(responsesProfile.profileId, undefined, (current) => {
      const profile = current.profiles.find(
        (candidate) => candidate.profileId === responsesProfile.profileId,
      );
      if (profile.protocol !== 'chat-completions') throw new Error('protocol-not-enabled');
    }),
    { message: 'protocol-not-enabled' },
  );
  assert.equal(await readFile(filePath, 'utf8'), original);
  await restarted.selectProfile(view.profiles[0].profileId);
  assert.equal((await restarted.getConnection()).protocol, 'chat-completions');
  assert.equal((await restarted.getConnection()).apiKey, 'chat-completions-key');
  // The store preserves protocol faithfully; callable support belongs to the main-process policy and factory.
  await restarted.selectProfile(responsesProfile.profileId);
  assert.equal((await restarted.getConnection()).protocol, 'responses');
  assert.equal((await restarted.getConnection()).apiKey, 'responses-key');
  await restarted.dispose();
});

test('当前档案切换协议且不启用时停用，普通同协议编辑保持活动选择', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const initial = await store.save({
    providerId: 'provider',
    protocol: 'chat-completions',
    defaultOfferingId: 'provider/first',
    apiKey: 'shared-key',
    models: [
      { offeringId: 'provider/first', settings: {} },
      { offeringId: 'provider/second', settings: {} },
    ],
  });
  const profileId = initial.activeProfileId;
  await store.selectProfile(profileId, 'provider/second');
  const ordinaryEdit = await store.save({
    profileId,
    providerId: 'provider',
    protocol: 'chat-completions',
    defaultOfferingId: 'provider/first',
    makeActive: false,
    models: [
      { offeringId: 'provider/first', settings: {} },
      { offeringId: 'provider/second', settings: { temperature: 0.3 } },
    ],
  });
  assert.equal(ordinaryEdit.activeProfileId, profileId);
  assert.equal(ordinaryEdit.offeringId, 'provider/second');
  const changed = await store.save({
    profileId,
    providerId: 'provider',
    protocol: 'responses',
    defaultOfferingId: 'provider/first',
    makeActive: false,
    models: ordinaryEdit.profiles[0].models,
  });
  assert.equal(changed.profiles[0].protocol, 'responses');
  assert.equal(changed.activeProfileId, null);
  assert.equal(changed.offeringId, null);
  assert.equal(changed.configured, false);
  await assert.rejects(store.getConnection(), errorCode('model-not-configured'));
  const record = JSON.parse(await readFile(filePath, 'utf8'));
  assert.equal(record.activeProfileId, null);
  assert.equal(record.activeOfferingId, null);
  const restarted = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await restarted.getView(), changed);
  const restoredProtocol = await restarted.save({
    profileId,
    providerId: 'provider',
    protocol: 'chat-completions',
    defaultOfferingId: 'provider/first',
    makeActive: true,
    models: changed.profiles[0].models,
  });
  assert.equal(restoredProtocol.offeringId, 'provider/first');
  assert.equal((await restarted.getConnection()).apiKey, 'shared-key');
  await restarted.dispose();
});

test('非活动档案改协议不影响当前档案，非法协议不改写文件', async (t) => {
  const { store, filePath } = await fixture(t);
  const first = await saveSingle(store, { offeringId: 'first/model', apiKey: 'first-key' });
  const second = await saveSingle(store, { offeringId: 'second/model', apiKey: 'second-key' });
  const secondId = second.profiles[1].profileId;
  const changed = await saveSingle(store, {
    profileId: secondId,
    offeringId: 'second/model',
    protocol: 'anthropic',
    makeActive: false,
  });
  assert.equal(changed.activeProfileId, first.activeProfileId);
  assert.equal((await store.getConnection()).apiKey, 'first-key');
  const original = await readFile(filePath, 'utf8');
  await assert.rejects(
    saveSingle(store, { profileId: secondId, offeringId: 'second/model', protocol: 'auto' }),
    errorCode('invalid-model-settings'),
  );
  assert.equal(await readFile(filePath, 'utf8'), original);
});

test('空列表、重复模型、默认模型不在清单和非法模型参数不能保存', async (t) => {
  const { store, filePath } = await fixture(t);
  const saved = await saveSingle(store, { offeringId: 'provider/model', apiKey: 'protected-key' });
  const original = await readFile(filePath, 'utf8');
  const base = {
    profileId: saved.activeProfileId,
    providerId: 'provider',
    defaultOfferingId: 'provider/model',
  };
  const invalidInputs = [
    { models: [] },
    {
      models: [
        { offeringId: 'provider/model', settings: {} },
        { offeringId: 'provider/model', settings: {} },
      ],
    },
    { models: [{ offeringId: 'provider/other', settings: {} }] },
    { models: [{ offeringId: 'provider/model', settings: { temperature: -1 } }] },
    { models: [{ offeringId: 'provider/model' }] },
    { models: [{ offeringId: 'provider/model', settings: {}, unexpected: true }] },
  ];
  for (const input of invalidInputs) {
    // 输入缺省 protocol 且 models 形状多变，类型上断言一次契约类型。
    await assert.rejects(
      store.save({ ...base, ...input } as SaveModelSettingsInput),
      errorCode('invalid-model-settings'),
    );
  }
  assert.equal(await readFile(filePath, 'utf8'), original);
  assert.equal((await store.getConnection()).apiKey, 'protected-key');
});

test('新持久格式拒绝清单或活动选择的悬空引用', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const profile = {
    profileId: 'one',
    name: '第一套',
    providerId: 'provider',
    defaultOfferingId: 'provider/model',
    models: [{ offeringId: 'provider/model', settings: {} }],
    encryptedApiKey: storage.encryptString('key').toString('base64'),
  };
  const valid = {
    version: 3,
    activeProfileId: 'one',
    activeOfferingId: 'provider/model',
    profiles: [profile],
  };
  const invalidRecords = [
    { ...valid, activeOfferingId: 'provider/other' },
    { ...valid, activeOfferingId: null },
    { ...valid, activeProfileId: null },
    { ...valid, profiles: [{ ...profile, defaultOfferingId: 'provider/other' }] },
    { ...valid, profiles: [{ ...profile, models: [] }] },
    { ...valid, profiles: [{ ...profile, models: [profile.models[0], profile.models[0]] }] },
  ];
  for (const record of invalidRecords) {
    await writeFile(filePath, JSON.stringify(record));
    await assert.rejects(store.getView(), errorCode('model-settings-corrupt'));
  }
  await writeFile(
    filePath,
    JSON.stringify({ ...valid, activeProfileId: null, activeOfferingId: null }),
  );
  const inactive = await store.getView();
  assert.equal(inactive.configured, false);
  assert.equal(inactive.profiles.length, 1);
});

test('角色固定模型跨重启和全局编辑保留，失效后仍可单独清除', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const global = await saveSingle(store, { offeringId: 'global/model', apiKey: 'global-key' });
  const saved = await saveSingle(store, { offeringId: 'role/model', apiKey: 'role-key' });
  const roleProfile = saved.profiles.find((profile) => profile.providerId === 'role')!;
  const selection = { profileId: roleProfile.profileId, offeringId: 'role/model' };
  assert.equal(await store.getTeamReplyModel('assistant'), null);
  await store.setTeamReplyModel('assistant', selection, async (view, checked) => {
    assert.equal(view.activeProfileId, global.activeProfileId);
    assert.deepEqual(checked, selection);
  });
  await assert.rejects(
    store.setTeamReplyModel('assistant', { ...selection, offeringId: 'role/missing' }, async () => {
      throw new Error('模型不可用');
    }),
    /模型不可用/,
  );
  await saveSingle(store, { profileId: global.activeProfileId, offeringId: 'global/next' });
  const reopened = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await reopened.getTeamReplyModel('assistant'), selection);
  assert.equal(await reopened.getTeamReplyModel('member'), null);
  assert.equal((await reopened.getConnection()).offeringId, 'global/next');
  await reopened.removeProfile(roleProfile.profileId);
  assert.deepEqual(await reopened.getTeamReplyModel('assistant'), selection);
  await assert.rejects(reopened.getConnection(selection), errorCode('model-not-configured'));
  await reopened.setTeamReplyModel('assistant', null, async () => assert.fail('清除无需校验模型'));
  assert.equal(await reopened.getTeamReplyModel('assistant'), null);
});

test('新增必须填写自己的密钥，空密钥只沿用同一个配置的密钥', async (t) => {
  const { store } = await fixture(t);
  const first = await saveSingle(store, { offeringId: 'first/model', apiKey: 'first-secret' });
  const firstId = first.activeProfileId;
  await assert.rejects(
    saveSingle(store, { offeringId: 'second/model', apiKey: '' }),
    errorCode('api-key-required'),
  );
  await assert.rejects(
    saveSingle(store, { offeringId: 'second/model' }),
    errorCode('api-key-required'),
  );
  assert.equal((await store.getView()).profiles.length, 1);
  const second = await saveSingle(store, { offeringId: 'second/model', apiKey: 'second-secret' });
  assert.equal(second.activeProfileId, firstId);
  const secondId = second.profiles[1].profileId;
  await saveSingle(store, {
    profileId: firstId,
    offeringId: 'first/new-model',
    apiKey: '',
    name: '第一套',
  });
  assert.equal((await store.getConnection()).apiKey, 'first-secret');
  await store.selectProfile(secondId);
  assert.equal((await store.getConnection()).apiKey, 'second-secret');
  await saveSingle(store, { profileId: secondId, offeringId: 'second/model', name: '第二套' });
  assert.equal((await store.getConnection()).apiKey, 'second-secret');
});

test('并发新增按顺序写入且没有覆盖，读取等待已接受的修改', async (t) => {
  const { store } = await fixture(t);
  const writes = Array.from({ length: 16 }, (_, index) =>
    saveSingle(store, {
      offeringId: `provider/model-${index}`,
      apiKey: `key-${index}`,
      name: `配置 ${index}`,
      makeActive: false,
    }),
  );
  const afterAcceptedWrites = store.getView();
  const results = await Promise.all(writes);
  const view = await afterAcceptedWrites;
  assert.deepEqual(
    results.map((result) => result.profiles.length),
    Array.from({ length: 16 }, (_, index) => index + 1),
  );
  assert.equal(view.profiles.length, 16);
  assert.equal(new Set(view.profiles.map((profile) => profile.profileId)).size, 16);
  assert.deepEqual(
    view.profiles.map((profile) => profile.name),
    Array.from({ length: 16 }, (_, index) => `配置 ${index}`),
  );
  assert.equal(view.activeProfileId, null);
  assert.equal(view.configured, false);
  const selection = store.selectProfile(view.profiles[15].profileId);
  const connectionRead = store.getConnection();
  await selection;
  assert.equal((await connectionRead).apiKey, 'key-15');
});

test('队列内保存校验观察到前序选用操作的最新当前配置', async (t) => {
  const { store } = await fixture(t);
  await saveSingle(store, { offeringId: 'first/model', apiKey: 'first-key' });
  const view = await saveSingle(store, { offeringId: 'second/model', apiKey: 'second-key' });
  const [first, second] = view.profiles;
  const selecting = store.selectProfile(second.profileId);
  let observed: ModelSettingsView | undefined;
  const saving = saveSingle(
    store,
    {
      profileId: first.profileId,
      offeringId: 'first/updated',
      apiKey: 'updated-key',
      makeActive: false,
    },
    (current) => {
      observed = current;
      assert.equal(current.activeProfileId, second.profileId);
      assert.equal(current.offeringId, 'second/model');
    },
  );
  await Promise.all([selecting, saving]);
  assert.equal(observed.profiles[0].defaultOfferingId, 'first/model');
  assert.equal((await store.getView()).profiles[0].defaultOfferingId, 'first/updated');
  assert.equal((await store.getConnection()).apiKey, 'second-key');
});

test('队列内策略拒绝保存和选用时不会加密、改写文件或改变密钥', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  await saveSingle(store, { offeringId: 'first/model', apiKey: 'first-key' });
  const view = await saveSingle(store, { offeringId: 'second/model', apiKey: 'second-key' });
  const [first, second] = view.profiles;
  const original = await readFile(filePath, 'utf8');
  const encrypt = storage.encryptString;
  let encryptCalls = 0;
  storage.encryptString = (value) => {
    encryptCalls += 1;
    return encrypt(value);
  };
  const rejectCurrent = (current: ModelSettingsView) => {
    assert.equal(current.activeProfileId, first.profileId);
    throw new Error('policy-blocked');
  };
  await assert.rejects(
    saveSingle(
      store,
      {
        profileId: first.profileId,
        offeringId: 'first/changed',
        apiKey: 'changed-key',
      },
      rejectCurrent,
    ),
    { message: 'policy-blocked' },
  );
  await assert.rejects(store.selectProfile(second.profileId, undefined, rejectCurrent), {
    message: 'policy-blocked',
  });
  assert.equal(encryptCalls, 0);
  assert.equal(await readFile(filePath, 'utf8'), original);
  assert.deepEqual(await store.getView(), view);
  assert.equal((await store.getConnection()).apiKey, 'first-key');
});

test('队列内选用校验观察到前序保存更新后的模型而非调用前的快照', async (t) => {
  const { store } = await fixture(t);
  const view = await saveSingle(store, { offeringId: 'provider/old-model', apiKey: 'same-key' });
  const profileId = view.activeProfileId;
  const saving = saveSingle(store, {
    profileId,
    offeringId: 'provider/new-model',
    makeActive: false,
  });
  let observedOffering: string | undefined;
  const selecting = store.selectProfile(profileId, undefined, (current) => {
    observedOffering = current.profiles.find(
      (profile) => profile.profileId === profileId,
    ).defaultOfferingId;
    assert.equal(observedOffering, 'provider/new-model');
  });
  await Promise.all([saving, selecting]);
  assert.equal(observedOffering, 'provider/new-model');
  assert.equal((await store.getConnection()).offeringId, 'provider/new-model');
  assert.equal((await store.getConnection()).apiKey, 'same-key');
});

test('未知编号不能新增或选用，删除当前配置不会自动切到别的密钥', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  await saveSingle(store, { offeringId: 'first/model', apiKey: 'first-secret' });
  await saveSingle(store, {
    offeringId: 'second/model',
    apiKey: 'second-secret',
    makeActive: true,
  });
  const view = await saveSingle(store, {
    offeringId: 'third/model',
    apiKey: 'third-secret',
    makeActive: false,
  });
  const [first, second, third] = view.profiles;
  const snapshot = await readFile(filePath, 'utf8');
  await assert.rejects(
    saveSingle(store, { profileId: 'missing', offeringId: 'other/model', apiKey: 'ignored' }),
    errorCode('model-profile-not-found'),
  );
  await assert.rejects(store.selectProfile('missing'), errorCode('model-profile-not-found'));
  await assert.rejects(store.removeProfile('missing'), errorCode('model-profile-not-found'));
  assert.equal(await readFile(filePath, 'utf8'), snapshot);
  await store.removeProfile(first.profileId);
  assert.equal((await store.getView()).activeProfileId, second.profileId);
  const removedActive = await store.removeProfile(second.profileId);
  assert.equal(removedActive.activeProfileId, null);
  assert.equal(removedActive.configured, false);
  assert.equal(removedActive.profiles[0].profileId, third.profileId);
  await assert.rejects(store.getConnection(), errorCode('model-not-configured'));
  const restarted = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await restarted.getView(), removedActive);
  const selected = await restarted.selectProfile(third.profileId);
  assert.equal(selected.activeProfileId, third.profileId);
  assert.equal((await restarted.getConnection()).apiKey, 'third-secret');
  await restarted.dispose();
});

test('清除与新增共享队列，损坏文件可以清除后恢复', async (t) => {
  const { store, filePath } = await fixture(t);
  await saveSingle(store, { offeringId: 'before/model', apiKey: 'before-key' });
  const clearing = store.clear();
  const saving = saveSingle(store, { offeringId: 'after/model', apiKey: 'after-key' });
  await clearing;
  await saving;
  assert.deepEqual(
    (await store.getView()).profiles.map((profile) => profile.defaultOfferingId),
    ['after/model'],
  );
  await writeFile(filePath, '{broken');
  await assert.rejects(store.getView(), errorCode('model-settings-corrupt'));
  await store.clear();
  assert.equal((await store.getView()).profiles.length, 0);
  await assert.rejects(readFile(filePath), { code: 'ENOENT' });
  await saveSingle(store, { offeringId: 'recovered/model', apiKey: 'recovered-key' });
  assert.equal((await store.getConnection()).apiKey, 'recovered-key');
});

test('字段、接口地址和参数失败不改变已经保存的配置', async (t) => {
  const { store, filePath } = await fixture(t);
  const view = await saveSingle(store, { offeringId: 'stable/model', apiKey: 'stable-key' });
  const original = await readFile(filePath, 'utf8');
  const invalidInputs = [
    { offeringId: '' },
    { name: '   ' },
    { profileId: '' },
    { makeActive: 'yes' },
    { apiKey: 'line\nbreak' },
    { apiKey: '中文密钥' },
    { unexpected: true },
    { settings: { temperature: 2.1 } },
    { settings: { maxOutputTokens: 1.5 } },
    { settings: { maxOutputTokens: 0 } },
    { settings: { extra: true } },
    { baseURL: 'bad URL' },
    { baseURL: 'ftp://example.test' },
    { baseURL: 'https://user:password@example.test' },
    { baseURL: 'https://example.test?key=secret' },
    { baseURL: 'https://example.test/#fragment' },
  ];
  for (const input of invalidInputs) {
    await assert.rejects(
      saveSingle(store, { profileId: view.activeProfileId, offeringId: 'stable/model', ...input }),
      errorCode('invalid-model-settings'),
    );
  }
  assert.equal(await readFile(filePath, 'utf8'), original);
  const blankAddress = await saveSingle(store, {
    profileId: view.activeProfileId,
    offeringId: 'stable/model',
    baseURL: ' ',
  });
  assert.equal(blankAddress.baseURL, null);
});

test('持久格式拒绝非法参数、重复编号和悬空当前编号', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const profile = {
    profileId: 'one',
    name: '第一套',
    offeringId: 'one/model',
    encryptedApiKey: storage.encryptString('key').toString('base64'),
  };
  const invalidRecords = [
    { version: 2, activeProfileId: 'missing', profiles: [profile] },
    { version: 2, activeProfileId: 'one', profiles: [profile, profile] },
    {
      version: 2,
      activeProfileId: 'one',
      profiles: [{ ...profile, settings: { temperature: 10 } }],
    },
    { version: 2, activeProfileId: 'one', profiles: [{ ...profile, encryptedApiKey: '@invalid' }] },
    {
      version: 2,
      activeProfileId: 'one',
      profiles: [{ ...profile, baseURL: 'https://example.test?secret=key' }],
    },
    {
      version: 1,
      offeringId: 'one/model',
      encryptedApiKey: profile.encryptedApiKey,
      settings: { maxOutputTokens: -1 },
    },
    { version: 3, activeProfileId: null, profiles: [] },
  ];
  for (const value of invalidRecords) {
    await writeFile(filePath, JSON.stringify(value));
    await assert.rejects(store.getView(), errorCode('model-settings-corrupt'));
    await assert.rejects(store.getConnection(), errorCode('model-settings-corrupt'));
  }
});

test('系统密钥保护故障不隐藏配置列表，也不覆盖已保存密钥', async (t) => {
  const { store, filePath, secretState } = await fixture(t);
  const originalView = await saveSingle(store, {
    offeringId: 'protected/model',
    apiKey: 'protected-key',
  });
  const originalRaw = await readFile(filePath, 'utf8');
  secretState.available = false;
  assert.deepEqual(await store.getView(), originalView);
  await assert.rejects(store.getConnection(), errorCode('secure-storage-unavailable'));
  await assert.rejects(
    saveSingle(store, {
      profileId: originalView.activeProfileId,
      offeringId: 'protected/model',
      apiKey: 'changed-key',
    }),
    errorCode('secure-storage-unavailable'),
  );
  await assert.rejects(
    saveSingle(store, {
      profileId: originalView.activeProfileId,
      offeringId: 'protected/model',
      apiKey: '',
    }),
    errorCode('secure-storage-unavailable'),
  );
  assert.equal(await readFile(filePath, 'utf8'), originalRaw);
  secretState.available = true;
  secretState.decryptFails = true;
  await assert.rejects(store.getConnection(), errorCode('model-key-unavailable'));
  await assert.rejects(
    saveSingle(store, { profileId: originalView.activeProfileId, offeringId: 'protected/model' }),
    errorCode('model-key-unavailable'),
  );
  secretState.decryptFails = false;
  secretState.encryptFails = true;
  await assert.rejects(
    saveSingle(store, { offeringId: 'new/model', apiKey: 'new-key' }),
    errorCode('model-key-encryption-failed'),
  );
  assert.equal(await readFile(filePath, 'utf8'), originalRaw);
  secretState.encryptFails = false;
  assert.equal((await store.getConnection()).apiKey, 'protected-key');
});

test('写入失败清除临时文件，失败不阻塞队列中随后接受的写入', async (t) => {
  const { store, filePath, directory, storage } = await fixture(t);
  const encrypt = storage.encryptString;
  // Create the conflicting directory after the store has read the old file and before atomic rename.
  storage.encryptString = (value) => {
    mkdirSync(filePath);
    return encrypt(value);
  };
  await assert.rejects(
    saveSingle(store, { offeringId: 'blocked/model', apiKey: 'blocked-key' }),
    errorCode('model-settings-write-failed'),
  );
  await assert.rejects(store.getView(), errorCode('model-settings-read-failed'));
  await assert.rejects(store.clear(), errorCode('model-settings-write-failed'));
  assert.ok((await readdir(directory)).every((name) => !name.endsWith('.tmp')));
  storage.encryptString = encrypt;
  await rmdir(filePath);
  const saved = await saveSingle(store, { offeringId: 'after/model', apiKey: 'after-key' });
  assert.equal(saved.profiles.length, 1);
  assert.equal((await store.getConnection()).apiKey, 'after-key');
  assert.ok((await readdir(directory)).every((name) => !name.endsWith('.tmp')));
});

test('退出排空已接受的修改，拒绝新的修改且可以重复退出', async (t) => {
  const { store, filePath, storage } = await fixture(t);
  const writes = Array.from({ length: 6 }, (_, index) =>
    saveSingle(store, {
      offeringId: `provider/model-${index}`,
      apiKey: `key-${index}`,
      makeActive: index === 5,
    }),
  );
  const failedWrite = saveSingle(store, { offeringId: 'missing-key/model' });
  const failedWriteCheck = assert.rejects(failedWrite, errorCode('api-key-required'));
  const disposed = store.dispose();
  assert.equal(store.dispose(), disposed);
  await assert.rejects(
    saveSingle(store, { offeringId: 'late/model', apiKey: 'late-key' }),
    errorCode('model-settings-disposed'),
  );
  await assert.rejects(store.selectProfile('late'), errorCode('model-settings-disposed'));
  await assert.rejects(store.removeProfile('late'), errorCode('model-settings-disposed'));
  await assert.rejects(store.clear(), errorCode('model-settings-disposed'));
  await disposed;
  await Promise.all(writes);
  await failedWriteCheck;
  const persistedView = await store.getView();
  assert.equal(persistedView.profiles.length, 6);
  assert.equal((await store.getConnection()).apiKey, 'key-5');
  const restarted = createModelSettingsStore({ filePath, storage });
  assert.deepEqual(await restarted.getView(), persistedView);
  await restarted.dispose();
});

test('子代理解析指定模型不切换主会话所选档案，已删除的指定模型不得回落', async (t) => {
  const { store } = await fixture(t);
  const offeringId = 'deepseek/deepseek-flash';
  const first = await saveSingle(store, {
    name: 'main',
    offeringId,
    protocol: 'chat-completions',
    apiKey: 'first-only-for-test',
  });
  const mainProfile = first.activeProfileId!;
  const second = await saveSingle(store, {
    name: 'child',
    offeringId,
    protocol: 'chat-completions',
    apiKey: 'second-only-for-test',
  });
  const childProfile = second.profiles.find((p) => p.name === 'child')!.profileId;
  await store.selectProfile(mainProfile, offeringId);
  const before = await store.getView();
  const chosen = await store.getConnection({ profileId: childProfile, offeringId });
  assert.equal(chosen.apiKey, 'second-only-for-test');
  assert.equal((await store.getConnection()).apiKey, 'first-only-for-test');
  assert.deepEqual(await store.getView(), before);
  await assert.rejects(
    store.getConnection({ profileId: 'deleted', offeringId }),
    errorCode('model-not-configured'),
  );
  assert.deepEqual(await store.getView(), before);
});
