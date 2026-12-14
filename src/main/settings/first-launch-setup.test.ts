import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DEFAULT_APPEARANCE_SETTINGS } from '../../shared/contracts/appearance.ts';
import type { MemorySettings, MemorySettingsInput } from '../../shared/contracts/memory.ts';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import { createAppearanceSettingsStore } from './appearance-settings-store.ts';
import { createFirstLaunchSetup } from './first-launch-setup.ts';
import { openFirstLaunchState } from './first-launch-state.ts';
import { createUserProfileStore } from './user-profile-store.ts';

async function dataDirectory(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-first-launch-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

async function fixture(
  t: TestContext,
  overrides: Partial<Parameters<typeof createFirstLaunchSetup>[0]> = {},
) {
  const directory = await dataDirectory(t);
  const state = await openFirstLaunchState(directory);
  const profile = createUserProfileStore({
    filePath: join(directory, 'settings', 'user-profile.json'),
    avatarPath: join(directory, 'settings', 'avatar.png'),
    coverPath: join(directory, 'settings', 'cover.webp'),
  });
  const appearance = createAppearanceSettingsStore({
    filePath: join(directory, 'settings', 'appearance.json'),
  });
  const setup = createFirstLaunchSetup({
    state,
    profile,
    appearance,
    startBackend: async () => {},
    getMemorySettings: async () => {
      throw new Error('未选择记忆');
    },
    getMemoryFingerprint: async () => assert.fail('未选择记忆'),
    saveMemorySettings: async () => assert.fail('未选择记忆'),
    saveMarketSource: async () => assert.fail('未选择商店下载源'),
    savePermission: async () => assert.fail('未选择默认权限'),
    ...overrides,
  });
  return { directory, profile, appearance, setup };
}

const currentWindow = () => true;

test('旧数据不生成标记，损坏的状态显式报错', async (t) => {
  const directory = await dataDirectory(t);
  const database = join(directory, 'storage', 'limea.sqlite');
  await mkdir(dirname(database), { recursive: true });
  await writeFile(database, '');
  assert.deepEqual((await openFirstLaunchState(directory)).get(), { status: 'existing' });

  const marker = join(directory, 'settings', 'first-launch.json');
  await mkdir(dirname(marker));
  await writeFile(marker, '{"version":2,"status":"completed"}');
  await assert.rejects(openFirstLaunchState(directory), { code: 'first-launch-state-read-failed' });
});

test('跳过持久化，并丢弃未提交的头像', async (t) => {
  const f = await fixture(t);
  const token = f.setup.stageAvatar(Buffer.from('preview'), currentWindow);
  assert.ok(token);
  assert.deepEqual(await f.setup.skip(currentWindow), { status: 'skipped' });
  assert.deepEqual((await openFirstLaunchState(f.directory)).get(), { status: 'skipped' });
  assert.equal(f.setup.stageAvatar(Buffer.from('late'), currentWindow), undefined);
  assert.deepEqual(await f.setup.complete({ profile: { nickname: '晚到的请求' } }, currentWindow), {
    status: 'skipped',
  });
  assert.deepEqual(await f.profile.get(), DEFAULT_USER_PROFILE);
  assert.equal(await f.profile.readAvatar(), null);
});

test('跳过标记提交前归属失效，保留待配置并清理临时文件', async (t) => {
  const directory = await dataDirectory(t);
  const state = await openFirstLaunchState(directory);
  await assert.rejects(
    state.finish({ status: 'skipped' }, () => false),
    { code: 'first-launch-request-expired' },
  );
  assert.deepEqual(await readdir(join(directory, 'settings')), ['first-launch.json']);
  assert.deepEqual((await openFirstLaunchState(directory)).get(), { status: 'pending' });
  assert.deepEqual(await state.finish({ status: 'skipped' }, currentWindow), { status: 'skipped' });
});

test('合并资料和外观指定字段，省略值保留各自当前设置', async (t) => {
  const f = await fixture(t);
  await f.profile.save({
    ...DEFAULT_USER_PROFILE,
    nickname: '青柠',
    birthday: '2000-01-02',
    defaultCity: '上海',
  });
  await f.appearance.save({
    ...DEFAULT_APPEARANCE_SETTINGS,
    colorScheme: 'light',
    processDensity: 'compact',
  });
  assert.deepEqual(
    await f.setup.complete(
      {
        profile: { nickname: undefined, callPreference: '小青' },
        appearance: { processAnimation: 'mobius', processDensity: undefined },
      },
      currentWindow,
    ),
    { status: 'completed' },
  );
  assert.deepEqual(await f.profile.get(), {
    ...DEFAULT_USER_PROFILE,
    nickname: '青柠',
    callPreference: '小青',
    birthday: '2000-01-02',
    defaultCity: '上海',
  });
  assert.deepEqual(await f.appearance.get(), {
    ...DEFAULT_APPEARANCE_SETTINGS,
    colorScheme: 'light',
    processDensity: 'compact',
    processAnimation: 'mobius',
  });
});

test('检查全部字段和头像所有权后才写入', async (t) => {
  const f = await fixture(t);
  let avatarOwner = true;
  const token = f.setup.stageAvatar(Buffer.from('preview'), () => avatarOwner);
  assert.ok(token);
  avatarOwner = false;
  await assert.rejects(
    f.setup.complete({ profile: { nickname: '青柠' }, permissionMode: 'invalid' }, currentWindow),
    { code: 'first-launch-invalid-input' },
  );
  await assert.rejects(
    f.setup.complete(
      { profile: { nickname: '青柠' }, avatar: { action: 'use', token } },
      currentWindow,
    ),
    { code: 'first-launch-avatar-expired' },
  );
  assert.deepEqual(await f.profile.get(), DEFAULT_USER_PROFILE);
  assert.equal(await f.profile.readAvatar(), null);
  assert.deepEqual(f.setup.get(), { status: 'pending' });
});

test('界面语言随完成状态保存，保持回复语言独立', async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.setup.complete({ interfaceLanguage: 'fr-FR', profile: { nickname: '青柠' } }, currentWindow),
    { code: 'first-launch-invalid-input' },
  );
  assert.deepEqual(await f.profile.get(), DEFAULT_USER_PROFILE);
  assert.deepEqual(f.setup.get(), { status: 'pending' });

  const expected = { status: 'completed', interfaceLanguage: 'zh-CN' };
  assert.deepEqual(
    await f.setup.complete(
      { interfaceLanguage: 'zh-CN', profile: { replyLanguage: 'en-US' } },
      currentWindow,
    ),
    expected,
  );
  assert.deepEqual((await openFirstLaunchState(f.directory)).get(), expected);
  assert.deepEqual(await f.setup.complete({ interfaceLanguage: 'en-US' }, currentWindow), expected);
  assert.equal((await f.profile.get()).replyLanguage, 'en-US');
});

test('商店下载源写入失败保留待配置，重试成功后才保存默认权限', async (t) => {
  const steps: string[] = [];
  let failSource = true;
  const f = await fixture(t, {
    async startBackend() {
      steps.push('ready');
    },
    async saveMarketSource(source) {
      steps.push(source);
      if (failSource) throw new Error('下载源保存失败');
    },
    async savePermission(mode) {
      steps.push(mode);
    },
  });
  await assert.rejects(
    f.setup.complete({ marketSource: 'mirror', permissionMode: 'full' }, currentWindow),
    { code: 'first-launch-invalid-input' },
  );
  assert.deepEqual(steps, []);
  const input = { marketSource: 'gitcode', permissionMode: 'request' };
  await assert.rejects(f.setup.complete(input, currentWindow), /下载源保存失败/);
  assert.deepEqual(steps, ['ready', 'gitcode']);
  assert.deepEqual(f.setup.get(), { status: 'pending' });

  failSource = false;
  assert.deepEqual(await f.setup.complete(input, currentWindow), { status: 'completed' });
  assert.deepEqual(await f.setup.complete({ marketSource: 'github' }, currentWindow), {
    status: 'completed',
  });
  assert.deepEqual(steps, ['ready', 'gitcode', 'ready', 'gitcode', 'request']);
});

test('完成失败可重试，关机等待进行中的保存', async (t) => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let saves = 0;
  const f = await fixture(t, {
    async savePermission() {
      saves++;
      if (saves === 1) throw new Error('临时写入失败');
      entered.resolve();
      await release.promise;
    },
  });
  const input = { profile: { nickname: '青柠' }, permissionMode: 'request' };
  await assert.rejects(f.setup.complete(input, currentWindow), /临时写入失败/);
  assert.deepEqual((await openFirstLaunchState(f.directory)).get(), { status: 'pending' });
  assert.equal((await f.profile.get()).nickname, '青柠');

  const retry = f.setup.complete(input, currentWindow);
  await entered.promise;
  await assert.rejects(f.setup.skip(currentWindow), { code: 'first-launch-busy' });
  let disposed = false;
  const closing = f.setup.dispose().then(() => {
    disposed = true;
  });
  await Promise.resolve();
  assert.equal(disposed, false);
  release.resolve();
  assert.deepEqual(await retry, { status: 'completed' });
  await closing;
  assert.deepEqual((await openFirstLaunchState(f.directory)).get(), { status: 'completed' });
  assert.deepEqual(await f.setup.complete(input, currentWindow), { status: 'completed' });
  assert.equal(saves, 2);
});

test('已接纳的提交在写入完成标记前失去归属时，保留待配置和已保存的资料', async (t) => {
  const savingPermission = Promise.withResolvers<void>();
  const releasePermission = Promise.withResolvers<void>();
  const f = await fixture(t, {
    async savePermission() {
      savingPermission.resolve();
      await releasePermission.promise;
    },
  });
  let isOwner = true;
  const submitted = assert.rejects(
    f.setup.complete({ profile: { nickname: '青柠' }, permissionMode: 'request' }, () => isOwner),
    { code: 'first-launch-request-expired' },
  );
  await savingPermission.promise;
  isOwner = false;
  releasePermission.resolve();
  await submitted;

  assert.deepEqual(f.setup.get(), { status: 'pending' });
  assert.deepEqual((await openFirstLaunchState(f.directory)).get(), { status: 'pending' });
  assert.equal((await f.profile.get()).nickname, '青柠');
  assert.deepEqual(await f.setup.complete({}, currentWindow), { status: 'completed' });
  assert.deepEqual((await openFirstLaunchState(f.directory)).get(), { status: 'completed' });
  assert.equal((await f.profile.get()).nickname, '青柠');
});

const modelSelection = { profileId: 'profile', offeringId: 'offering' };
const memoryDefaults: MemorySettings = {
  enabled: false,
  modelSelection: null,
  modelFingerprint: null,
  dataRevision: 0,
  revision: 0,
  rulesVersion: 1,
  profileEnabled: true,
  workspaceEnabled: true,
  characterEnabled: true,
  pluginsEnabled: true,
};

test('后续设置失败重试时，已保存且验证仍匹配的记忆配置只应用一次', async (t) => {
  const fingerprint = 'current-fingerprint';
  let settings = memoryDefaults;
  let saves = 0;
  let shouldFailPermission = true;
  const f = await fixture(t, {
    getMemorySettings: async () => settings,
    getMemoryFingerprint: async () => fingerprint,
    saveMemorySettings: async ({ requestKey: _key, expectedRevision, ...input }) => {
      saves++;
      assert.equal(expectedRevision, settings.revision);
      settings = {
        ...settings,
        ...input,
        modelFingerprint: fingerprint,
        revision: expectedRevision + 1,
      };
    },
    async savePermission() {
      if (shouldFailPermission) throw new Error('临时写入失败');
    },
  });
  const input = { memory: { enabled: true, modelSelection }, permissionMode: 'auto' };
  await assert.rejects(f.setup.complete(input, currentWindow), /临时写入失败/);
  shouldFailPermission = false;
  assert.deepEqual(await f.setup.complete(input, currentWindow), { status: 'completed' });
  assert.equal(saves, 1);
});

test('整理模型核对期间记忆设置有变更，保存使用最新版本和范围', async (t) => {
  const fingerprint = 'current-fingerprint';
  let settings: MemorySettings = {
    ...memoryDefaults,
    enabled: true,
    modelSelection,
    modelFingerprint: fingerprint,
  };
  const writes: MemorySettingsInput[] = [];
  const f = await fixture(t, {
    getMemorySettings: async () => settings,
    async getMemoryFingerprint() {
      settings = { ...settings, enabled: false, profileEnabled: false, revision: 1 };
      return fingerprint;
    },
    async saveMemorySettings(input) {
      writes.push(input);
    },
  });
  await f.setup.complete({ memory: { enabled: true, modelSelection } }, currentWindow);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.expectedRevision, 1);
  assert.equal(writes[0]?.profileEnabled, false);
  assert.equal(writes[0]?.enabled, true);
});
