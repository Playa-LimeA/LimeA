import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAbilityPluginHost, inspectPlugin } from './plugin-host.ts';
import {
  searchPluginManifestSchema,
  pluginPanels,
  pluginPermissions,
  pluginSettingsResource,
} from '../../shared/contracts/web-search.ts';
import { panelAvailableInMode } from '../../shared/conversation-modes.ts';

const manifest = {
  id: 'example.games',
  name: 'Games',
  version: '1.0.0',
  apiVersion: 4,
  hostVersion: '>=0.1.0 <1',
  entry: 'backend.mjs',
  permissions: ['fs:plugin-data'],
  panels: [
    {
      id: 'example.games.shark',
      name: 'Shark',
      entry: 'panel.mjs',
      icon: 'icon.png',
      placement: 'miniGame',
      modes: ['chat', 'work'],
    },
  ],
  resources: ['model.glb'],
};
test('独立设置声明使用版本7，拒绝无效路径和后台入口，保留旧插件兼容', async () => {
  const settingsManifest = { ...manifest, apiVersion: 7, panels: [], settings: 'settings.mjs' };
  assert.equal(
    pluginSettingsResource(searchPluginManifestSchema.parse(settingsManifest)),
    'settings.mjs',
  );
  assert.equal(pluginSettingsResource(searchPluginManifestSchema.parse(manifest)), undefined);
  for (const settings of ['../bad.mjs', 'https://example.com/a.mjs', 'image.png'])
    assert.equal(
      searchPluginManifestSchema.safeParse({ ...settingsManifest, settings }).success,
      false,
    );
  const directory = await mkdtemp(join(tmpdir(), 'limea-settings-contract-'));
  try {
    await writeFile(
      join(directory, 'limea.plugin.json'),
      JSON.stringify({ ...settingsManifest, resources: [] }),
    );
    await writeFile(join(directory, 'backend.mjs'), 'export function apply() {}');
    await assert.rejects(inspectPlugin(directory));
    await writeFile(join(directory, 'settings.mjs'), 'export function mount() {}');
    assert.equal((await inspectPlugin(directory)).manifest.apiVersion, 7);
    await writeFile(
      join(directory, 'limea.plugin.json'),
      JSON.stringify({ ...settingsManifest, resources: [], settings: 'backend.mjs' }),
    );
    await assert.rejects(inspectPlugin(directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test('面板声明与宿主模式取交集，拒绝越界入口、重复标识和其他插件的标识', () => {
  const parsed = searchPluginManifestSchema.parse(manifest);
  const panel = pluginPanels(parsed)[0]!;
  assert.equal(panelAvailableInMode(panel, 'chat'), true);
  assert.equal(panelAvailableInMode(panel, 'work'), false);
  assert.equal(panelAvailableInMode(panel, 'learn'), false);
  assert.deepEqual(pluginPermissions(parsed), ['fs:plugin-data']);
  for (const patch of [{ entry: '../bad.mjs' }, { id: 'another.game' }])
    assert.throws(() =>
      searchPluginManifestSchema.parse({
        ...manifest,
        panels: [{ ...manifest.panels[0], ...patch }],
      }),
    );
  assert.throws(() =>
    searchPluginManifestSchema.parse({
      ...manifest,
      panels: [manifest.panels[0], manifest.panels[0]],
    }),
  );
});
test('游戏插件可独立装卸后台命令，面板资源缺失与后台入口复用会被拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-panel-plugin-'));
  const host = createAbilityPluginHost('0.1.0', 1000, { dataRoot: join(root, 'data') });
  try {
    const dir = join(root, 'plugin');
    await mkdir(dir);
    await writeFile(join(dir, 'limea.plugin.json'), JSON.stringify(manifest));
    await writeFile(
      join(dir, 'backend.mjs'),
      'export function apply(ctx) { ctx.commands.register("hello", () => ({ saved: true })); }',
    );
    await writeFile(join(dir, 'icon.png'), 'image');
    await writeFile(join(dir, 'model.glb'), 'model');
    await assert.rejects(inspectPlugin(dir));
    await writeFile(join(dir, 'panel.mjs'), 'export function mount() { return () => {}; }');
    const checked = await inspectPlugin(dir);
    await host.load({
      manifest: checked.manifest,
      directory: dir,
      digest: checked.digest,
      enabled: true,
      pendingUpdate: false,
    });
    assert.equal(host.failures.size, 0);
    assert.deepEqual(await host.invokeCommand('example.games', 'hello'), { saved: true });
    await host.unload('example.games');
    await assert.rejects(host.invokeCommand('example.games', 'hello'));
    await writeFile(
      join(dir, 'limea.plugin.json'),
      JSON.stringify({ ...manifest, panels: [{ ...manifest.panels[0], entry: 'backend.mjs' }] }),
    );
    await assert.rejects(inspectPlugin(dir));
  } finally {
    await host.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
