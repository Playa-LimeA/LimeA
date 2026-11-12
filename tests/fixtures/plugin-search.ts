import { createAbilityPluginHost } from '../../src/plugins/backend/plugin-host.ts';
import { createSearchService } from '../../src/application/search/search-service.ts';
import { createPluginService } from '../../src/application/plugins/plugin-service.ts';
import type { PluginStore } from '../../src/application/ports/plugin-store.ts';
import type { SearchHttpFactory } from '../../src/application/ports/search-http.ts';
import { createSearchHttp } from '../../src/infrastructure/web/search-http.ts';

/** 测试使用与后台相同的共享宿主、初始化和关闭顺序。 */
export function createPluginSearchFixture(
  options: Omit<Parameters<typeof createSearchService>[0], 'host' | 'http'> & {
    http?: SearchHttpFactory;
    store: PluginStore;
    dataDirectory: string;
    hostVersion?: string;
  },
) {
  const host = createAbilityPluginHost(options.hostVersion, undefined, {
    dataRoot: options.dataDirectory,
  });
  const search = createSearchService({ ...options, host, http: options.http ?? createSearchHttp });
  const plugins = createPluginService({ ...options, host });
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
