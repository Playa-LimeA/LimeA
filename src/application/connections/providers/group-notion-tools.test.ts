import assert from 'node:assert/strict';
import test from 'node:test';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import { NOTION_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { checkCredentialRequest } from '../credential-request.ts';
import { groupConnectorByPluginId } from './group-connector-tools.ts';

const spec = groupConnectorByPluginId(NOTION_PLUGIN_ID)!;
const id1 = '11111111-1111-4111-8111-111111111111';
const id2 = '22222222222242228222222222222222';
const upperId1 = id1.toUpperCase();

const get = (path: string) => ({ method: 'GET' as const, path });
const post = (path: string, body: unknown) => ({ method: 'POST' as const, path, body });

test('Notion 群读校验：GET 工具（page, children, database, source, comments）精确放行并拒绝越权', () => {
  const page = pluginToolName(NOTION_PLUGIN_ID, 'page');
  const children = pluginToolName(NOTION_PLUGIN_ID, 'children');
  const database = pluginToolName(NOTION_PLUGIN_ID, 'database');
  const source = pluginToolName(NOTION_PLUGIN_ID, 'source');
  const comments = pluginToolName(NOTION_PLUGIN_ID, 'comments');

  assert.equal(spec.permitsRead(page, { pageId: id1 }, get(`/v1/pages/${id1}`)), true);
  assert.equal(spec.permitsRead(page, { pageId: id1 }, get(`/v1/pages/${upperId1}`)), true);
  assert.equal(spec.permitsRead(page, { pageId: id1 }, get(`/v1/pages/${id2}`)), false);
  assert.equal(spec.permitsRead(page, { pageId: id1 }, get(`/v1/pages/${id1}?x=1`)), false);
  assert.equal(spec.permitsRead(page, { pageId: id1 }, post(`/v1/pages/${id1}`, {})), false);

  assert.equal(
    spec.permitsRead(children, { blockId: id1 }, get(`/v1/blocks/${id1}/children?page_size=50`)),
    true,
  );
  assert.equal(
    spec.permitsRead(
      children,
      { blockId: id1, cursor: 'c1', pageSize: 10 },
      get(`/v1/blocks/${id1}/children?start_cursor=c1&page_size=10`),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(children, { blockId: id1 }, get(`/v1/blocks/${id1}/children?page_size=20`)),
    false,
  );
  assert.equal(
    spec.permitsRead(children, { blockId: id1 }, get(`/v1/blocks/${id1}/children`)),
    false,
  );

  assert.equal(spec.permitsRead(database, { databaseId: id1 }, get(`/v1/databases/${id1}`)), true);
  assert.equal(spec.permitsRead(database, { databaseId: id1 }, get(`/v1/databases/${id2}`)), false);

  assert.equal(spec.permitsRead(source, { sourceId: id2 }, get(`/v1/data_sources/${id2}`)), true);
  assert.equal(spec.permitsRead(source, { sourceId: id2 }, get(`/v1/data_sources/${id1}`)), false);

  assert.equal(
    spec.permitsRead(comments, { blockId: id1 }, get(`/v1/comments?page_size=20&block_id=${id1}`)),
    true,
  );
  assert.equal(
    spec.permitsRead(
      comments,
      { blockId: id1, cursor: 'cur', pageSize: 5 },
      get(`/v1/comments?start_cursor=cur&block_id=${id1}&page_size=5`),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(comments, { blockId: id1 }, get(`/v1/comments?block_id=${id2}&page_size=20`)),
    false,
  );
});

test('Notion 群读校验：read_resource 全部 10 种 kind 与 page_property/templates 边界', () => {
  const readResource = pluginToolName(NOTION_PLUGIN_ID, 'read_resource');

  assert.equal(
    spec.permitsRead(readResource, { kind: 'block', id: id1 }, get(`/v1/blocks/${id1}`)),
    true,
  );
  assert.equal(
    spec.permitsRead(readResource, { kind: 'block', id: id1 }, get(`/v1/blocks/${id1}?x=1`)),
    false,
  );

  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'page_property', id: id1, propertyId: 'title' },
      get(`/v1/pages/${id1}/properties/title?page_size=20`),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'page_property', id: id1, propertyId: 'a b', cursor: 'c1', pageSize: 5 },
      get(`/v1/pages/${id1}/properties/a%20b?start_cursor=c1&page_size=5`),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'page_property', id: id1, propertyId: 'a..b' },
      get(`/v1/pages/${id1}/properties/a..b?page_size=20`),
    ),
    false,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'page_property', id: id1, propertyId: 'a%2Fb' },
      get(`/v1/pages/${id1}/properties/a%2Fb?page_size=20`),
    ),
    false,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'page_property', id: id1, propertyId: 'a%3Fb' },
      get(`/v1/pages/${id1}/properties/a%3Fb?page_size=20`),
    ),
    false,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'page_property', id: id1, propertyId: 'a'.repeat(65) },
      get(`/v1/pages/${id1}/properties/${'a'.repeat(65)}?page_size=20`),
    ),
    false,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'page_property', id: id1, propertyId: '%20'.repeat(43) },
      get(`/v1/pages/${id1}/properties/${'%20'.repeat(43)}?page_size=20`),
    ),
    false,
  );

  assert.equal(
    spec.permitsRead(readResource, { kind: 'user', id: id1 }, get(`/v1/users/${id1}`)),
    true,
  );
  assert.equal(spec.permitsRead(readResource, { kind: 'current_user' }, get('/v1/users/me')), true);
  assert.equal(
    spec.permitsRead(readResource, { kind: 'users', pageSize: 10 }, get('/v1/users?page_size=10')),
    true,
  );
  assert.equal(
    spec.permitsRead(readResource, { kind: 'comment', id: id1 }, get(`/v1/comments/${id1}`)),
    true,
  );
  assert.equal(
    spec.permitsRead(readResource, { kind: 'view', id: id1 }, get(`/v1/views/${id1}`)),
    true,
  );

  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'views', databaseId: id1 },
      get(`/v1/views?page_size=20&database_id=${id1}`),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'views', sourceId: id2, cursor: 'c', pageSize: 5 },
      get(`/v1/views?start_cursor=c&data_source_id=${id2}&page_size=5`),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'views', databaseId: id1, sourceId: id2 },
      get(`/v1/views?database_id=${id1}&page_size=20`),
    ),
    false,
  );

  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'templates', id: id2, name: '' },
      get(`/v1/data_sources/${id2}/templates?page_size=20`),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      readResource,
      { kind: 'templates', id: id2, name: 'Meeting' },
      get(`/v1/data_sources/${id2}/templates?page_size=20&name=Meeting`),
    ),
    true,
  );
  assert.throws(() =>
    checkCredentialRequest({
      provider: 'notion',
      method: 'GET',
      url: `https://api.notion.com/v1/data_sources/${id2}/templates?page_size=20&name=${'x'.repeat(4096)}`,
    }),
  );

  assert.equal(
    spec.permitsRead(readResource, { kind: 'markdown', id: id1 }, get(`/v1/pages/${id1}/markdown`)),
    true,
  );
  assert.equal(
    spec.permitsRead(readResource, { kind: 'unknown', id: id1 }, get(`/v1/pages/${id1}`)),
    false,
  );
});

test('Notion 群读校验：POST 工具（search, search_sources, query_source）语义校验与写工具拒绝', () => {
  const search = pluginToolName(NOTION_PLUGIN_ID, 'search');
  const searchSources = pluginToolName(NOTION_PLUGIN_ID, 'search_sources');
  const querySource = pluginToolName(NOTION_PLUGIN_ID, 'query_source');
  const createPage = pluginToolName(NOTION_PLUGIN_ID, 'create_page');

  // search: 无 query 时不含 query 与 sort
  assert.equal(
    spec.permitsRead(
      search,
      {},
      post('/v1/search', {
        page_size: 20,
        filter: { value: 'page', property: 'object' },
      }),
    ),
    true,
  );
  // search: 传 query 空串时，'query' in input 为 true，必须含 query 和 sort
  assert.equal(
    spec.permitsRead(
      search,
      { query: '', cursor: 'c1', pageSize: 5 },
      post('/v1/search', {
        query: '',
        start_cursor: 'c1',
        page_size: 5,
        filter: { property: 'object', value: 'page' },
        sort: { timestamp: 'last_edited_time', direction: 'descending' },
      }),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      search,
      { query: '' },
      post('/v1/search', {
        filter: { property: 'object', value: 'page' },
        page_size: 20,
      }),
    ),
    false,
  );
  assert.equal(
    spec.permitsRead(
      search,
      { query: 'a' },
      post('/v1/search', {
        filter: { property: 'object', value: 'data_source' },
        page_size: 20,
        query: 'a',
        sort: { direction: 'descending', timestamp: 'last_edited_time' },
      }),
    ),
    false,
  );

  // search_sources: query 为空串时省略 query，且不含 sort
  assert.equal(
    spec.permitsRead(
      searchSources,
      { query: '' },
      post('/v1/search', {
        filter: { property: 'object', value: 'data_source' },
        page_size: 20,
      }),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      searchSources,
      { query: 'tasks', cursor: 'c2', pageSize: 10 },
      post('/v1/search', {
        page_size: 10,
        start_cursor: 'c2',
        query: 'tasks',
        filter: { value: 'data_source', property: 'object' },
      }),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      searchSources,
      { query: 'tasks' },
      post('/v1/search', {
        filter: { property: 'object', value: 'data_source' },
        page_size: 20,
        query: 'tasks',
        sort: { direction: 'descending', timestamp: 'last_edited_time' },
      }),
    ),
    false,
  );

  // query_source: filter / sorts / cursor / 拒绝 result_type 与跨 sourceId
  assert.equal(
    spec.permitsRead(
      querySource,
      {
        sourceId: id1,
        filter: { property: 'Status', select: { equals: 'Done' } },
        sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
        cursor: 'c3',
        pageSize: 15,
      },
      post(`/v1/data_sources/${id1}/query`, {
        page_size: 15,
        start_cursor: 'c3',
        sorts: [{ direction: 'ascending', timestamp: 'created_time' }],
        filter: { select: { equals: 'Done' }, property: 'Status' },
      }),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      querySource,
      { sourceId: id1 },
      post(`/v1/data_sources/${id1}/query`, { page_size: 20, result_type: 'page' }),
    ),
    false,
  );
  assert.equal(
    spec.permitsRead(
      querySource,
      { sourceId: id1 },
      post(`/v1/data_sources/${id2}/query`, { page_size: 20 }),
    ),
    false,
  );
  assert.equal(
    spec.permitsRead(
      querySource,
      { sourceId: id1, filter: { property: 'Status', select: { equals: 'Done' } } },
      post(`/v1/data_sources/${id1}/query`, {
        page_size: 20,
        filter: { property: 'Status', select: { equals: 'Todo' } },
      }),
    ),
    false,
  );

  // 写工具不允许走读通道
  assert.equal(spec.permitsRead(createPage, {}, post('/v1/search', { page_size: 20 })), false);
});
