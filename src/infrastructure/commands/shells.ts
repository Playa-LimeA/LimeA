import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { CommandStore } from '../../harness/ports/command-store.ts';
import type { ShellCatalog } from '../../application/ports/shell-catalog.ts';
import {
  CommandError,
  shellCatalogSchema,
  type CommandSettings,
  type ShellSnapshot,
  type ShellCatalogCache,
} from '../../shared/contracts/commands.ts';
import { shellPriority } from '../../shared/commands/shell-choice.ts';
import { restrictedShellReason } from './shell-support.ts';
import { discoverShells } from './shell-discovery.ts';

type CatalogStore = Pick<CommandStore, 'getCommandPreference' | 'saveCommandPreference'> &
  Partial<
    Pick<CommandStore, 'getShellCatalog' | 'saveShellCatalog' | 'getCommandPreferenceDialect'>
  >;
export function createShellCatalog(
  store: CatalogStore,
  options: {
    discover?: () => Promise<ShellCatalogCache>;
    inspect?: (entry: ShellCatalogCache['entries'][number]) => Promise<boolean>;
  } = {},
): ShellCatalog {
  let cache: ShellCatalogCache | null = null;
  let load: Promise<void> | undefined;
  let checking: Promise<void> | undefined;
  let failed = false;
  async function loadCache() {
    load ??= (async () => {
      const saved = await store.getShellCatalog?.();
      const parsed = shellCatalogSchema.safeParse(saved);
      if (parsed.success && parsed.data.platform === process.platform) cache = parsed.data;
    })().catch((error: unknown) => {
      load = undefined;
      throw error;
    });
    await load;
  }
  async function refresh() {
    await loadCache();
    checking ??= (async () => {
      try {
        const value = shellCatalogSchema.parse(await (options.discover ?? discoverShells)());
        if (value.platform !== process.platform) throw new Error('catalog-platform');
        await store.saveShellCatalog?.(value);
        cache = value;
        failed = false;
      } catch (error) {
        failed = true;
        throw error;
      }
    })().finally(() => {
      checking = undefined;
    });
    await checking;
  }
  const installations = () =>
    (cache?.entries ?? [])
      .map(({ shell }) => {
        const reason = shell.platform === 'win32' ? restrictedShellReason(shell) : null;
        return { ...shell, available: true, ...(reason ? { reason } : {}) };
      })
      .sort((a, b) => shellPriority(a) - shellPriority(b));
  async function settings(force = false): Promise<CommandSettings> {
    await loadCache();
    if (force || !cache) await refresh();
    const selected = await store.getCommandPreference();
    const found = installations();
    const entry = selected === 'auto' ? found[0] : found.find((i) => i.id === selected);
    const resolved = entry ? shellSnapshotSchemaOnly(entry) : null;
    const selectedDialect =
      selected !== 'auto'
        ? (entry?.dialect ?? (await store.getCommandPreferenceDialect?.()))
        : undefined;
    return {
      selected,
      ...(selectedDialect ? { selectedDialect } : {}),
      installations: found,
      resolved,
      ...(cache ? { detectedAt: cache.detectedAt } : {}),
      ...(failed ? { refreshFailed: true } : {}),
    };
  }
  async function inspect(shell: ShellSnapshot): Promise<boolean> {
    const entry = cache?.entries.find((i) => i.shell.id === shell.id);
    if (!entry) return false;
    if (options.inspect) return options.inspect(entry);
    try {
      await access(shell.file, constants.X_OK);
      const info = await stat(shell.file);
      return info.size === entry.size && info.mtimeMs === entry.modifiedAt;
    } catch {
      return false;
    }
  }
  async function forMode(mode: 'request' | 'auto' | 'full'): Promise<ShellSnapshot> {
    let value = await settings();
    // Bash 是保存的偏好；受限运行在模型生成命令前解析为实际支持的解释器。
    const fallback = () =>
      value.selected === 'auto' ||
      (mode !== 'full' && process.platform === 'win32' && value.selectedDialect === 'bash');
    const choose = () =>
      fallback()
        ? value.installations.find(
            (i) => mode === 'full' || i.platform !== 'win32' || !restrictedShellReason(i),
          )
        : value.installations.find((i) => i.id === value.selected);
    let item = choose();
    if (fallback() && (!item || !(await inspect(item)))) {
      await refresh();
      value = await settings();
      item = choose();
    }
    if (!item || !(await inspect(item)))
      throw new CommandError('SHELL_UNAVAILABLE', '所选终端安装已不可用，请在设置中刷新或重新选择');
    const reason =
      mode !== 'full' && item.platform === 'win32' ? restrictedShellReason(item) : null;
    if (reason) throw new CommandError('SANDBOX_SHELL_UNSUPPORTED', reason);
    return shellSnapshotSchemaOnly(item);
  }
  return {
    settings,
    refresh,
    async start() {
      await loadCache();
      // 缓存可立即展示；后台复查失败保留最近成功结果，设置页可手动重试。
      void refresh().catch(() => {});
    },
    forMode,
    async select(selected: string) {
      const value = await settings();
      if (selected !== 'auto' && !value.installations.some((i) => i.id === selected))
        throw new CommandError('SHELL_UNAVAILABLE', '所选终端安装已不可用，请重新选择');
      await store.saveCommandPreference(
        selected,
        value.installations.find((i) => i.id === selected)?.dialect,
      );
      return settings();
    },
    async resolve(
      override?: 'auto' | 'bash' | 'pwsh' | 'cmd',
      runSnapshot?: ShellSnapshot,
    ): Promise<ShellSnapshot> {
      if (runSnapshot) {
        if (override && override !== 'auto' && override !== runSnapshot.dialect)
          throw new CommandError(
            'SHELL_SELECTION_MISMATCH',
            `本轮已选择 ${runSnapshot.name}（${runSnapshot.dialect}），不能改用 ${override}；请按所选命令行编写命令并省略 shell 参数`,
          );
        try {
          await access(runSnapshot.file, constants.X_OK);
          return runSnapshot;
        } catch {
          throw new CommandError(
            'SHELL_UNAVAILABLE',
            '本轮终端安装已不可用，请在设置中选择后开始新运行',
          );
        }
      }
      const value = await settings();
      const item =
        override && override !== 'auto'
          ? value.installations.find((i) => i.dialect === override)
          : value.resolved;
      if (!item)
        throw new CommandError(
          'SHELL_UNAVAILABLE',
          '没有可用的终端，请在设置→常规→集成终端Shell 中选择可用安装',
        );
      return shellSnapshotSchemaOnly(item);
    },
  };
}
function shellSnapshotSchemaOnly(value: ShellSnapshot): ShellSnapshot {
  return {
    id: value.id,
    file: value.file,
    dialect: value.dialect,
    name: value.name,
    version: value.version,
    platform: value.platform,
    args: value.args,
  };
}
export type { ShellCatalog };
