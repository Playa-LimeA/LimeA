import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginMarketItem } from '../../../../shared/contracts/plugin-market.ts';
import {
  countUpdates,
  filterMarketItems,
  marketItemState,
  mergeInstalledPlugins,
  parseHostRange,
} from './plugin-market-state.ts';

const base: PluginMarketItem = {
  id: 'fixture.game',
  name: '测试小游戏',
  description: '按下牙齿开始游戏',
  author: '社区作者',
  category: 'games',
  version: '1.0.0',
  hostVersion: '>=0.1.0 <1',
  permissions: [],
  archive: 'game.zip',
  sha256: 'a'.repeat(64),
  compatible: true,
  installedVersion: null,
  installedStatus: null,
  updateAvailable: false,
};

test('主操作状态按待重启、已安装、不兼容、更新、安装的优先级判定', () => {
  assert.equal(marketItemState(base), 'install');
  assert.equal(marketItemState({ ...base, compatible: false }), 'incompatible');
  const installed = { ...base, installedVersion: '1.0.0', installedStatus: 'active' as const };
  assert.equal(marketItemState(installed), 'installed');
  assert.equal(marketItemState({ ...installed, installedStatus: 'disabled' }), 'disabled');
  assert.equal(marketItemState({ ...installed, installedStatus: 'failed' }), 'failed');
  assert.equal(
    marketItemState({ ...installed, installedVersion: '0.9.0', updateAvailable: true }),
    'update',
  );
  assert.equal(
    marketItemState({ ...installed, installedStatus: 'pending-restart', updateAvailable: true }),
    'pending-restart',
  );
});

test('筛选同时按安装标签、分类和关键词收窄', () => {
  const items = [
    base,
    {
      ...base,
      id: 'wallpaper',
      name: '壁纸',
      category: 'appearance' as const,
      installedVersion: '0.9.0',
      updateAvailable: true,
    },
    { ...base, id: 'notes', name: '笔记', author: 'Playa', installedVersion: '1.0.0' },
  ];
  const ids = (filter: Parameters<typeof filterMarketItems>[1]) =>
    filterMarketItems(items, filter).map((item) => item.id);
  assert.deepEqual(ids({ query: '', tab: 'all', category: 'all' }), [
    'fixture.game',
    'wallpaper',
    'notes',
  ]);
  assert.deepEqual(ids({ query: '', tab: 'installed', category: 'all' }), ['wallpaper', 'notes']);
  assert.deepEqual(ids({ query: '', tab: 'updates', category: 'all' }), ['wallpaper']);
  assert.deepEqual(ids({ query: '', tab: 'installed', category: 'games' }), ['notes']);
  assert.deepEqual(ids({ query: ' playa ', tab: 'all', category: 'all' }), ['notes']);
  assert.equal(countUpdates(items), 1);
});

test('合并本地插件状态时，同版本清除更新标记，未安装条目保持不变', () => {
  const items = [
    { ...base, installedVersion: '0.9.0', updateAvailable: true },
    { ...base, id: 'b' },
  ];
  const merged = mergeInstalledPlugins(items, {
    revision: 1,
    plugins: [
      {
        id: 'fixture.game',
        name: '测试小游戏',
        version: '1.0.0',
        enabled: false,
        status: 'pending-restart',
      },
    ],
  });
  assert.equal(merged[0]?.installedVersion, '1.0.0');
  assert.equal(merged[0]?.installedStatus, 'pending-restart');
  assert.equal(merged[0]?.updateAvailable, false);
  assert.equal(merged[1], items[1]);
});

test('宿主版本范围只解析常用写法，其他写法原样保留', () => {
  assert.deepEqual(parseHostRange('>=0.1.3 <1'), { kind: 'between', min: '0.1.3', max: '1' });
  assert.deepEqual(parseHostRange(' >=2 '), { kind: 'atLeast', min: '2' });
  assert.deepEqual(parseHostRange('^0.1.0'), { kind: 'raw', value: '^0.1.0' });
});
