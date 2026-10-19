import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, rm, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAbilityPluginHost, inspectPlugin, pluginDataDirectory } from './plugin-host.ts';
import {
  searchPluginManifestSchema,
  pluginBackgroundResource,
  pluginPermissions,
} from '../../shared/contracts/web-search.ts';

const v3Manifest = {
  id: 'example.wallpaper',
  name: 'Wallpaper',
  version: '0.1.0',
  apiVersion: 3,
  hostVersion: '>=0.1.0 <1',
  entry: 'backend.mjs',
  background: 'background.mjs',
  permissions: ['fs:steam-readonly', 'net:loopback'],
};

test('背景插件允许没有搜索来源和语音渠道，背景页与权限声明按契约解析', () => {
  const manifest = searchPluginManifestSchema.parse(v3Manifest);
  assert.equal(pluginBackgroundResource(manifest), 'background.mjs');
  assert.deepEqual(pluginPermissions(manifest), ['fs:steam-readonly', 'net:loopback']);
  assert.throws(() => searchPluginManifestSchema.parse({ ...v3Manifest, permissions: ['steam'] }));
  assert.throws(() => searchPluginManifestSchema.parse({ ...v3Manifest, background: undefined }));
});

test('旧版本清单在背景契约下保持原语义：无背景资源、权限视为空', () => {
  const manifest = searchPluginManifestSchema.parse({
    id: 'legacy.plugin',
    name: 'Legacy',
    version: '1.0.0',
    apiVersion: 1,
    hostVersion: '>=0.1.0 <1',
    entry: 'backend.mjs',
    providers: [{ id: 'legacy.plugin', name: 'Legacy' }],
  });
  assert.equal(pluginBackgroundResource(manifest), undefined);
  assert.deepEqual(pluginPermissions(manifest), []);
});

test('背景页必须出现在插件文件清单里，缺失时拒绝导入', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-background-plugin-'));
  try {
    await writeFile(join(root, 'limea.plugin.json'), JSON.stringify(v3Manifest));
    await writeFile(join(root, 'backend.mjs'), 'export function apply() {}');
    await mkdir(join(root, 'nested'), { recursive: true });
    await writeFile(join(root, 'nested', 'unused.mjs'), 'export {}');
    await assert.rejects(inspectPlugin(root), { code: 'speech-resource-denied' });
    await writeFile(join(root, 'background.mjs'), 'export function mount() {}');
    const checked = await inspectPlugin(root);
    assert.equal(pluginBackgroundResource(checked.manifest), 'background.mjs');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('背景插件装载不要求注册任何提供方，停用即卸载', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-background-lifecycle-'));
  const host = createAbilityPluginHost('0.1.0', 250);
  t.after(async () => {
    await host.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'limea.plugin.json'), JSON.stringify(v3Manifest));
  await writeFile(join(root, 'backend.mjs'), 'export async function apply() {}');
  await writeFile(join(root, 'background.mjs'), 'export function mount() {}');
  const checked = await inspectPlugin(root);
  await host.load({
    manifest: checked.manifest,
    directory: root,
    digest: checked.digest,
    enabled: true,
    pendingUpdate: false,
  });
  assert.equal(host.providers.size, 0);
  assert.equal(host.speechProviders.size, 0);
  assert.equal(host.failures.size, 0);
  await host.unload(v3Manifest.id);
  assert.equal(host.failures.has(v3Manifest.id), false);
});

// 注册命令与选择文件的插件夹具：命令结果带上宿主分配的数据目录，便于断言。
const commandEntry = `
export async function apply(ctx) {
  ctx.commands.register('ping', (payload) => ({ pong: payload ?? null, dir: ctx.dataDirectory }));
  ctx.commands.register('pick', () =>
    ctx.dialog.pickFile([{ name: '图片', extensions: ['png'] }]));
}
`;

async function loadCommandPlugin(host: ReturnType<typeof createAbilityPluginHost>, root: string) {
  await writeFile(join(root, 'limea.plugin.json'), JSON.stringify(v3Manifest));
  await writeFile(join(root, 'backend.mjs'), commandEntry);
  await writeFile(join(root, 'background.mjs'), 'export function mount() {}');
  const checked = await inspectPlugin(root);
  await host.load({
    manifest: checked.manifest,
    directory: root,
    digest: checked.digest,
    enabled: true,
    pendingUpdate: false,
  });
  return checked;
}

test('宿主按插件 ID 分配数据目录，命令经注册表调用并返回结果', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-command-plugin-'));
  const dataRoot = await mkdtemp(join(tmpdir(), 'limea-command-data-'));
  const host = createAbilityPluginHost('0.1.0', 250, { dataRoot });
  t.after(async () => {
    await host.dispose();
    await rm(root, { recursive: true, force: true });
    await rm(dataRoot, { recursive: true, force: true });
  });
  await loadCommandPlugin(host, root);
  const result = (await host.invokeCommand('example.wallpaper', 'ping', { hello: 1 })) as {
    pong: unknown;
    dir: string;
  };
  const expected = pluginDataDirectory(dataRoot, 'example.wallpaper');
  assert.deepEqual(result.pong, { hello: 1 });
  assert.equal(result.dir, expected);
  // 数据目录在装载时创建，插件无需自行建目录。
  await stat(expected);
});

test('未注册与停用后的命令不可调用', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-command-guard-'));
  const host = createAbilityPluginHost('0.1.0', 250);
  t.after(async () => {
    await host.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await loadCommandPlugin(host, root);
  await assert.rejects(host.invokeCommand('example.wallpaper', 'missing'), {
    code: 'plugin-command-unknown',
  });
  await host.unload('example.wallpaper');
  await assert.rejects(host.invokeCommand('example.wallpaper', 'ping'), {
    code: 'plugin-command-unknown',
  });
});

test('选择文件经桥接转发到宿主对话框，路径只回给插件', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-command-dialog-'));
  const dialogs: unknown[] = [];
  const host = createAbilityPluginHost('0.1.0', 250, {
    dialog: async (request) => {
      dialogs.push(request);
      return { status: 'selected', path: 'D:/wallpaper.png' };
    },
  });
  t.after(async () => {
    await host.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await loadCommandPlugin(host, root);
  const result = await host.invokeCommand('example.wallpaper', 'pick');
  assert.deepEqual(result, { status: 'selected', path: 'D:/wallpaper.png' });
  assert.deepEqual(dialogs, [{ filters: [{ name: '图片', extensions: ['png'] }] }]);
});
