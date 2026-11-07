import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import semver from 'semver';
import sharp from 'sharp';
import { readBoundedArchive } from '../../infrastructure/filesystem/bounded-archive.ts';
import { inspectPlugin } from '../../plugins/backend/plugin-host.ts';
import { pluginPermissions } from '../../shared/contracts/plugin-manifest.ts';
import {
  PLUGIN_MARKET_CATALOGS,
  PLUGIN_MARKET_ROOTS,
  pluginMarketCatalogSchema,
  pluginMarketSelectionSchema,
  type PluginMarketItem,
  type PluginMarketSelection,
} from '../../shared/contracts/plugin-market.ts';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import type { createPluginService } from '../../application/plugins/plugin-service.ts';

const PACKAGE_LIMIT = 32 * 1024 * 1024;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Plugins = Pick<ReturnType<typeof createPluginService>, 'settings' | 'import'>;

export function createPluginMarketService(options: {
  plugins: Plugins;
  hostVersion: string;
  fetch?: typeof fetch;
  /** 与角色商店共用下载源；读取失败按 GitHub 处理。 */
  source?: () => Promise<CharacterMarketSource>;
}) {
  const fetcher = options.fetch ?? fetch;
  let installing = false;
  const icons = new Map<string, string>();
  let shownCatalog:
    | {
        source: CharacterMarketSource;
        entries: ReturnType<typeof pluginMarketCatalogSchema.parse>['plugins'];
      }
    | undefined;
  async function resolveSource(): Promise<CharacterMarketSource> {
    return (await options.source?.().catch(() => 'github' as const)) ?? 'github';
  }
  async function download(
    source: CharacterMarketSource,
    path: string,
    maxBytes: number,
    missingIsEmpty = false,
  ) {
    const isCatalog = path === 'catalog.json';
    const response = await fetcher(
      isCatalog ? PLUGIN_MARKET_CATALOGS[source] : new URL(path, PLUGIN_MARKET_ROOTS[source]),
      {
        signal: AbortSignal.timeout(60_000),
        redirect: 'error',
        ...(isCatalog
          ? {
              cache: 'no-store' as const,
              headers: {
                'Cache-Control': 'no-cache',
                ...(source === 'github' ? { Accept: 'application/vnd.github.raw+json' } : {}),
              },
            }
          : {}),
      },
    );
    if (response.status === 404 && missingIsEmpty) return null;
    if (!response.ok || !response.body) throw new Error(`插件市场请求失败 (${response.status})`);
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      if (Number(response.headers.get('content-length')) > maxBytes)
        throw new Error('插件市场文件超过大小限制');
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new Error('插件市场文件超过大小限制');
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  async function catalog(source: CharacterMarketSource) {
    const bytes = await download(source, 'catalog.json', 1024 * 1024, true);
    if (!bytes) {
      shownCatalog = { source, entries: [] };
      return [];
    }
    const data = pluginMarketCatalogSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
    for (const item of data.plugins) {
      if (!semver.valid(item.version) || !semver.validRange(item.hostVersion))
        throw new Error('插件市场版本信息无效');
    }
    shownCatalog = { source, entries: data.plugins };
    return data.plugins;
  }
  async function selected(raw: PluginMarketSelection, useShownCatalog = false) {
    const input = pluginMarketSelectionSchema.parse(raw);
    const source = await resolveSource();
    const entries =
      useShownCatalog && shownCatalog?.source === source
        ? shownCatalog.entries
        : await catalog(source);
    const item = entries.find((entry) => entry.id === input.id);
    if (!item || item.sha256 !== input.sha256) throw new Error('插件市场内容已变化，请刷新后重试');
    return { item, source };
  }
  return {
    async list(): Promise<PluginMarketItem[]> {
      const source = await resolveSource();
      const entries = await catalog(source);
      const local = options.plugins.settings();
      return entries.map((entry) => {
        const installed = local.plugins.find((item) => item.id === entry.id);
        return {
          ...entry,
          compatible: semver.satisfies(options.hostVersion, entry.hostVersion),
          installedVersion: installed?.version ?? null,
          installedStatus: installed?.status ?? null,
          updateAvailable: Boolean(
            installed &&
            semver.valid(installed.version) &&
            semver.gt(entry.version, installed.version),
          ),
        };
      });
    },
    async icon(input: PluginMarketSelection) {
      // Icons belong to the displayed list. Only list refreshes and installs need a fresh
      // catalog read; fetching it for each thumbnail quickly exhausts anonymous limits.
      const { item, source } = await selected(input, true);
      if (!item.icon) return null;
      const cached = icons.get(item.icon.sha256);
      if (cached) return cached;
      const bytes = await download(source, item.icon.path, 2 * 1024 * 1024);
      if (!bytes || digest(bytes) !== item.icon.sha256) throw new Error('插件图标校验失败');
      const output = await sharp(bytes, { limitInputPixels: 16_000_000 })
        .resize(128, 128, { fit: 'cover' })
        .webp()
        .toBuffer();
      const image = `data:image/webp;base64,${output.toString('base64')}`;
      if (icons.size >= 100) icons.delete(icons.keys().next().value!);
      icons.set(item.icon.sha256, image);
      return image;
    },
    async install(input: PluginMarketSelection) {
      if (installing) throw new Error('另一个插件正在安装，请稍后重试');
      installing = true;
      let directory: string | undefined;
      try {
        const { item, source } = await selected(input);
        if (!semver.satisfies(options.hostVersion, item.hostVersion))
          throw new Error('插件不兼容当前 LimeA 版本');
        const local = options.plugins.settings().plugins.find((entry) => entry.id === item.id);
        if (local && !input.update) throw new Error('插件标识已存在，请从已有插件执行升级');
        if (!local && input.update) throw new Error('待升级的插件已移除，请重新安装');
        if (local && semver.valid(local.version) && semver.lt(item.version, local.version))
          throw new Error('已安装更新版本，无需降级');
        const bytes = await download(source, item.archive, PACKAGE_LIMIT);
        if (!bytes || digest(bytes) !== item.sha256)
          throw new Error('插件安装包校验失败，请刷新后重试');
        const files = await readBoundedArchive(bytes, {
          label: '插件安装包',
          maxBytes: PACKAGE_LIMIT,
          maxExpanded: PACKAGE_LIMIT,
          maxFile: PACKAGE_LIMIT,
          maxEntries: 5000,
        });
        directory = await mkdtemp(join(tmpdir(), 'limea-plugin-market-'));
        for (const [path, content] of files) {
          const target = join(directory, path);
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, content, { flag: 'wx' });
        }
        const { manifest } = await inspectPlugin(directory);
        if (
          manifest.id !== item.id ||
          manifest.name !== item.name ||
          manifest.version !== item.version ||
          manifest.hostVersion !== item.hostVersion ||
          JSON.stringify([...pluginPermissions(manifest)].sort()) !==
            JSON.stringify([...item.permissions].sort())
        ) {
          throw new Error('插件清单与市场信息不一致');
        }
        // Import persists the installation through the existing plugin service. It never runs new code.
        return await options.plugins.import(directory, input.update ? item.id : undefined, {
          ...(item.tier ? { tier: item.tier } : {}),
          category: item.category,
        });
      } finally {
        if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
        installing = false;
      }
    },
  };
}
