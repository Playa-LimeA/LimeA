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
