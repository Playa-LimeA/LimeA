import type { DatabaseSync } from 'node:sqlite';
import { pluginId as pluginIdSchema } from '../../shared/contracts/plugin-common.ts';
import {
  pluginRecordSchema,
  pluginStateSchema,
  DEFAULT_PLUGIN_STATE,
} from '../../shared/contracts/plugin-management.ts';
import { parsePluginManifest } from '../../shared/contracts/plugin-manifest.ts';
import {
  pluginTeamDirectGrantSchema,
  type PluginStore,
  type PluginTeamDirectStore,
} from '../../application/ports/plugin-store.ts';
import { fail } from './errors.ts';
import { groupConnectorTools } from '../../application/connections/providers/group-connector-tools.ts';

/** 清单解析失败的插件记录：原始条目留在隔离区，不再让整份配置失效。 */
interface QuarantineEntry {
  directory: string;
  error: string;
  /** 原始记录：payload 会被下一次保存改写成合法集合，这里保留以便恢复与排查。 */
  record?: unknown;
}

type PluginRepositoryStore = PluginStore & PluginTeamDirectStore;

export function createPluginRepositories(db: DatabaseSync): {
  [K in keyof PluginRepositoryStore]: (
    ...args: Parameters<PluginRepositoryStore[K]>
  ) => Awaited<ReturnType<PluginRepositoryStore[K]>>;
} {
  const readQuarantine = (): QuarantineEntry[] => {
    const row = db.prepare('SELECT quarantine FROM plugin_settings WHERE singleton=1').get() as
      { quarantine?: string } | undefined;
    if (!row?.quarantine) return [];
    try {
      const parsed: unknown = JSON.parse(row.quarantine);
      return Array.isArray(parsed)
        ? parsed.filter(
            (entry): entry is QuarantineEntry =>
              typeof entry === 'object' &&
              entry !== null &&
              typeof (entry as QuarantineEntry).directory === 'string',
          )
        : [];
    } catch {
      return [];
    }
  };
  /** 只更新隔离区，绝不触碰 payload：解析失败的数据不能因为一次读取被覆盖。 */
  const writeQuarantine = (entries: QuarantineEntry[]): void => {
    db.prepare('UPDATE plugin_settings SET quarantine=? WHERE singleton=1').run(
      JSON.stringify(entries),
    );
  };
  const getPluginState = () => {
    const row = db.prepare('SELECT payload FROM plugin_settings WHERE singleton=1').get();
    if (!row) return structuredClone(DEFAULT_PLUGIN_STATE);
    let raw: unknown;
    try {
      raw = JSON.parse(String(row['payload']));
    } catch {
      fail('plugin-settings-corrupt', '插件配置已损坏，需要重置后重新安装插件');
    }
    const container = raw as { plugins?: unknown };
    if (!Array.isArray(container?.plugins)) return pluginStateSchema.parse(raw);
    const plugins: unknown[] = [];
    const quarantined: QuarantineEntry[] = [];
    for (const item of container.plugins) {
      const parsed = pluginRecordSchema.safeParse(item);
      if (parsed.success) {
        plugins.push(parsed.data);
        continue;
      }
      const directory =
        typeof (item as { directory?: unknown })?.directory === 'string'
          ? (item as { directory: string }).directory
          : '';
      // 记录级 schema 走联合类型，错误会被折叠；清单本身再按版本解析一次拿到字段路径。
      let manifestError: string | undefined;
      try {
        parsePluginManifest((item as { manifest?: unknown })?.manifest);
      } catch (error) {
        manifestError = error instanceof Error ? error.message : undefined;
      }
      const error = (
        manifestError ??
        parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'manifest'}: ${issue.message}`)
          .join('; ')
      ).slice(0, 600);
      quarantined.push({ directory, error, record: item });
    }
    const state = pluginStateSchema.parse({ ...(raw as object), plugins });
    // 每次读取都做一次对账：恢复正常的目录移出隔离区，新失败的写入并保留原始记录。
    const recovered = new Set(
      state.plugins
        .map((plugin) => plugin.directory)
        .filter((directory): directory is string => typeof directory === 'string'),
    );
    const previous = readQuarantine();
    const merged = [
      ...previous.filter(
        (entry) =>
          !recovered.has(entry.directory) &&
          !quarantined.some((next) => next.directory === entry.directory),
      ),
      ...quarantined,
    ];
    if (JSON.stringify(merged) !== JSON.stringify(previous))
      try {
        writeQuarantine(merged);
      } catch {
        // 隔离区维护失败不能影响读取：诊断数据下次再对账。
      }
    return state;
  };
  return {
    getPluginState,
    savePluginState(input) {
      const state = pluginStateSchema.parse(input.state);
      if (
        state.revision !== input.expectedRevision + 1 ||
        Buffer.byteLength(JSON.stringify(state)) > 1024 * 1024
      )
        fail('plugin-settings-invalid', '插件配置无效');
      db.exec('BEGIN IMMEDIATE');
      try {
        const previous = getPluginState();
        if (previous.revision !== input.expectedRevision)
          fail('plugin-settings-conflict', '插件配置已变化，请重新加载');
        // 只写合法记录；隔离区由读取维护，保存不动它，避免解析失败时丢数据。
        db.prepare(
          'INSERT INTO plugin_settings(singleton,payload) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
        ).run(JSON.stringify(state));
        const remainingPlugins = new Set(state.plugins.map(({ manifest }) => manifest.id));
        const removedPlugins = previous.plugins.filter(
          ({ manifest }) => !remainingPlugins.has(manifest.id),
        );
        if (removedPlugins.length) {
          const removeGrant = db.prepare('DELETE FROM plugin_team_direct_access WHERE plugin_id=?');
          for (const { manifest } of removedPlugins) removeGrant.run(manifest.id);
        }
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_group_plugin_grants'").get()) {
          for (const { pluginId } of groupConnectorTools) {
            const prev = previous.plugins.find((p) => p.manifest.id === pluginId);
            if (!prev?.installationId) continue;
            const next = state.plugins.find((p) => p.manifest.id === pluginId);
            if (
              !next?.enabled ||
              next.pendingUpdate ||
              next.installationId !== prev.installationId ||
              next.digest !== prev.digest
            ) {
              // Rolling back the installation must not restore the room's previous permission.
              db.prepare('DELETE FROM team_group_plugin_grants WHERE installation_id=?').run(
                prev.installationId,
              );
            }
          }
        }
        db.exec('COMMIT');
        return state;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },
    listPluginTeamDirectGrants() {
      return db
        .prepare(
          'SELECT plugin_id AS pluginId, installation_id AS installationId, digest, connection_id AS connectionId, generation, grant_version AS grantVersion FROM plugin_team_direct_access ORDER BY plugin_id',
        )
        .all()
        .map((row) => pluginTeamDirectGrantSchema.parse(row));
    },
    setPluginTeamDirectGrant(input) {
      const id = pluginIdSchema.parse(input.pluginId);
      if (input.grant === null) {
        db.prepare('DELETE FROM plugin_team_direct_access WHERE plugin_id=?').run(id);
        return;
      }
      const grant = pluginTeamDirectGrantSchema.parse({ ...input.grant, pluginId: id });
      db.prepare(
        'INSERT INTO plugin_team_direct_access(plugin_id, installation_id, digest, connection_id, generation, grant_version) VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(plugin_id) DO UPDATE SET installation_id=excluded.installation_id, digest=excluded.digest, connection_id=excluded.connection_id, generation=excluded.generation, grant_version=excluded.grant_version',
      ).run(
        id,
        grant.installationId,
        grant.digest,
        grant.connectionId,
        grant.generation,
        grant.grantVersion,
      );
    },
  };
}
