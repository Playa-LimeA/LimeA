/** @param {import('../../packages/plugin-api/index.d.ts').SearchPluginContext} context */
export function apply(context) {
  context.webSearch.register({
    id: 'example.search',
    name: '自定义搜索',
    checkConfig(config) {
      return config.credentialConfigured
        ? { status: 'ready' }
        : { status: 'unconfigured', reason: 'search-key-required' };
    },
    async search(request, { http, credentials }) {
      const key = await credentials.getApiKey();
      if (!key) throw new Error('Search credential unavailable');
      // 此示例约定服务接收 { query, limit }，返回 { results: [{ title, url, snippet }] }。
      // 更换搜索服务时，只需调整此映射；不要自行发送网络请求或保存密钥。
      const response = await http.post(
        'search',
        { query: request.query, limit: request.maxResults },
        { Authorization: `Bearer ${key}` },
      );
      if (
        !response ||
        typeof response !== 'object' ||
        !('results' in response) ||
        !Array.isArray(response.results)
      )
        throw new Error('Invalid search response');
      return { sources: response.results };
    },
  });
}
