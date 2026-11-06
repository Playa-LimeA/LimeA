import { createAbilityPluginHost } from '../../src/plugins/backend/plugin-host.ts';
import { createSearchService } from '../../src/application/search/search-service.ts';
import { createPluginService } from '../../src/application/plugins/plugin-service.ts';
import { createLegacyPluginSearchStores } from '../../src/application/plugins/legacy-state-adapter.ts';

/** 测试使用与后台相同的共享宿主、初始化和关闭顺序。 */
export function createPluginSearchFixture(
  options: Omit<Parameters<typeof createSearchService>[0], 'host'> & {
    dataDirectory: string;
    hostVersion?: string;
  },
) {
  const host = createAbilityPluginHost(options.hostVersion, undefined, {
    dataRoot: options.dataDirectory,
  });
  const stores = createLegacyPluginSearchStores(options.store);
  const search = createSearchService({ ...options, store: stores.search, host });
  const plugins = createPluginService({ ...options, store: stores.plugins, host });
  return {
    search,
    plugins,
    host,
    async initialize() {
      await plugins.initialize();
      await search.initialize();
    },
    async dispose() {
      await search.dispose();
      await plugins.dispose();
    },
  };
}
