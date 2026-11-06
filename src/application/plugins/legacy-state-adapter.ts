import type { SearchStore } from '../ports/search-store.ts';
import type { PluginStore } from '../ports/plugin-store.ts';
import { searchError } from '../../infrastructure/web/search-http.ts';

/** 拆表前的唯一写入口：业务修订号独立，底层仍串行合并到同一旧快照。 */
export function createLegacyPluginSearchStores(store: SearchStore): {
  search: SearchStore;
  plugins: PluginStore;
} {
  const loaded = Promise.resolve()
    .then(() => store.getSearchState())
    .then((state) => ({
      state,
      searchRevision: state.revision,
      pluginRevision: state.revision,
    }));
  let mutations: Promise<unknown> = Promise.resolve();
  const mutate = <T>(action: () => Promise<T>): Promise<T> => {
    const task = mutations.then(action);
    mutations = task.catch(() => {});
    return task;
  };
  return {
    search: {
      async getSearchState() {
        await mutations;
        const current = await loaded;
        return structuredClone({ ...current.state, revision: current.searchRevision });
      },
      saveSearchState(input) {
        return mutate(async () => {
          const current = await loaded;
          if (
            input.expectedRevision !== current.searchRevision ||
            input.state.revision !== input.expectedRevision + 1
          )
            throw searchError('search-settings-conflict');
          const next = await store.saveSearchState({
            expectedRevision: current.state.revision,
            state: {
              ...input.state,
              plugins: current.state.plugins,
              revision: current.state.revision + 1,
            },
          });
          current.state = next;
          current.searchRevision = input.state.revision;
          return structuredClone({ ...next, revision: current.searchRevision });
        });
      },
    },
    plugins: {
      async getPluginState() {
        await mutations;
        const current = await loaded;
        return structuredClone({
          revision: current.pluginRevision,
          plugins: current.state.plugins,
        });
      },
      savePluginState(input) {
        return mutate(async () => {
          const current = await loaded;
          if (
            input.expectedRevision !== current.pluginRevision ||
            input.state.revision !== input.expectedRevision + 1
          )
            throw searchError('plugin-settings-conflict');
          const next = await store.saveSearchState({
            expectedRevision: current.state.revision,
            state: {
              ...current.state,
              plugins: input.state.plugins,
              revision: current.state.revision + 1,
            },
          });
          current.state = next;
          current.pluginRevision = input.state.revision;
          return structuredClone({ revision: current.pluginRevision, plugins: next.plugins });
        });
      },
    },
  };
}
