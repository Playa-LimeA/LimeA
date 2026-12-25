import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pluginManifestSchema,
  pluginPanels,
  pluginWindows,
  pluginPermissions,
  pluginIconResource,
  pluginPage,
  pluginToolPresentation,
  parsePluginManifest,
} from './plugin-manifest.ts';
import { pluginCommandInputSchema } from './plugin-management.ts';
import { jsonValue } from './json.ts';
import { localAsset } from './plugin-common.ts';

const base = {
  id: 'fixture.compatibility',
  name: 'Compatibility',
  version: '1.0.0',
  hostVersion: '>=0.1.0',
  entry: 'backend.mjs',
};
test('版本 18 的独立窗口保留版本 17 限制，严格校验声明和默认值', () => {
  const window = { id: base.id + '.player', title: '播放器', entry: 'ui/main.mjs' };
  const manifest = { ...base, apiVersion: 18, windows: [window] };
  assert.deepEqual(pluginWindows(parsePluginManifest(manifest)), [
    { ...window, width: 960, height: 680, resizable: true },
  ]);
  for (const apiVersion of [10, 13, 16, 17])
    assert.throws(() => parsePluginManifest({ ...manifest, apiVersion }));
  for (const invalid of [
    { id: base.id + '.' },
    { id: 'other.player' },
    { entry: base.entry },
    { entry: '../x.mjs' },
    { entry: 'https://test.org/x.js' },
    { entry: 'ui/%2f.js' },
    { title: 'a\u202eb' },
    { width: 1 },
    { height: 9999 },
    { show: true },
  ]) {
    assert.throws(
      () => parsePluginManifest({ ...manifest, windows: [{ ...window, ...invalid }] }),
      /windows\.0/,
    );
  }
  assert.throws(
    () => parsePluginManifest({ ...manifest, windows: [window, window] }),
    /windows\.1\.id/,
  );
  assert.throws(() => parsePluginManifest({ ...manifest, windows: Array(5).fill(window) }));
  assert.throws(
    () =>
      parsePluginManifest({
        ...manifest,
        modelProviders: [{ id: base.id + '.model', name: 'model' }],
      }),
    /permissions/,
  );
});
test('版本 19 同时支持账号连接、显式访问级别与部门群聊工具声明（modes 含 group 与 groupNote）', () => {
  const manifest = parsePluginManifest({
    ...base,
    apiVersion: 19,
    connections: [{ provider: 'notion', permissionSet: 'notion-read-write' }],
    tools: [
      {
        id: 'search_pages',
        name: '搜索页面',
        description: 'Search pages',
        access: 'read',
        modes: ['chat', 'group'],
        groupNote: '仅检索已授权页面。',
        inputSchema: { type: 'object' },
      },
    ],
  });
  assert.equal(manifest.apiVersion, 19);
  assert.equal(manifest.connections[0]?.provider, 'notion');
  assert.equal(manifest.tools[0]?.groupNote, '仅检索已授权页面。');
  // 版本 19 仍要求工具显式声明 access
  assert.throws(
    () =>
      parsePluginManifest({
        ...base,
        apiVersion: 19,
        tools: [
          {
            id: 'missing_access',
            name: '缺访问级别',
            description: 'Missing access',
            modes: ['group'],
            inputSchema: { type: 'object' },
          },
        ],
      }),
    /access/,
  );
  // 版本 18 不接受 connections 或 groupNote
  assert.throws(() =>
    parsePluginManifest({
      ...base,
      apiVersion: 18,
      connections: [{ provider: 'notion', permissionSet: 'notion-read-write' }],
    }),
  );
});
test('完整插件页独立于连接声明，插图可省略且不能加载外部地址或后台路径', () => {
  const page = { entry: 'page.mjs', description: 'Plugin page', author: 'Fixture' };
  const manifest = pluginManifestSchema.parse({ ...base, apiVersion: 10, page });
  assert.deepEqual(pluginPage(manifest), page);
  for (const illustration of ['https://evil.test/banner.png', '../banner.png', 'banner.mjs'])
    assert.equal(
      pluginManifestSchema.safeParse({ ...base, apiVersion: 10, page: { ...page, illustration } })
        .success,
      false,
    );
  assert.equal(
    pluginPage(
      pluginManifestSchema.parse({
        ...base,
        apiVersion: 10,
        page: { ...page, illustration: 'assets/banner.webp' },
      }),
    )?.illustration,
    'assets/banner.webp',
  );
});
test('连接仅允许明确的只读或读写许可集合', () => {
  for (const permissionSet of ['notion-read', 'notion-read-write'])
    assert.equal(
      pluginManifestSchema.safeParse({
        ...base,
        apiVersion: 10,
        connections: [{ provider: 'notion', permissionSet }],
      }).success,
      true,
    );
  assert.equal(
    pluginManifestSchema.safeParse({
      ...base,
      apiVersion: 10,
      connections: [{ provider: 'notion', permissionSet: 'notion-admin' }],
    }).success,
    false,
  );
});
const provider = { id: 'fixture.search', name: 'Search' };
const panel = {
  id: 'fixture.compatibility.panel',
  name: 'Panel',
  entry: 'panel.mjs',
  placement: 'miniApp',
  modes: ['work'],
};
const tool = { id: 'run', name: 'Run', description: 'Run tool', inputSchema: {}, modes: ['work'] };
test('版本 15 的办公室面板专属团队，不接受模型工具绑定', () => {
  const panel = {
    id: base.id + '.office',
    name: 'Office',
    entry: 'office.mjs',
    placement: 'teamOffice',
    modes: ['group'],
  };
  const office = { ...base, apiVersion: 15, panels: [panel] };
  assert.equal(pluginPanels(parsePluginManifest(office))[0]?.placement, 'teamOffice');
  for (const apiVersion of [4, 12, 13, 14])
    assert.throws(() => parsePluginManifest({ ...office, apiVersion }), /placement/);
  for (const modes of [['work'], ['group', 'chat'], ['group', 'group']])
    assert.throws(() => parsePluginManifest({ ...office, panels: [{ ...panel, modes }] }), /modes/);
  assert.throws(
    () =>
      parsePluginManifest({ ...office, tools: [{ ...tool, access: 'read', panelId: panel.id }] }),
    /tools/,
  );
  assert.doesNotThrow(() =>
    parsePluginManifest({
      ...office,
      tools: [{ ...tool, access: 'read' }],
      memory: { sources: ['profile'], suppress: [] },
    }),
  );
});
test('接口 11 允许无账号连接的工具或外观插件声明独立页面', () => {
  const page = { entry: 'page.mjs', description: 'Plugin page', author: 'Fixture' };
  const manifest = pluginManifestSchema.parse({
    ...base,
    apiVersion: 11,
    tools: [tool],
    page,
    settings: 'settings.mjs',
  });
  assert.deepEqual(pluginPage(manifest), page);
  assert.equal(
    pluginManifestSchema.safeParse({ ...base, apiVersion: 8, tools: [tool], page }).success,
    false,
  );
  assert.equal(
    pluginManifestSchema.safeParse({ ...base, apiVersion: 11, tools: [tool] }).success,
    true,
  );
  assert.equal(pluginManifestSchema.safeParse({ ...base, apiVersion: 11, page }).success, true);
  assert.equal(
    pluginManifestSchema.safeParse({
      ...base,
      apiVersion: 11,
      background: 'background.mjs',
      settings: 'settings.mjs',
      page,
    }).success,
    true,
  );
  assert.equal(
    pluginManifestSchema.safeParse({ ...base, apiVersion: 11, tools: [tool, tool] }).success,
    false,
  );
  assert.equal(
    pluginManifestSchema.safeParse({
      ...base,
      apiVersion: 11,
      tools: [{ ...tool, panelId: 'missing.panel' }],
    }).success,
    false,
  );
  assert.equal(
    pluginManifestSchema.safeParse({
      ...base,
      apiVersion: 11,
      tools: [tool],
      connections: [{ provider: 'notion', permissionSet: 'notion-read' }],
    }).success,
    false,
  );
});
const versions = [
  { apiVersion: 1, providers: [provider] },
  { apiVersion: 2, providers: [provider] },
  { apiVersion: 3, background: 'background.mjs' },
  { apiVersion: 4, panels: [panel] },
  { apiVersion: 5 },
  { apiVersion: 6, tools: [tool] },
  { apiVersion: 7, settings: 'settings.mjs' },
  { apiVersion: 8, tools: [tool] },
  { apiVersion: 9, background: 'background.mjs', settings: 'settings.mjs' },
];

test('版本 1–9 清单的旧输入和缺省字段保持兼容，非搜索插件不必声明来源', () => {
  for (const version of versions) {
    const manifest = pluginManifestSchema.parse({ ...base, ...version });
    assert.equal(manifest.apiVersion, version.apiVersion);
    assert.deepEqual(manifest.providers, version.apiVersion <= 2 ? [provider] : []);
    assert.deepEqual(pluginPermissions(manifest), []);
    assert.equal(pluginPanels(manifest).length, version.apiVersion === 4 ? 1 : 0);
    assert.deepEqual(pluginManifestSchema.parse(JSON.parse(JSON.stringify(manifest))), manifest);
    assert.equal(
      pluginManifestSchema.safeParse({ ...base, ...version, unknown: true }).success,
      false,
    );
  }
});

test('拆分契约后仍拒绝保留标识、跨插件面板和未声明的工具面板', () => {
  assert.equal(
    pluginManifestSchema.safeParse({ ...base, id: 'limea.reserved', apiVersion: 5 }).success,
    false,
  );
  assert.equal(pluginManifestSchema.safeParse({ ...base, apiVersion: 2 }).success, false);
  assert.equal(pluginManifestSchema.safeParse({ ...base, apiVersion: 3 }).success, false);
  assert.equal(
    pluginManifestSchema.safeParse({
      ...base,
      apiVersion: 4,
      panels: [{ ...panel, id: 'other.panel' }],
    }).success,
    false,
  );
  assert.equal(
    pluginManifestSchema.safeParse({
      ...base,
      apiVersion: 6,
      tools: [{ ...tool, panelId: panel.id }],
    }).success,
    false,
  );
  assert.equal(
    pluginManifestSchema.safeParse({ ...base, apiVersion: 8, tools: [tool, tool] }).success,
    false,
  );
});

test('独立插件可声明静态图标，面板图标保持优先且不把其他资源当成图标', () => {
  const appearance = (resources: string[]) =>
    pluginManifestSchema.parse({ ...base, apiVersion: 9, resources });
  assert.equal(
    pluginIconResource(appearance(['preview.png', 'assets/icon.png'])),
    'assets/icon.png',
  );
  assert.equal(
    pluginIconResource(appearance(['icon.mjs', 'preview.png', 'not-icon.png'])),
    undefined,
  );
  assert.equal(
    pluginIconResource(
      pluginManifestSchema.parse({
        ...base,
        apiVersion: 9,
        resources: ['assets/icon.png'],
        panels: [{ ...panel, icon: 'panel.webp' }],
      }),
    ),
    'panel.webp',
  );
  assert.equal(
    pluginIconResource(pluginManifestSchema.parse({ ...base, ...versions[0] })),
    undefined,
  );
});

test('工具品牌可覆盖默认名称与图标，但不能声明外部资源或空名称', () => {
  const manifest = pluginManifestSchema.parse({
    ...base,
    apiVersion: 6,
    tools: [tool],
    resources: ['icon.png'],
  });
  assert.deepEqual(pluginToolPresentation(manifest), { name: base.name, icon: 'icon.png' });
  assert.deepEqual(
    pluginToolPresentation(
      pluginManifestSchema.parse({
        ...manifest,
        toolPresentation: { name: 'Notion', icon: 'brand.webp' },
      }),
    ),
    { name: 'Notion', icon: 'brand.webp' },
  );
  for (const icon of [
    'https://example.test/icon.png',
    '../icon.png',
    'C:/icon.png',
    'icon.mjs',
    'data:image/png;base64,AAAA',
  ]) {
    assert.equal(
      pluginManifestSchema.safeParse({ ...manifest, toolPresentation: { icon } }).success,
      false,
    );
  }
  for (const name of ['', '  ', 'a'.repeat(65)])
    assert.equal(
      pluginManifestSchema.safeParse({ ...manifest, toolPresentation: { name } }).success,
      false,
    );
  assert.equal(
    pluginManifestSchema.safeParse({
      ...manifest,
      toolPresentation: { name: 'Notion', renderer: 'page.mjs' },
    }).success,
    false,
  );
});

test('公共路径与 JSON 校验仍保护跨进程输入边界', () => {
  for (const path of ['../secret', '/absolute', 'C:/secret', 'dir\\file', 'dir/./file']) {
    assert.equal(localAsset.safeParse(path).success, false);
  }
  assert.equal(localAsset.parse('assets/icon.png'), 'assets/icon.png');
  for (const payload of [undefined, NaN, Infinity, { nested: undefined }, { callback() {} }]) {
    assert.equal(jsonValue.safeParse(payload).success, false);
  }
  assert.deepEqual(pluginCommandInputSchema.parse({ pluginId: base.id, method: 'run' }), {
    pluginId: base.id,
    method: 'run',
  });
  assert.equal(
    pluginCommandInputSchema.safeParse({ pluginId: '../other', method: 'run' }).success,
    false,
  );
});

test('接口版本 12 要求工具声明写入级别，允许写插件自身数据', () => {
  const withoutAccess = { ...base, apiVersion: 12, tools: [tool] };
  assert.throws(
    () => parsePluginManifest(withoutAccess),
    (error) =>
      error instanceof Error && /plugin-manifest-field: tools\.0\.access/.test(error.message),
  );
  const local = parsePluginManifest({
    ...base,
    apiVersion: 12,
    tools: [{ ...tool, access: 'local' }],
  });
  assert.equal(local.apiVersion, 12);
  // 旧版本保持兼容：缺少写入级别仍可加载，按只读处理。
  assert.equal(
    pluginManifestSchema.safeParse({ ...base, apiVersion: 11, tools: [tool] }).success,
    true,
  );
});

test('接口版本 13 允许纯面板插件注册右侧标签，旧版本拒绝 tab 取值', () => {
  const panel = {
    id: 'fixture.compatibility.notes',
    name: 'Notes',
    entry: 'panel.mjs',
    icon: 'icon.png',
    placement: 'tab',
    modes: ['work', 'chat'],
  };
  const manifest = parsePluginManifest({ ...base, apiVersion: 13, panels: [panel] });
  assert.equal(manifest.apiVersion, 13);
  assert.deepEqual(
    pluginPanels(manifest).map((item) => item.placement),
    ['tab'],
  );
  for (const apiVersion of [4, 5, 12])
    assert.throws(
      () => parsePluginManifest({ ...base, apiVersion, panels: [panel] }),
      (error) =>
        error instanceof Error && /plugin-manifest-field: panels\.0\.placement/.test(error.message),
      `apiVersion ${apiVersion}`,
    );
  // 版本 13 沿用版本 12 的工具规则：工具仍须声明写入级别，面板 ID 仍须以插件 ID 开头。
  assert.throws(
    () => parsePluginManifest({ ...base, apiVersion: 13, panels: [panel], tools: [tool] }),
    (error) =>
      error instanceof Error && /plugin-manifest-field: tools\.0\.access/.test(error.message),
  );
  assert.equal(
    pluginManifestSchema.safeParse({
      ...base,
      apiVersion: 13,
      panels: [{ ...panel, id: 'other.notes' }],
    }).success,
    false,
  );
});

test('接口版本 14 继承标签与工具能力，记忆声明不会改变版本 13', () => {
  const panel = {
    id: `${base.id}.notes`,
    name: 'Notes',
    entry: 'panel.mjs',
    placement: 'tab',
    modes: ['work'],
  };
  const memory = { sources: ['profile'], suppress: ['profile'] };
  for (const extra of [{ panels: [panel] }, { memory }, { panels: [panel], memory }]) {
    const manifest = parsePluginManifest({
      ...base,
      apiVersion: 14,
      tools: [{ ...tool, access: 'local' }],
      ...extra,
    });
    assert.ok(manifest.apiVersion === 14);
    assert.equal(manifest.tools[0]?.access, 'local');
    if ('panels' in extra) assert.equal(pluginPanels(manifest)[0]?.placement, 'tab');
  }
  assert.throws(() => parsePluginManifest({ ...base, apiVersion: 13, memory }), /memory/);
  assert.throws(() => parsePluginManifest({ ...base, apiVersion: 14, tools: [tool] }), /access/);
});

test('接口版本 16 允许声明 character:town-events，旧版本声明时被拒绝', () => {
  const manifest = parsePluginManifest({
    ...base,
    id: 'chat.town',
    apiVersion: 16,
    permissions: ['character:town-state', 'character:town-residents', 'character:town-events'],
  });
  assert.equal(manifest.apiVersion, 16);
  assert.ok(manifest.permissions.includes('character:town-events'));
  for (const apiVersion of [3, 13, 14, 15]) {
    assert.throws(
      () =>
        parsePluginManifest({
          ...base,
          id: 'chat.town',
          apiVersion,
          ...(apiVersion === 3 ? { background: 'bg.mjs' } : {}),
          permissions: [
            'character:town-state',
            'character:town-residents',
            'character:town-events',
          ],
        }),
      /character:town-events/,
      `apiVersion ${apiVersion} should reject character:town-events`,
    );
  }
});
