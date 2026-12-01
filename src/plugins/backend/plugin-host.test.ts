import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAbilityPluginHost, inspectPlugin } from './plugin-host.ts';
import type { PluginRecord } from '../../shared/contracts/plugin-management.ts';

async function fixture(t: test.TestContext, body: string) {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-lifecycle-'));
  const manifest = {
    id: 'example.timeout',
    name: 'Timeout fixture',
    version: '1.0.0',
    apiVersion: 2,
    hostVersion: '>=0.1.0 <1',
    entry: 'backend.mjs',
    speech: [
      {
        id: 'example.timeout.channel',
        name: 'Fixture',
        serviceType: 'local',
        serviceIdentity: 'fixture:local',
        schemaVersion: 1,
        fields: [],
        capabilities: {},
      },
    ],
  };
  await writeFile(join(root, 'limea.plugin.json'), JSON.stringify(manifest));
  await writeFile(
    join(root, 'backend.mjs'),
    `const provider={id:'example.timeout.channel',checkConfig:()=>({status:'ready'}),validateConfig:()=>({status:'ready'}),synthesize:async()=>({audio:new Uint8Array([1]),format:'mp3'})};\n${body}`,
  );
  const checked = await inspectPlugin(root),
    host = createAbilityPluginHost('0.1.0', 250);
  t.after(async () => {
    await host.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const record: PluginRecord = {
    manifest: checked.manifest,
    directory: root,
    digest: checked.digest,
    enabled: true,
    pendingUpdate: false,
  };
  return { host, record };
}

test('小镇角色目录和删卡通知仅提供给启用且声明入住权限的陪伴小镇', async (t) => {
  const host = createAbilityPluginHost('0.1.0', undefined, {
    listTownCharacters: async (ids) =>
      ids.includes('role-a') ? [{ characterId: 'role-a', name: '当前名字' }] : [],
  });
  t.after(() => host.dispose());
  for (const id of ['chat.town', 'example.other-town']) {
    const root = await mkdtemp(join(tmpdir(), 'limea-town-host-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(
      join(root, 'limea.plugin.json'),
      JSON.stringify({
        id,
        name: 'Town',
        version: '1.0.0',
        apiVersion: 13,
        hostVersion: '>=0.1.0 <1',
        entry: 'backend.mjs',
        permissions: ['character:town-state', 'character:town-residents'],
      }),
    );
    await writeFile(
      join(root, 'backend.mjs'),
      `export function apply(context) {
        const deleted = [];
        context.townCharacters?.onDeleted((...args) => { deleted.push(args); });
        context.commands.register('list', (ids) => context.townCharacters?.list(ids) ?? null);
        context.commands.register('deleted', () => deleted);
      }`,
    );
    const checked = await inspectPlugin(root);
    await host.load({
      manifest: checked.manifest,
      directory: root,
      digest: checked.digest,
      enabled: true,
      pendingUpdate: false,
    });
  }
  assert.deepEqual(await host.invokeCommand('chat.town', 'list', ['role-a', 'removed']), [
    { characterId: 'role-a', name: '当前名字' },
  ]);
  await assert.rejects(host.invokeCommand('chat.town', 'list'), /plugin-town-character-invalid/);
  assert.equal(await host.invokeCommand('example.other-town', 'list', ['role-a']), null);
  host.notifyTownCharacterDeleted();
  await Promise.resolve();
  assert.deepEqual(await host.invokeCommand('chat.town', 'deleted'), [[]]);
  assert.deepEqual(await host.invokeCommand('example.other-town', 'deleted'), []);
});

test('初始化不结束时有界失败，撤销部分贡献并拒绝迟到注册', async (t) => {
  const marker = 'late_' + crypto.randomUUID().replaceAll('-', '');
  const f = await fixture(
    t,
    `export async function apply(context){context.speech.register(provider);globalThis[${JSON.stringify(marker)}]=()=>context.speech.register(provider);await new Promise(()=>{});}`,
  );
  t.after(() => {
    delete (globalThis as unknown as Record<string, unknown>)[marker];
  });
  await f.host.load(f.record);
  assert.equal(f.host.speechProviders.size, 0);
  assert.equal(f.host.failures.get(f.record.manifest.id), 'search-plugin-restart-required');
  assert.throws((globalThis as unknown as Record<string, () => unknown>)[marker]!, {
    code: 'search-plugin-restart-required',
  });
});

test('清理不结束时撤销渠道并返回，重启前不重新执行插件', async (t) => {
  const f = await fixture(
    t,
    'export function apply(context){context.speech.register(provider);context.onDispose(()=>new Promise(()=>{}));}',
  );
  await f.host.load(f.record);
  assert.equal(f.host.speechProviders.size, 1);
  await f.host.unload(f.record.manifest.id);
  assert.equal(f.host.speechProviders.size, 0);
  assert.equal(f.host.failures.get(f.record.manifest.id), 'search-plugin-restart-required');
  await f.host.load(f.record);
  assert.equal(f.host.speechProviders.size, 0);
});

test('浏览器外后台模块的顶层等待不会无限阻塞插件装载', async (t) => {
  const f = await fixture(
    t,
    'await new Promise(()=>{});export function apply(context){context.speech.register(provider);}',
  );
  await f.host.load(f.record);
  assert.equal(f.host.speechProviders.size, 0);
  assert.equal(f.host.failures.get(f.record.manifest.id), 'search-plugin-restart-required');
});

test('只有声明全部三项权限的 chat.town 接口 16 插件才能获得 townEvents 能力，停用时中止信号', async (t) => {
  const signals: AbortSignal[] = [];
  const host = createAbilityPluginHost('0.1.1', 500, {
    townEvents: {
      async polish(_digest, input, signal) {
        signals.push(signal);
        return { status: 'polished', text: `润色:${input.templateText}` };
      },
      async getSettings() {
        return { enabled: true, dailyPolishLimit: 3 };
      },
    },
  });
  const cases = [
    {
      id: 'chat.town',
      apiVersion: 16,
      permissions: ['character:town-state', 'character:town-residents', 'character:town-events'],
      expected: true,
    },
    {
      id: 'example.other-town',
      apiVersion: 16,
      permissions: ['character:town-state', 'character:town-residents', 'character:town-events'],
      expected: false,
    },
    {
      id: 'chat.town-missing-perm',
      apiVersion: 16,
      permissions: ['character:town-state', 'character:town-events'],
      expected: false,
    },
  ];
  for (const item of cases) {
    const root = await mkdtemp(join(tmpdir(), 'limea-town-events-host-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(
      join(root, 'limea.plugin.json'),
      JSON.stringify({
        id: item.id,
        name: 'Town Events',
        version: '1.0.0',
        apiVersion: item.apiVersion,
        hostVersion: '>=0.1.0 <1',
        entry: 'backend.mjs',
        permissions: item.permissions,
      }),
    );
    await writeFile(
      join(root, 'backend.mjs'),
      `export function apply(context) {
        context.commands.register('has-events', () => Boolean(context.townEvents));
        context.commands.register('get-settings', () => context.townEvents?.getSettings() ?? null);
        context.commands.register('polish', (input) => context.townEvents?.polish(input) ?? null);
      }`,
    );
    const checked = await inspectPlugin(root);
    await host.load({
      manifest: checked.manifest,
      directory: root,
      digest: checked.digest,
      enabled: true,
      pendingUpdate: false,
    });
    assert.equal(await host.invokeCommand(item.id, 'has-events'), item.expected);
  }
  assert.deepEqual(await host.invokeCommand('chat.town', 'get-settings'), {
    enabled: true,
    dailyPolishLimit: 3,
  });
  assert.deepEqual(
    await host.invokeCommand('chat.town', 'polish', {
      eventKey: '2026-01-01:cafe:a:t1',
      eventType: 'encounter',
      scene: 'cafe',
      participants: [{ characterId: 'a', residentGeneration: 1 }],
      templateText: '在咖啡厅偶遇。',
      recentPublicSummaries: [],
    }),
    { status: 'polished', text: '润色:在咖啡厅偶遇。' },
  );
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, false);
  await host.unload('chat.town');
  assert.equal(signals[0]?.aborted, true);
});
