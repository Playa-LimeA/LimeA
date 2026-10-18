import { Context, type Fiber } from '@deepseek-ai/cordis';
import { readFile, readdir, lstat, mkdir, copyFile, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import semver from 'semver';
import type { SearchPluginContext, WebSearchProvider } from './search-api.ts';
import {
  searchPluginManifestSchema,
  type SearchPluginRecord,
} from '../../shared/contracts/web-search.ts';
import { searchError } from '../../infrastructure/web/search-http.ts';

export interface RegisteredSearchProvider {
  provider: WebSearchProvider;
  version: string;
  digest: string;
  pluginId: string;
}
export function createSearchPluginHost(hostVersion = '0.1.0') {
  const context = new Context();
  const providers = new Map<string, RegisteredSearchProvider>();
  const active = new Map<string, Fiber>();
  const failures = new Map<string, string>();
  const listeners = new Set<(pluginId: string) => void>();
  const register = (entry: RegisteredSearchProvider) => {
    if (providers.has(entry.provider.id)) throw searchError('search-duplicate-provider');
    providers.set(entry.provider.id, entry);
    return () => {
      if (providers.get(entry.provider.id) === entry) providers.delete(entry.provider.id);
    };
  };
  return {
    providers,
    failures,
    registerBuiltin(provider: WebSearchProvider) {
      return register({ provider, version: '1', digest: 'builtin', pluginId: 'limea.builtin' });
    },
    onDisable(listener: (pluginId: string) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load(record: SearchPluginRecord) {
      const { manifest } = record;
      if (active.has(manifest.id)) return;
      try {
        if (
          !semver.valid(manifest.version) ||
          !semver.validRange(manifest.hostVersion) ||
          !semver.satisfies(hostVersion, manifest.hostVersion)
        )
          throw searchError('search-plugin-incompatible');
        const checked = await inspectSearchPlugin(record.directory);
        if (
          checked.digest !== record.digest ||
          JSON.stringify(checked.manifest) !== JSON.stringify(record.manifest)
        )
          throw searchError('search-plugin-changed');
        // 保留原生动态导入，插件不进入应用构建依赖图。
        const loaded = (await import(
          /* @vite-ignore */ pathToFileURL(resolve(record.directory, manifest.entry)).href
        )) as { apply?: (ctx: SearchPluginContext) => void | Promise<void> };
        if (typeof loaded.apply !== 'function') throw searchError('search-plugin-invalid-entry');
        const fiber = context.plugin({
          name: manifest.id,
          async apply(ctx) {
            const facade: SearchPluginContext = {
              webSearch: {
                register(provider) {
                  if (
                    !manifest.providers.some((p) => p.id === provider.id) ||
                    provider.id.startsWith('limea.') ||
                    typeof provider.checkConfig !== 'function' ||
                    typeof provider.search !== 'function'
                  )
                    throw searchError('search-plugin-invalid-provider');
                  const declared = manifest.providers.find((p) => p.id === provider.id)!;
                  let revoke: (() => void) | undefined;
                  ctx.effect(() => {
                    revoke = register({
                      provider: {
                        id: provider.id,
                        name: declared.name,
                        checkConfig: provider.checkConfig.bind(provider),
                        search: provider.search.bind(provider),
                      },
                      version: manifest.version,
                      digest: record.digest,
                      pluginId: manifest.id,
                    });
                    return revoke;
                  });
                  return () => revoke?.();
                },
              },
              onDispose(dispose) {
                ctx.effect(() => dispose);
              },
            };
            await loaded.apply!(facade);
          },
        });
        active.set(manifest.id, fiber);
        try {
          await fiber;
        } catch (error) {
          await fiber.dispose();
          active.delete(manifest.id);
          throw error;
        }
        failures.delete(manifest.id);
      } catch {
        for (const [id, entry] of providers)
          if (entry.pluginId === manifest.id) providers.delete(id);
        failures.set(manifest.id, 'search-plugin-load-failed');
      }
    },
    async unload(pluginId: string) {
      for (const [id, entry] of providers) if (entry.pluginId === pluginId) providers.delete(id);
      for (const listener of listeners) listener(pluginId);
      try {
        await active.get(pluginId)?.dispose();
      } finally {
        active.delete(pluginId);
        failures.delete(pluginId);
      }
    },
    async dispose() {
      for (const id of active.keys()) for (const listener of listeners) listener(id);
      await context.fiber.dispose();
      providers.clear();
      active.clear();
    },
  };
}

/** 仅检查产物，不执行模块；导入与再次启用都验证全部内容摘要。 */
export async function inspectSearchPlugin(directory: string) {
  const root = await realpath(directory);
  const manifestPath = join(root, 'limea.plugin.json');
  if ((await lstat(manifestPath)).isSymbolicLink() || (await lstat(manifestPath)).size > 16384)
    throw searchError('search-plugin-invalid-manifest');
  const manifest = searchPluginManifestSchema.parse(
    JSON.parse(await readFile(manifestPath, 'utf8')),
  );
  if (
    !semver.valid(manifest.version) ||
    !semver.validRange(manifest.hostVersion) ||
    new Set(manifest.providers.map((p) => p.id)).size !== manifest.providers.length
  )
    throw searchError('search-plugin-invalid-manifest');
  const entry = resolve(root, manifest.entry);
  const entryRelative = relative(root, entry);
  if (
    !entryRelative ||
    entryRelative.startsWith('..') ||
    isAbsolute(entryRelative) ||
    !entry.endsWith('.mjs')
  )
    throw searchError('search-plugin-invalid-entry');
  const files: string[] = [];
  let bytes = 0;
  let entries = 0;
  async function walk(path: string) {
    for (const item of (await readdir(path, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (++entries > 5000 || item.isSymbolicLink())
        throw searchError('search-plugin-invalid-files');
      const full = join(path, item.name);
      if (item.isDirectory()) await walk(full);
      else if (item.isFile()) {
        bytes += (await lstat(full)).size;
        if (bytes > 32 * 1024 * 1024) throw searchError('search-plugin-too-large');
        files.push(relative(root, full));
      } else throw searchError('search-plugin-invalid-files');
    }
  }
  await walk(root);
  if (!files.includes(entryRelative)) throw searchError('search-plugin-invalid-entry');
  const hash = createHash('sha256');
  for (const file of files) {
    const content = await readFile(join(root, file));
    hash.update(JSON.stringify({ path: file.replaceAll('\\', '/'), bytes: content.byteLength }));
    hash.update('\0');
    hash.update(content);
  }
  return { manifest, digest: hash.digest('hex'), files, root };
}

export async function importSearchPlugin(
  directory: string,
  managedRoot: string,
  hostVersion = '0.1.0',
): Promise<SearchPluginRecord> {
  const checked = await inspectSearchPlugin(directory);
  if (!semver.satisfies(hostVersion, checked.manifest.hostVersion))
    throw searchError('search-plugin-incompatible');
  const target = join(managedRoot, `${checked.manifest.id}-${checked.digest}`);
  const staging = join(managedRoot, `.import-${randomUUID()}`);
  try {
    await mkdir(staging, { recursive: true });
    for (const file of checked.files) {
      const destination = join(staging, file);
      await mkdir(resolve(destination, '..'), { recursive: true });
      await copyFile(join(checked.root, file), destination);
    }
    const copied = await inspectSearchPlugin(staging);
    if (
      copied.digest !== checked.digest ||
      JSON.stringify(copied.manifest) !== JSON.stringify(checked.manifest)
    )
      throw searchError('search-plugin-changed');
    try {
      await rename(staging, target);
    } catch (error) {
      if (
        !['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '') ||
        (await inspectSearchPlugin(target)).digest !== checked.digest
      )
        throw error;
    }
  } finally {
    const stagingTarget = resolve(staging);
    const child = relative(resolve(managedRoot), stagingTarget);
    if (child.startsWith('.import-') && !child.includes('/') && !child.includes('\\'))
      await rm(stagingTarget, { recursive: true, force: true });
  }
  return {
    manifest: checked.manifest,
    directory: target,
    digest: checked.digest,
    enabled: false,
    pendingUpdate: false,
  };
}
