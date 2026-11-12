import { randomUUID } from 'node:crypto';
import type { MemoryProvider, PluginMemory } from '@limea/plugin-api';
import type { PluginManifest } from '../../shared/contracts/plugin-manifest.ts';
import { MEMORY_LIMITS } from '../../shared/contracts/memory.ts';
import {
  memoryContributionSchema,
  type MemoryPluginCollector,
  type MemoryPluginContribution,
  type MemoryPluginRequest,
} from '../../shared/contracts/plugin-memory.ts';

const failure = (code: string) => Object.assign(new Error(code), { code });
export function createMemoryRegistry() {
  const entries = new Map<
    string,
    {
      declaration: NonNullable<Extract<PluginManifest, { apiVersion: 13 }>['memory']>;
      alive: () => boolean;
      generation: string;
      provider: MemoryProvider | undefined;
    }
  >();
  function check(manifest: PluginManifest): void {
    if (!('memory' in manifest) || !manifest.memory || entries.has(manifest.id)) return;
    if (entries.size >= MEMORY_LIMITS.pluginCount) throw failure('plugin-memory-capacity');
    for (const source of manifest.memory.suppress)
      if ([...entries.values()].some((e) => e.declaration.suppress.includes(source)))
        throw failure('plugin-memory-suppress-conflict');
  }
  const collector: MemoryPluginCollector = {
    isActive: (pluginId, generation) => {
      const e = entries.get(pluginId);
      return Boolean(e?.alive() && e.generation === generation && e.provider);
    },
    async collect(request: MemoryPluginRequest, signal: AbortSignal) {
      const deadline = Date.now() + MEMORY_LIMITS.pluginsTimeoutMs,
        result: MemoryPluginContribution[] = [];
      const selected = [...entries].sort(([a], [b]) => a.localeCompare(b));
      for (
        let offset = 0;
        offset < selected.length && !signal.aborted && Date.now() < deadline;
        offset += 4
      ) {
        const batch = await Promise.all(
          selected
            .slice(offset, offset + 4)
            .map(async ([pluginId, entry]): Promise<MemoryPluginContribution[]> => {
              const scopes = request.scopes.filter((s) =>
                entry.declaration.sources.includes(s.source),
              );
              if (!entry.alive() || !entry.provider || !scopes.length) return [];
              const controller = new AbortController(),
                abort = () => controller.abort();
              signal.addEventListener('abort', abort, { once: true });
              let timer: ReturnType<typeof setTimeout> | undefined;
              try {
                const response = await Promise.race([
                  Promise.resolve().then(() =>
                    entry.provider!.contribute({ ...request, scopes }, controller.signal),
                  ),
                  new Promise<never>((_, reject) => {
                    timer = setTimeout(
                      () => {
                        controller.abort();
                        reject(failure('plugin-memory-timeout'));
                      },
                      Math.max(1, Math.min(MEMORY_LIMITS.pluginTimeoutMs, deadline - Date.now())),
                    );
                    controller.signal.addEventListener(
                      'abort',
                      () => reject(failure('plugin-memory-cancelled')),
                      { once: true },
                    );
                  }),
                ]);
                if (signal.aborted || !collector.isActive(pluginId, entry.generation)) return [];
                const parsed = memoryContributionSchema.parse(response);
                if (
                  Buffer.byteLength(JSON.stringify(parsed), 'utf8') > MEMORY_LIMITS.pluginBytes ||
                  parsed.contributions.reduce((n, c) => n + [...c.text].length, 0) >
                    MEMORY_LIMITS.pluginCharacters ||
                  parsed.contributions.some((c) => !scopes.some((s) => s.source === c.source))
                )
                  return [];
                return parsed.contributions
                  .filter((c) => c.text.trim())
                  .map((c) => ({
                    ...c,
                    pluginId,
                    generation: entry.generation,
                    suppress: entry.declaration.suppress.includes(c.source),
                  }));
              } catch {
                return [];
              } finally {
                if (timer) clearTimeout(timer);
                signal.removeEventListener('abort', abort);
              }
            }),
        );
        result.push(...batch.flat());
      }
      return result
        .filter((c) => collector.isActive(c.pluginId, c.generation))
        .sort((a, b) => a.pluginId.localeCompare(b.pluginId) || a.source.localeCompare(b.source));
    },
  };
  return {
    ...collector,
    check,
    reserve(manifest: PluginManifest, alive: () => boolean): PluginMemory | undefined {
      if (!('memory' in manifest) || !manifest.memory) return undefined;
      check(manifest);
      if (entries.has(manifest.id)) throw failure('plugin-memory-duplicate');
      const entry = {
        declaration: manifest.memory,
        alive,
        generation: randomUUID(),
        provider: undefined as MemoryProvider | undefined,
      };
      entries.set(manifest.id, entry);
      return {
        register(provider) {
          if (
            !alive() ||
            entries.get(manifest.id) !== entry ||
            entry.provider ||
            typeof provider?.contribute !== 'function'
          )
            throw failure('plugin-memory-undeclared');
          entry.provider = provider;
          return () => {
            if (entries.get(manifest.id) === entry) entry.provider = undefined;
          };
        },
      };
    },
    assertRegistered(manifest: PluginManifest) {
      if ('memory' in manifest && manifest.memory && !entries.get(manifest.id)?.provider)
        throw failure('plugin-memory-unregistered');
    },
    remove(pluginId: string) {
      entries.delete(pluginId);
    },
  };
}
