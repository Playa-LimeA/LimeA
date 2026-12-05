import assert from 'node:assert/strict';
import test from 'node:test';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import {
  BAIDU_NETDISK_PLUGIN_ID,
  DIDA365_PLUGIN_ID,
  GITHUB_PLUGIN_ID,
  GMAIL_PLUGIN_ID,
  NOTION_PLUGIN_ID,
  TODOIST_PLUGIN_ID,
} from '../../../shared/contracts/connections.ts';
import { groupConnectorByPluginId, groupConnectorTools } from './group-connector-tools.ts';
import { groupGithubInstallationIds } from './group-github-tools.ts';

const get = (path: string) => ({ method: 'GET' as const, path });

test('常量表包含 PR2a 与 PR2b 的 6 个插件', () => {
  assert.deepEqual(
    groupConnectorTools.map((spec) => spec.pluginId),
    [
      GMAIL_PLUGIN_ID,
      GITHUB_PLUGIN_ID,
      TODOIST_PLUGIN_ID,
      DIDA365_PLUGIN_ID,
      BAIDU_NETDISK_PLUGIN_ID,
      NOTION_PLUGIN_ID,
    ],
  );
  assert.equal(groupConnectorByPluginId(NOTION_PLUGIN_ID)?.permissionSet, 'notion-read-write');
  assert.equal(groupConnectorByPluginId(NOTION_PLUGIN_ID)?.toolIds.length, 14);
});

test('Todoist 群读校验按插件请求精确放行并拒绝参数或路径越权', () => {
  const spec = groupConnectorByPluginId(TODOIST_PLUGIN_ID)!;
  const listTasks = pluginToolName(TODOIST_PLUGIN_ID, 'list_tasks');
  const getTask = pluginToolName(TODOIST_PLUGIN_ID, 'get_task');
  const listProjects = pluginToolName(TODOIST_PLUGIN_ID, 'list_projects');
  const listLabels = pluginToolName(TODOIST_PLUGIN_ID, 'list_labels');
  const listComments = pluginToolName(TODOIST_PLUGIN_ID, 'list_comments');

  assert.equal(spec.permitsRead(listTasks, {}, get('/api/v1/tasks?limit=20')), true);
  assert.equal(
    spec.permitsRead(
      listTasks,
      { project_id: 'p1', limit: 10, cursor: 'c1' },
      get('/api/v1/tasks?cursor=c1&project_id=p1&limit=10'),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      listTasks,
      { filter: ' today ', lang: 'zh', limit: 15 },
      get('/api/v1/tasks/filter?lang=zh&query=today&limit=15'),
    ),
    true,
  );
  assert.equal(spec.permitsRead(listTasks, {}, get('/api/v1/tasks?limit=20&extra=1')), false);
  assert.equal(spec.permitsRead(listTasks, {}, get('/api/v1/tasks')), false);
  assert.equal(spec.permitsRead(listTasks, { limit: 10 }, get('/api/v1/tasks?limit=20')), false);
  assert.equal(spec.permitsRead(listTasks, {}, get('/api/v1/projects?limit=20')), false);

  assert.equal(spec.permitsRead(getTask, { taskId: 't1' }, get('/api/v1/tasks/t1')), true);
  assert.equal(spec.permitsRead(getTask, { taskId: 't1' }, get('/api/v1/tasks/t2')), false);
  assert.equal(spec.permitsRead(getTask, { taskId: 't1' }, get('/api/v1/tasks/t1?x=1')), false);

  assert.equal(spec.permitsRead(listProjects, {}, get('/api/v1/projects?limit=30')), true);
  assert.equal(
    spec.permitsRead(listProjects, { projectId: 'p1' }, get('/api/v1/projects/p1')),
    true,
  );
  assert.equal(
    spec.permitsRead(
      listProjects,
      { projectId: 'p1', cursor: 'c2' },
      get('/api/v1/sections?cursor=c2&limit=50&project_id=p1'),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(listProjects, { projectId: 'p1' }, get('/api/v1/projects/p2')),
    false,
  );
  assert.equal(
    spec.permitsRead(
      listProjects,
      { projectId: 'p1' },
      get('/api/v1/sections?project_id=p2&limit=50'),
    ),
    false,
  );

  assert.equal(
    spec.permitsRead(
      listLabels,
      { limit: 25, cursor: 'c3' },
      get('/api/v1/labels?cursor=c3&limit=25'),
    ),
    true,
  );
  assert.equal(spec.permitsRead(listLabels, {}, get('/api/v1/labels?limit=10')), false);

  assert.equal(
    spec.permitsRead(listComments, { task_id: 't1' }, get('/api/v1/comments?task_id=t1&limit=20')),
    true,
  );
  assert.equal(
    spec.permitsRead(
      listComments,
      { task_id: 't1', project_id: 'p1' },
      get('/api/v1/comments?task_id=t1&limit=20'),
    ),
    false,
  );
  assert.equal(
    spec.permitsRead(
      pluginToolName(TODOIST_PLUGIN_ID, 'create_task'),
      {},
      get('/api/v1/tasks?limit=20'),
    ),
    false,
  );
});

test('滴答清单群读校验按插件请求精确放行并拒绝越权', () => {
  const spec = groupConnectorByPluginId(DIDA365_PLUGIN_ID)!;
  const listProjects = pluginToolName(DIDA365_PLUGIN_ID, 'list_projects');
  const getProjectTasks = pluginToolName(DIDA365_PLUGIN_ID, 'get_project_tasks');
  const getTask = pluginToolName(DIDA365_PLUGIN_ID, 'get_task');

  assert.equal(spec.permitsRead(listProjects, {}, get('/open/v1/project')), true);
  assert.equal(spec.permitsRead(listProjects, {}, get('/open/v1/project?x=1')), false);

  assert.equal(spec.permitsRead(getProjectTasks, {}, get('/open/v1/project/inbox/data')), true);
  assert.equal(
    spec.permitsRead(
      getProjectTasks,
      { projectId: 'proj-1', query: 'abc', priority: 5, offset: 10, limit: 5 },
      get('/open/v1/project/proj-1/data'),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(getProjectTasks, { projectId: 'proj-1' }, get('/open/v1/project/inbox/data')),
    false,
  );

  assert.equal(
    spec.permitsRead(
      getTask,
      { projectId: 'p1', taskId: 't1' },
      get('/open/v1/project/p1/task/t1'),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      getTask,
      { projectId: 'p1', taskId: 't1' },
      get('/open/v1/project/p1/task/t2'),
    ),
    false,
  );
});

test('百度网盘群读校验按逐字段规则放行缺省/true/false 并保持 fsids 字符串精度', () => {
  const spec = groupConnectorByPluginId(BAIDU_NETDISK_PLUGIN_ID)!;
  const getQuota = pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'get_quota');
  const listFiles = pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'list_files');
  const searchFiles = pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'search_files');
  const getFileMetas = pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'get_file_metas');

  assert.equal(spec.permitsRead(getQuota, {}, get('/api/quota?checkexpire=1&checkfree=1')), true);
  assert.equal(
    spec.permitsRead(
      getQuota,
      { checkfree: false, checkexpire: true },
      get('/api/quota?checkfree=0&checkexpire=1'),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(getQuota, { checkfree: false }, get('/api/quota?checkfree=1&checkexpire=1')),
    false,
  );

  assert.equal(
    spec.permitsRead(listFiles, {}, get('/rest/2.0/xpan/file?method=list&dir=%2F&limit=50')),
    true,
  );
  assert.equal(
    spec.permitsRead(
      listFiles,
      { dir: '/docs', order: 'name', desc: false, start: 10, limit: 20, folderOnly: true },
      get(
        '/rest/2.0/xpan/file?folder=1&limit=20&start=10&desc=0&order=name&dir=%2Fdocs&method=list',
      ),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      listFiles,
      { desc: true, folderOnly: false },
      get('/rest/2.0/xpan/file?method=list&dir=%2F&desc=1&limit=50'),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      listFiles,
      { folderOnly: false },
      get('/rest/2.0/xpan/file?method=list&dir=%2F&limit=50&folder=0'),
    ),
    false,
  );

  assert.equal(
    spec.permitsRead(
      searchFiles,
      { key: 'report' },
      get('/rest/2.0/xpan/file?method=search&key=report&page=1&num=50&recursion=1'),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      searchFiles,
      { key: 'report', recursion: false, dir: '/docs', page: 2, num: 10 },
      get('/rest/2.0/xpan/file?recursion=0&num=10&page=2&dir=%2Fdocs&key=report&method=search'),
    ),
    true,
  );

  const largeFsid = '9007199254740993123';
  assert.equal(
    spec.permitsRead(
      getFileMetas,
      { fsids: [largeFsid, 42], thumb: true, extra: false },
      get(
        `/rest/2.0/xpan/multimedia?method=filemetas&fsids=${encodeURIComponent(`[${largeFsid},42]`)}&thumb=1`,
      ),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      getFileMetas,
      { fsids: [largeFsid] },
      get(
        `/rest/2.0/xpan/multimedia?method=filemetas&fsids=${encodeURIComponent(`[${String(Number(largeFsid))}]`)}`,
      ),
    ),
    false,
  );
});

test('GitHub 群读校验支持 read 默认参数与 list_repositories 响应绑定', () => {
  const spec = groupConnectorByPluginId(GITHUB_PLUGIN_ID)!;
  const read = pluginToolName(GITHUB_PLUGIN_ID, 'read');
  const listRepos = pluginToolName(GITHUB_PLUGIN_ID, 'list_repositories');

  assert.equal(
    spec.permitsRead(read, { path: '/repos/octo/repo' }, get('/repos/octo/repo?per_page=10')),
    true,
  );
  assert.equal(
    spec.permitsRead(
      read,
      { path: '/repos/octo/repo/issues', query: { state: 'open', per_page: '5' } },
      get('/repos/octo/repo/issues?per_page=5&state=open'),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(read, { path: '/repos/octo/repo' }, get('/repos/octo/other?per_page=10')),
    false,
  );
  assert.equal(
    spec.permitsRead(read, { path: '/repos/octo/repo' }, get('/repos/octo/repo?per_page=20')),
    false,
  );
  const docPath = '/repos/octo/repo/contents/文档/read me.md';
  const sent = new URL(docPath + '?per_page=10', 'https://api.github.com');
  assert.equal(spec.permitsRead(read, { path: docPath }, get(sent.pathname + sent.search)), true);
  assert.equal(
    spec.permitsRead(
      read,
      { path: '/repos/octo/repo?per_page=10' },
      get('/repos/octo/repo?per_page=10&per_page=10'),
    ),
    false,
  );

  assert.equal(
    spec.permitsRead(listRepos, {}, get('/user/installations?per_page=10&page=1')),
    true,
  );
  assert.equal(
    spec.permitsRead(listRepos, { page: 2 }, get('/user/installations?page=2&per_page=10')),
    true,
  );
  assert.equal(
    spec.permitsRead(listRepos, {}, get('/user/installations/123/repositories?per_page=10')),
    false,
  );
  assert.equal(
    spec.permitsRead(
      listRepos,
      {},
      get('/user/installations/123/repositories?per_page=10'),
      new Set(['123']),
    ),
    true,
  );
  assert.equal(
    spec.permitsRead(
      listRepos,
      {},
      get('/user/installations/456/repositories?per_page=10'),
      new Set(['123']),
    ),
    false,
  );

  const ids = groupGithubInstallationIds({
    status: 200,
    headers: {},
    body: JSON.stringify({
      installations: Array.from({ length: 12 }, (_, i) => ({ id: i + 1 })),
    }),
  });
  assert.equal(ids.length, 10);
  assert.deepEqual(ids.slice(0, 3), ['1', '2', '3']);
});
