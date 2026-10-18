import type { DatabaseSync } from 'node:sqlite';
import { searchStateSchema, DEFAULT_SEARCH_STATE } from '../../shared/contracts/web-search.ts';
import type { SearchStore } from '../../application/ports/search-store.ts';
import { fail } from './errors.ts';
export function createSearchRepositories(db: DatabaseSync): {
  [K in keyof SearchStore]: (
    ...args: Parameters<SearchStore[K]>
  ) => Awaited<ReturnType<SearchStore[K]>>;
} {
  const getSearchState = () => {
    const row = db.prepare('SELECT payload FROM web_search_settings WHERE singleton=1').get();
    return row
      ? searchStateSchema.parse(JSON.parse(String(row['payload'])))
      : structuredClone(DEFAULT_SEARCH_STATE);
  };
  return {
    getSearchState,
    saveSearchState(input) {
      const state = searchStateSchema.parse(input.state);
      if (
        state.revision !== input.expectedRevision + 1 ||
        Buffer.byteLength(JSON.stringify(state)) > 1024 * 1024
      )
        fail('search-settings-invalid', '搜索配置无效');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (getSearchState().revision !== input.expectedRevision)
          fail('search-settings-conflict', '搜索配置已变化，请重新加载');
        db.prepare(
          'INSERT INTO web_search_settings(singleton,payload) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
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
