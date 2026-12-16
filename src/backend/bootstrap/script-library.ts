import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import type { GameStore, MysteryScriptInstallRecord } from '../../application/ports/game-store.ts';
import type { ScriptPackages } from '../../application/games/mystery-script/match-service.ts';
import { readBoundedArchive } from '../../infrastructure/filesystem/bounded-archive.ts';
import {
  PLUGIN_MARKET_GITCODE_ROOT,
  PLUGIN_MARKET_ROOTS,
} from '../../shared/contracts/plugin-market.ts';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import {
  parseScript,
  SCRIPT_FORMAT,
  SCRIPT_JSON_MAX_BYTES,
  scriptCatalogSchema,
  ScriptFormatError,
  type ScriptCatalogEntry,
  type ScriptData,
} from '../../shared/games/mystery-script/format.ts';
import type {
  MysteryCatalogItem,
  MysteryScriptSummary,
} from '../../shared/games/mystery-script/view.ts';
import { GameCenterError } from '../../application/games/kernel/model-calls.ts';
import { downloadMarketFile } from './market-download.ts';

/**
 * 剧本杀剧本库：在线目录（插件仓库 scenarios/）、下载、本地导入、安装与启动核对。
 * 安装顺序：先在 .staging 解包并完成全部校验，再整体改名为 <剧本标识>/<包摘要>，最后写安装记录。
 * 设计见 docs/games/mystery-script-design.md 第 5 节。
 */

export const SCRIPT_PACKAGE_LIMITS = {
  maxBytes: 48 * 1024 * 1024,
  maxExpanded: 64 * 1024 * 1024,
  maxFile: 8 * 1024 * 1024,
  maxEntries: 2000,
} as const;
const DOWNLOAD_TIMEOUT_MS = 300_000;
const CATALOG_PATH = 'scenarios/catalog.json';
const CATALOGS: Record<CharacterMarketSource, string> = {
  github: `https://api.github.com/repos/Playa-LimeA/LimeA-Plugins/contents/${CATALOG_PATH}?ref=main`,
  gitcode: `${PLUGIN_MARKET_GITCODE_ROOT}${CATALOG_PATH}`,
};
const DIGEST = /^[0-9a-f]{64}$/;
const SCRIPT_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;

const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** 只接受文件头与扩展名一致的 WebP、PNG、JPEG。 */
function imageMatches(path: string, bytes: Buffer): boolean {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg'))
    return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (lower.endsWith('.webp'))
    return (
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  return false;
}

interface Loaded {
  script: ScriptData;
  assets: Set<string>;
}

export function createScriptLibrary(options: {
  root: string;
  store: Pick<
    GameStore,
    | 'putMysteryScriptInstall'
    | 'listMysteryScriptInstalls'
    | 'setMysteryScriptInstallState'
    | 'listReferencedMysteryScriptDigests'
  >;
  fetch?: typeof fetch;
  source?: () => Promise<CharacterMarketSource>;
  now?: () => number;
}): ScriptPackages & {
  reconcile(): Promise<void>;
  list(): Promise<MysteryScriptSummary[]>;
  catalog(): Promise<MysteryCatalogItem[]>;
  catalogCover(scriptId: string, sha256: string): Promise<string | null>;
  install(scriptId: string, sha256: string): Promise<MysteryScriptSummary>;
  importFile(path: string): Promise<MysteryScriptSummary>;
  remove(scriptId: string): Promise<void>;
} {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const cache = new Map<string, Loaded>();
  const covers = new Map<string, string>();
  let busy = false;
  let shown: { source: CharacterMarketSource; entries: ScriptCatalogEntry[] } | undefined;

  const directoryOf = (scriptId: string, digest: string) => join(options.root, scriptId, digest);
  const staging = join(options.root, '.staging');
  const source = async () => (await options.source?.().catch(() => 'github' as const)) ?? 'github';

  async function load(scriptId: string, digest: string): Promise<Loaded | null> {
    if (!SCRIPT_ID.test(scriptId) || !DIGEST.test(digest)) return null;
    const key = `${scriptId}/${digest}`;
    const cached = cache.get(key);
    if (cached) return cached;
    try {
      const directory = directoryOf(scriptId, digest);
      const raw = await readFile(join(directory, 'script.json'));
      if (raw.byteLength > SCRIPT_JSON_MAX_BYTES) return null;
      const assets = new Set<string>();
      const walk = async (relative: string) => {
        for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
          const child = `${relative}/${entry.name}`;
          if (entry.isDirectory()) await walk(child);
          else if (entry.isFile()) assets.add(child);
        }
      };
      await walk('assets').catch(() => undefined);
      const script = parseScript(JSON.parse(raw.toString('utf8')), assets);
      if (script.id !== scriptId) return null;
      const loaded = { script, assets };
      cache.set(key, loaded);
      return loaded;
    } catch {
      return null;
    }
  }

  function current(records: MysteryScriptInstallRecord[]): MysteryScriptInstallRecord[] {
    const latest = new Map<string, MysteryScriptInstallRecord>();
    for (const record of records) {
      if (record.removedAt !== null) continue;
      const seen = latest.get(record.scriptId);
      if (!seen || record.installedAt > seen.installedAt) latest.set(record.scriptId, record);
    }
    return [...latest.values()];
  }

  function summaryOf(
    record: MysteryScriptInstallRecord,
    loaded: Loaded | null,
  ): MysteryScriptSummary {
    const script = loaded?.script;
    return {
      scriptId: record.scriptId,
      digest: record.digest,
      version: record.version,
      title: script?.title ?? record.title,
      author: script?.author ?? '',
      summary: script?.summary ?? '',
      rating: script?.rating ?? 'general',
      durationMinutes: script?.durationMinutes ?? [0, 0],
      players: script?.roles.length ?? 0,
      cover: script?.cover ? `limea-script://${record.digest}/${script.cover}` : null,
      source: record.source,
      broken: record.broken || !loaded,
    };
  }

  /** 校验字节并安装；返回安装记录。 */
  async function installBytes(
    bytes: Buffer,
    installSource: MysteryScriptInstallRecord['source'],
    expected?: ScriptCatalogEntry,
  ): Promise<MysteryScriptInstallRecord> {
    const digest = digestOf(bytes);
    const files = await readBoundedArchive(bytes, {
      label: '剧本包',
      ...SCRIPT_PACKAGE_LIMITS,
    }).catch(() => {
      throw new GameCenterError('game-script-invalid');
    });
    const raw = files.get('script.json');
    if (!raw || raw.byteLength > SCRIPT_JSON_MAX_BYTES)
      throw new GameCenterError('game-script-invalid');
    const assets = new Set<string>();
    for (const [path, content] of files) {
      if (path === 'script.json') continue;
      if (!path.startsWith('assets/') || !imageMatches(path, content))
        throw new GameCenterError('game-script-invalid');
      assets.add(path);
    }
    let script: ScriptData;
    try {
      script = parseScript(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)),
        assets,
      );
    } catch (error) {
      throw new GameCenterError(
        error instanceof ScriptFormatError && error.code === 'script-needs-newer-app'
          ? 'game-script-needs-newer-app'
          : 'game-script-invalid',
      );
    }
    if (
      expected &&
      (expected.id !== script.id ||
        expected.version !== script.version ||
        expected.format !== script.format)
    )
      throw new GameCenterError('game-script-invalid');
    const target = directoryOf(script.id, digest);
    const exists = await stat(join(target, 'script.json')).then(
      () => true,
      () => false,
    );
    if (!exists) {
      const temporary = join(staging, randomUUID());
      try {
        for (const [path, content] of files) {
          const file = join(temporary, path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, content, { flag: 'wx' });
        }
        await mkdir(dirname(target), { recursive: true });
        await rm(target, { recursive: true, force: true });
        await rename(temporary, target);
      } finally {
        await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    const record: Omit<MysteryScriptInstallRecord, 'broken' | 'removedAt'> = {
      scriptId: script.id,
      digest,
      version: script.version,
      format: script.format,
      source: installSource,
      title: script.title.slice(0, 80),
      installedAt: now(),
    };
    await options.store.putMysteryScriptInstall(record);
    cache.delete(`${script.id}/${digest}`);
    return { ...record, broken: false, removedAt: null };
  }

  async function exclusive<T>(task: () => Promise<T>): Promise<T> {
    if (busy) throw new GameCenterError('game-script-busy');
    busy = true;
    try {
      return await task();
    } finally {
      busy = false;
    }
  }

  async function readCatalog(from: CharacterMarketSource): Promise<ScriptCatalogEntry[]> {
    const bytes = await downloadMarketFile({
      fetch: fetcher,
      url: CATALOGS[from],
      maxBytes: 1024 * 1024,
      label: '剧本库',
      noCache: true,
      githubRaw: from === 'github',
      missingIsEmpty: true,
    }).catch(() => {
      throw new GameCenterError('game-script-download-failed');
    });
    const entries = bytes
      ? scriptCatalogSchema.parse(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
        ).scripts
      : [];
    shown = { source: from, entries };
    return entries;
  }

  async function selected(scriptId: string, sha256: string, useShown: boolean) {
    const from = await source();
    const entries = useShown && shown?.source === from ? shown.entries : await readCatalog(from);
    const item = entries.find((entry) => entry.id === scriptId);
    if (!item || item.sha256 !== sha256) throw new GameCenterError('game-script-download-failed');
    return { item, from };
  }

  return {
    load,

    async reconcile() {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      await mkdir(options.root, { recursive: true });
      const records = await options.store.listMysteryScriptInstalls();
      const referenced = new Set(await options.store.listReferencedMysteryScriptDigests());
      const live = new Set(current(records).map((record) => `${record.scriptId}/${record.digest}`));
      const known = new Set(records.map((record) => `${record.scriptId}/${record.digest}`));
      for (const scriptDir of await readdir(options.root, { withFileTypes: true })) {
        if (!scriptDir.isDirectory() || !SCRIPT_ID.test(scriptDir.name)) continue;
        for (const versionDir of await readdir(join(options.root, scriptDir.name), {
          withFileTypes: true,
        })) {
          if (!versionDir.isDirectory() || !DIGEST.test(versionDir.name)) continue;
          const key = `${scriptDir.name}/${versionDir.name}`;
          // 没有记录的目录（安装中断）删除；不是当前版本、也没有对局引用的旧版本删除。
          if (!known.has(key) || (!live.has(key) && !referenced.has(versionDir.name)))
            await rm(join(options.root, key), { recursive: true, force: true });
        }
      }
      for (const record of records) {
        if (record.removedAt !== null && !referenced.has(record.digest)) continue;
        const ok = (await load(record.scriptId, record.digest)) !== null;
        if (ok === record.broken)
          await options.store.setMysteryScriptInstallState({
            scriptId: record.scriptId,
            digest: record.digest,
            broken: !ok,
          });
      }
    },

    async list() {
      const records = current(await options.store.listMysteryScriptInstalls());
      return Promise.all(
        records.map(async (record) =>
          summaryOf(record, await load(record.scriptId, record.digest)),
        ),
      );
    },

    async catalog() {
      const entries = await readCatalog(await source());
      const installed = current(await options.store.listMysteryScriptInstalls());
      return entries.map((entry) => {
        const local = installed.find((record) => record.scriptId === entry.id);
        return {
          id: entry.id,
          title: entry.title,
          author: entry.author,
          summary: entry.summary,
          version: entry.version,
          players: entry.players,
          genders: entry.genders,
          durationMinutes: entry.durationMinutes,
          rating: entry.rating,
          sha256: entry.sha256,
          compatible: entry.format <= SCRIPT_FORMAT,
          installedVersion: local?.version ?? null,
          updateAvailable: Boolean(local && local.digest !== entry.sha256),
          hasCover: Boolean(entry.cover),
        };
      });
    },

    async catalogCover(scriptId, sha256) {
      const { item, from } = await selected(scriptId, sha256, true);
      if (!item.cover) return null;
      const cached = covers.get(item.cover.sha256);
      if (cached) return cached;
      const bytes = await downloadMarketFile({
        fetch: fetcher,
        url: new URL(item.cover.path, PLUGIN_MARKET_ROOTS[from]),
        maxBytes: 2 * 1024 * 1024,
        label: '剧本库',
      }).catch(() => null);
      if (!bytes || digestOf(bytes) !== item.cover.sha256) return null;
      const output = await sharp(bytes, { limitInputPixels: 16_000_000 })
        .resize(360, 480, { fit: 'cover' })
        .webp()
        .toBuffer();
      const image = `data:image/webp;base64,${output.toString('base64')}`;
      if (covers.size >= 60) covers.delete(covers.keys().next().value!);
      covers.set(item.cover.sha256, image);
      return image;
    },

    install(scriptId, sha256) {
      return exclusive(async () => {
        const { item, from } = await selected(scriptId, sha256, false);
        if (item.format > SCRIPT_FORMAT) throw new GameCenterError('game-script-needs-newer-app');
        const bytes = await downloadMarketFile({
          fetch: fetcher,
          url: new URL(item.archive, PLUGIN_MARKET_ROOTS[from]),
          maxBytes: SCRIPT_PACKAGE_LIMITS.maxBytes,
          label: '剧本库',
          timeoutMs: DOWNLOAD_TIMEOUT_MS,
        }).catch(() => {
          throw new GameCenterError('game-script-download-failed');
        });
        if (!bytes || digestOf(bytes) !== item.sha256)
          throw new GameCenterError('game-script-download-failed');
        const record = await installBytes(bytes, 'market', item);
        return summaryOf(record, await load(record.scriptId, record.digest));
      });
    },

    importFile(path) {
      return exclusive(async () => {
        const info = await stat(path).catch(() => null);
        if (!info?.isFile() || info.size > SCRIPT_PACKAGE_LIMITS.maxBytes)
          throw new GameCenterError('game-script-invalid');
        const record = await installBytes(await readFile(path), 'import');
        return summaryOf(record, await load(record.scriptId, record.digest));
      });
    },

    async remove(scriptId) {
      // 只标记移除；文件在没有对局引用后，下次启动时由 reconcile 清理。
      const records = await options.store.listMysteryScriptInstalls();
      for (const record of records)
        if (record.scriptId === scriptId && record.removedAt === null)
          await options.store.setMysteryScriptInstallState({
            scriptId,
            digest: record.digest,
            removedAt: now(),
          });
    },
  };
}
