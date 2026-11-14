import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createShellCatalog } from './shells.ts';
import { discoverShells, isAppExecutionAlias } from './shell-discovery.ts';
import { openDatabase } from '../database/open-database.ts';
import { shellLabel } from '../../shared/commands/shell-choice.ts';
import type {
  ShellCatalogCache,
  ShellDialect,
  ShellSnapshot,
} from '../../shared/contracts/commands.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';

const shells: ShellSnapshot[] = (
  [
    ['bash', '5.2'],
    ['pwsh', '7.6'],
    ['cmd', '10.0'],
    ['pwsh', '5.1'],
  ] as [ShellDialect, string][]
).map(([dialect, version], i) => ({
  id: 'shell-' + i,
  file: process.execPath,
  dialect,
  name: 'shell-' + i,
  version,
  platform: process.platform,
  args: [],
}));
const catalogValue = (items: ShellSnapshot[]): ShellCatalogCache => ({
  version: 1,
  platform: process.platform,
  detectedAt: 12345,
  entries: items.map((shell) => ({ shell, size: 1, modifiedAt: 1 })),
});
function memoryStore(initial: ShellCatalogCache | null = null) {
  let cache = initial,
    selected = 'auto',
    dialect: ShellDialect | null = null;
  return {
    getCommandPreference: async () => selected,
    saveCommandPreference: async (value: string, nextDialect?: ShellDialect) => {
      selected = value;
      dialect = nextDialect ?? null;
    },
    getCommandPreferenceDialect: async () => dialect,
    getShellCatalog: async () => cache,
    saveShellCatalog: async (value: ShellCatalogCache) => {
      cache = value;
    },
  };
}

test('自动选择按固定优先级覆盖全部16种安装组合，手动选择不受排序影响', async () => {
  for (let mask = 0; mask < 16; mask++) {
    const available = shells.filter((_, i) => mask & (1 << i));
    const store = memoryStore(catalogValue([...available].reverse()));
    const catalog = createShellCatalog(store, {
      discover: async () => catalogValue(available),
      inspect: async () => true,
    });
    const view = await catalog.settings();
    assert.deepEqual(
      view.installations.map((i) => i.id),
      available.map((i) => i.id),
    );
    if (available.length) {
      assert.equal((await catalog.forMode('full')).id, available[0].id);
      const last = available.at(-1);
      await catalog.select(last.id);
      assert.equal((await catalog.forMode('full')).id, last.id);
    } else await assert.rejects(catalog.forMode('full'), { code: 'SHELL_UNAVAILABLE' });
  }
  assert.deepEqual(shells.map(shellLabel), ['Bash', 'PowerShell 7', 'CMD', 'PowerShell 5.1']);
});

test('冷启动并发合并检测，暖缓存的设置与选择不启动版本探测', async () => {
  const store = memoryStore();
  let count = 0;
  const gate = Promise.withResolvers<void>();
  const catalog = createShellCatalog(store, {
    discover: async () => {
      count++;
      await gate.promise;
      return catalogValue(shells);
    },
    inspect: async () => true,
  });
  const pending = [catalog.settings(), catalog.settings(), catalog.refresh()];
  await new Promise((accept) => setImmediate(accept));
  assert.equal(count, 1);
  gate.resolve();
  await Promise.all(pending);
  await catalog.settings();
  await catalog.select(shells[3].id);
  await catalog.forMode('full');
  assert.equal(count, 1);
  const reopened = createShellCatalog(store, {
    discover: async () => {
      throw new Error('缓存读取不应启动探测');
    },
    inspect: async () => true,
  });
  assert.equal((await reopened.settings()).selected, shells[3].id);
  assert.equal((await reopened.forMode('full')).id, shells[3].id);
});

test(
  'Windows 受限模式静默跳过 Bash，保留偏好并在切回完全访问时恢复',
  { skip: process.platform !== 'win32' },
  async () => {
    for (let mask = 0; mask < 16; mask++) {
      const available = shells.filter((_, i) => mask & (1 << i));
      const store = memoryStore(catalogValue(available));
      const catalog = createShellCatalog(store, {
        discover: async () => catalogValue(available),
        inspect: async () => true,
      });
      if (available.some((i) => i.dialect === 'bash')) await catalog.select(shells[0].id);
      const expected = available.find((i) => i.dialect !== 'bash');
      for (const mode of ['request', 'auto'] as const) {
        if (expected) assert.equal((await catalog.forMode(mode)).id, expected.id);
        else await assert.rejects(catalog.forMode(mode), { code: 'SHELL_UNAVAILABLE' });
      }
      if (available[0]?.dialect === 'bash') {
        assert.equal((await catalog.settings()).selected, shells[0].id);
        assert.equal((await catalog.forMode('full')).id, shells[0].id);
      }
    }
    const store = memoryStore(catalogValue(shells));
    const catalog = createShellCatalog(store, {
      discover: async () => catalogValue([shells[2], shells[3]]),
      inspect: async () => true,
    });
    await catalog.select(shells[0].id);
    await catalog.refresh();
    assert.equal(
      (await catalog.forMode('auto')).id,
      shells[2].id,
      'Bash 安装消失后仍可依据已保存方言回退',
    );
    await assert.rejects(catalog.forMode('full'), { code: 'SHELL_UNAVAILABLE' });
    await catalog.select(shells[3].id);
    assert.equal(
      (await catalog.forMode('auto')).id,
      shells[3].id,
      '手动选择其他解释器仍优先于自动排序',
    );
  },
);

test('后台检测不阻塞缓存展示，失败保留结果，安装消失保留手动选择', async () => {
  const store = memoryStore(catalogValue(shells));
  const gate = Promise.withResolvers<ShellCatalogCache>();
  const catalog = createShellCatalog(store, {
    discover: () => gate.promise,
    inspect: async () => true,
  });
  await catalog.start();
  assert.equal((await catalog.settings()).installations.length, 4);
  const failure = assert.rejects(catalog.refresh(), /probe-failed/);
  gate.reject(new Error('probe-failed'));
  await failure;
  assert.equal((await catalog.settings()).refreshFailed, true);
  assert.equal((await catalog.settings()).installations.length, 4);
  await catalog.select(shells[3].id);
  const next = createShellCatalog(store, {
    discover: async () => catalogValue([shells[2]]),
    inspect: async () => true,
  });
  const refreshed = await next.settings(true);
  assert.equal(refreshed.selected, shells[3].id);
  assert.equal(refreshed.resolved, null);
  await assert.rejects(next.forMode('full'), { code: 'SHELL_UNAVAILABLE' });
});

test('安装文件失效在运行快照形成前拒绝，不覆盖偏好或执行其他解释器', async () => {
  const store = memoryStore(catalogValue(shells));
  await store.saveCommandPreference(shells[1].id);
  let probes = 0;
  const catalog = createShellCatalog(store, {
    discover: async () => {
      probes++;
      return catalogValue(shells);
    },
    inspect: async () => false,
  });
  await assert.rejects(catalog.forMode('full'), { code: 'SHELL_UNAVAILABLE' });
  assert.equal(probes, 0);
  assert.equal(await store.getCommandPreference(), shells[1].id);
});

test('安装缓存与选择分别持久化，重开数据库无需重新探测', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-shell-cache-'));
  let db: Awaited<ReturnType<typeof openDatabase>> | null = null;
  const options = {
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  };
  try {
    db = await openDatabase(options);
    // 生产仓储暴露同步方法，业务端口是异步的：按方法名逐个包一层 Promise。
    const wrap = () =>
      Object.fromEntries(
        (Object.entries(db.store) as [string, (...args: unknown[]) => unknown][]).map(
          ([key, fn]) => [key, async (...args: unknown[]) => fn(...args)],
        ),
      ) as unknown as Parameters<typeof createShellCatalog>[0];
    const catalog = createShellCatalog(wrap(), {
      discover: async () => catalogValue(shells),
      inspect: async () => true,
    });
    await catalog.settings();
    await catalog.select(shells[3].id);
    assert.equal(db.store.getDefaultPermission(), 'auto');
    db.store.saveDefaultPermission('full');
    assert.throws(() => db.store.saveDefaultPermission('invalid' as PermissionMode));
    db.close();
    db = await openDatabase(options);
    const restored = createShellCatalog(wrap(), {
      discover: async () => {
        throw new Error('unnecessary-probe');
      },
      inspect: async () => true,
    });
    assert.deepEqual(db.store.getShellCatalog(), catalogValue(shells));
    assert.equal((await restored.settings()).selected, shells[3].id);
    assert.equal((await restored.forMode('full')).id, shells[3].id);
    assert.equal(db.store.getCommandPreferenceDialect(), 'pwsh');
    assert.equal(db.store.getDefaultPermission(), 'full');
  } finally {
    db?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('应用执行别名（含商店版 PowerShell Preview 的包名子目录）不作为候选', () => {
  const apps = String.raw`C:\Users\u\AppData\Local\Microsoft\WindowsApps`;
  assert.equal(isAppExecutionAlias(String.raw`${apps}\pwsh.exe`), true);
  assert.equal(
    isAppExecutionAlias(String.raw`${apps}\Microsoft.PowerShellPreview_8wekyb3d8bbwe\pwsh.exe`),
    true,
  );
  assert.equal(isAppExecutionAlias(apps.toLowerCase() + '/microsoft.powershell_x/pwsh.exe'), true);
  assert.equal(isAppExecutionAlias(String.raw`C:\Program Files\PowerShell\7\pwsh.exe`), false);
  assert.equal(
    isAppExecutionAlias(
      String.raw`C:\Program Files\WindowsApps\Microsoft.PowerShell_7.6.6.0_x64__8wekyb3d8bbwe\pwsh.exe`,
    ),
    false,
    '商店包真实安装位置由 Get-AppxPackage 提供，不按别名排除',
  );
});

test(
  'PATH 含带包名子目录的执行别名时，终端检测仍返回系统解释器',
  { skip: process.platform !== 'win32' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-shell-alias-'));
    const alias = join(
      directory,
      'Microsoft',
      'WindowsApps',
      'Microsoft.PowerShellPreview_8wekyb3d8bbwe',
    );
    const path = process.env['PATH'];
    try {
      await mkdir(alias, { recursive: true });
      // 不可执行的占位文件：一旦被当作候选探测，检测会整体失败。
      await writeFile(join(alias, 'pwsh.exe'), 'not an executable');
      process.env['PATH'] = alias + delimiter + (path ?? '');
      const result = await discoverShells();
      const files = result.entries.map((entry) => entry.shell.file.toLowerCase());
      assert.ok(!files.some((file) => file.startsWith(alias.toLowerCase())));
      assert.ok(result.entries.some((entry) => entry.shell.dialect === 'cmd'));
    } finally {
      process.env['PATH'] = path;
      await rm(directory, { recursive: true, force: true });
    }
  },
);
