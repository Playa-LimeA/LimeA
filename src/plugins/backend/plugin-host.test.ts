import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAbilityPluginHost, inspectPlugin } from './plugin-host.ts';
import type { SearchPluginRecord } from '../../shared/contracts/web-search.ts';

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
  const record: SearchPluginRecord = {
    manifest: checked.manifest,
    directory: root,
    digest: checked.digest,
    enabled: true,
    pendingUpdate: false,
  };
  return { host, record };
}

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
