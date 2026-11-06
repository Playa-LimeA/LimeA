import type { DatabaseSync } from 'node:sqlite';
import {
  pluginStateSchema,
  DEFAULT_PLUGIN_STATE,
} from '../../shared/contracts/plugin-management.ts';
import type { PluginStore } from '../../application/ports/plugin-store.ts';
import { fail } from './errors.ts';

export function createPluginRepositories(db: DatabaseSync): {
  [K in keyof PluginStore]: (
    ...args: Parameters<PluginStore[K]>
  ) => Awaited<ReturnType<PluginStore[K]>>;
} {
  const getPluginState = () => {
    const row = db.prepare('SELECT payload FROM plugin_settings WHERE singleton=1').get();
    return row
      ? pluginStateSchema.parse(JSON.parse(String(row['payload'])))
      : structuredClone(DEFAULT_PLUGIN_STATE);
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
        if (getPluginState().revision !== input.expectedRevision)
          fail('plugin-settings-conflict', '插件配置已变化，请重新加载');
        db.prepare(
          'INSERT INTO plugin_settings(singleton,payload) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
        ).run(JSON.stringify(state));
        db.exec('COMMIT');
        return state;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
