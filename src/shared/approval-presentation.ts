import { mcpSnapshotSchema } from './contracts/mcp.ts';
import type { ToolApproval } from './contracts/approvals.ts';

/** User-facing summary derived from the saved operation, never from plugin-rendered HTML. */
export function connectionApprovalPresentation(
  record: ToolApproval,
  english = false,
  app = 'Notion',
  toolTitle?: string,
) {
  if (record.kind === 'mcp-tool') {
    const snapshot = mcpSnapshotSchema.parse(JSON.parse(record.path));
    return {
      title:
        (english ? 'Allow remote tool: ' : '允许远程工具：') +
        snapshot.serverName +
        ' / ' +
        snapshot.toolName,
      summary:
        snapshot.url +
        '\n' +
        (english
          ? 'May change external data. This approval applies to this request only.'
          : '可能修改外部数据，仅批准本次请求。'),
      content: record.inputJson,
    };
  }
  let input: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(record.inputJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      input = parsed as Record<string, unknown>;
  } catch {
    /* historical record */
  }
  const candidate = input['body'];
  const body =
    candidate && typeof candidate === 'object' && !Array.isArray(candidate)
      ? (candidate as Record<string, unknown>)
      : input;
  const trashing = record.path.startsWith('DELETE /v1/blocks/') || body['in_trash'] === true;
  const deleting = !trashing && record.path.startsWith('DELETE ');
  const creating = record.path === 'POST /v1/pages';
  const commenting = record.path === 'POST /v1/comments';
  const actor = record.actorName || 'LimeA';
  if (record.path.startsWith('POST /gmail/v1/users/me/')) {
    const sending = record.path.endsWith('/messages/send'),
      draft = record.path.endsWith('/drafts');
    const action = sending
      ? english
        ? 'send an email'
        : '发送邮件'
      : draft
        ? english
          ? 'create a draft'
          : '创建邮件草稿'
        : (toolTitle ?? (english ? 'modify a message' : '修改邮件'));
    return {
      title: english ? `${actor} requests to ${action} in Gmail` : `${actor}申请在 Gmail ${action}`,
      summary: Array.isArray(input['to'])
        ? input['to'].join(', ') + ' · ' + String(input['subject'] ?? '')
        : [input['messageId'], input['change']].filter(Boolean).join(' · '),
      content: typeof input['text'] === 'string' ? input['text'] : '',
    };
  }
  if (/^(?:POST|DELETE) \/api\/v1\/(?:tasks|projects|comments)(?:\/|$)/.test(record.path)) {
    const closing = record.path.endsWith('/close');
    const reopening = record.path.endsWith('/reopen');
    const deletingTask = record.path.startsWith('DELETE /api/v1/tasks/');
    const creatingTask = record.path === 'POST /api/v1/tasks';
    const creatingProject = record.path === 'POST /api/v1/projects';
    const commentingTodoist = record.path === 'POST /api/v1/comments';
    const action = closing
      ? english
        ? 'complete a task'
        : '完成任务'
      : reopening
        ? english
          ? 'reopen a task'
          : '重新打开任务'
        : deletingTask
          ? english
            ? 'delete a task'
            : '删除任务'
          : creatingTask
            ? english
              ? 'create a task'
              : '创建任务'
            : creatingProject
              ? english
                ? 'create a project'
                : '创建项目'
              : commentingTodoist
                ? english
                  ? 'post a comment'
                  : '发表评论'
                : (toolTitle ?? (english ? 'update a task' : '修改任务'));
    const priorityNum = typeof input['priority'] === 'number' ? input['priority'] : undefined;
    const priorityTag =
      priorityNum && priorityNum >= 1 && priorityNum <= 4 ? `P${5 - priorityNum}` : undefined;
    const dueLabel =
      typeof input['due_string'] === 'string'
        ? input['due_string']
        : typeof input['due_datetime'] === 'string'
          ? input['due_datetime']
          : typeof input['due_date'] === 'string'
            ? input['due_date']
            : undefined;
    const targetId =
      typeof input['taskId'] === 'string'
        ? input['taskId']
        : typeof input['task_id'] === 'string'
          ? input['task_id']
          : typeof input['project_id'] === 'string'
            ? input['project_id']
            : record.path.split('/')[4];
    const headline =
      typeof input['content'] === 'string'
        ? input['content']
        : typeof input['name'] === 'string'
          ? input['name']
          : (toolTitle ?? action);
    const summaryParts = [headline, priorityTag, dueLabel, targetId].filter(Boolean);
    const detailLines = [
      typeof input['content'] === 'string' ? input['content'] : '',
      typeof input['name'] === 'string' ? input['name'] : '',
      typeof input['description'] === 'string' ? input['description'] : '',
    ].filter(Boolean);
    return {
      title: english
        ? `${actor} requests to ${action} in Todoist`
        : `${actor}申请在 Todoist ${action}`,
      summary: summaryParts.join(' · '),
      content: detailLines.join('\n').slice(0, 24000),
    };
  }
  if (/^(?:POST|DELETE) \/open\/v1\/(?:task|project)(?:\/|$)/.test(record.path)) {
    const completing = record.path.endsWith('/complete');
    const deletingTask = /^DELETE \/open\/v1\/project\/[^/]+\/task\//.test(record.path);
    const deletingProject = /^DELETE \/open\/v1\/project\/[^/]+$/.test(record.path);
    const creatingTask = record.path === 'POST /open/v1/task';
    const creatingProject = record.path === 'POST /open/v1/project';
    const updatingProject = /^POST \/open\/v1\/project\/[^/]+$/.test(record.path);
    const action = completing
      ? english
        ? 'complete a task'
        : '完成任务'
      : deletingTask
        ? english
          ? 'delete a task'
          : '删除任务'
        : deletingProject
          ? english
            ? 'delete a list'
            : '删除清单'
          : creatingTask
            ? english
              ? 'create a task'
              : '创建任务'
            : creatingProject
              ? english
                ? 'create a list'
                : '创建清单'
              : updatingProject
                ? english
                  ? 'update a list'
                  : '修改清单'
                : (toolTitle ?? (english ? 'update a task' : '修改任务'));
    const priorityMap: Record<number, string> = english
      ? { 5: 'High', 3: 'Medium', 1: 'Low' }
      : { 5: '高优先级', 3: '中优先级', 1: '低优先级' };
    const priorityTag =
      typeof input['priority'] === 'number' ? priorityMap[input['priority']] : undefined;
    const dueLabel = typeof input['dueDate'] === 'string' ? input['dueDate'] : undefined;
    const targetId =
      typeof input['taskId'] === 'string'
        ? input['taskId']
        : typeof input['projectId'] === 'string'
          ? input['projectId']
          : record.path.split('/').at(-1);
    const headline =
      typeof input['title'] === 'string'
        ? input['title']
        : typeof input['name'] === 'string'
          ? input['name']
          : (toolTitle ?? action);
    const summaryParts = [headline, priorityTag, dueLabel, targetId].filter(Boolean);
    const detailLines = [
      typeof input['title'] === 'string' ? input['title'] : '',
      typeof input['name'] === 'string' ? input['name'] : '',
      typeof input['content'] === 'string' ? input['content'] : '',
      typeof input['desc'] === 'string' ? input['desc'] : '',
    ].filter(Boolean);
    return {
      title: english
        ? `${actor} requests to ${action} in Dida365`
        : `${actor}申请在滴答清单${action}`,
      summary: summaryParts.join(' · '),
      content: detailLines.join('\n').slice(0, 24000),
    };
  }
  if (/^POST \/rest\/2\.0\/xpan\/file\/(create_dir|rename|move|copy|delete)$/.test(record.path)) {
    const op = record.path.split('/').at(-1);
    const action =
      op === 'create_dir'
        ? english
          ? 'create a folder'
          : '新建文件夹'
        : op === 'rename'
          ? english
            ? 'rename files'
            : '重命名文件'
          : op === 'move'
            ? english
              ? 'move files'
              : '移动文件'
            : op === 'copy'
              ? english
                ? 'copy files'
                : '复制文件'
              : english
                ? 'delete files'
                : '删除文件';
    const detailLines: string[] = [];
    let summary = action;
    if (op === 'create_dir' && typeof input['path'] === 'string') {
      summary = `${action} · ${input['path']}`;
      detailLines.push(input['path']);
    } else if (op === 'delete' && Array.isArray(input['paths'])) {
      const paths = (input['paths'] as unknown[]).filter(
        (item): item is string => typeof item === 'string',
      );
      summary = english
        ? `Delete ${paths.length} item(s)${paths[0] ? ` · ${paths[0]}` : ''}`
        : `删除 ${paths.length} 项${paths[0] ? ` · ${paths[0]}` : ''}`;
      detailLines.push(...paths);
    } else if (Array.isArray(input['items'])) {
      const items = (input['items'] as unknown[]).filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object' && !Array.isArray(item)),
      );
      const firstPath = typeof items[0]?.['path'] === 'string' ? items[0]['path'] : '';
      const ondup = typeof input['ondup'] === 'string' ? input['ondup'] : undefined;
      summary = [
        english ? `${action} (${items.length})` : `${action}（${items.length} 项）`,
        firstPath,
        ondup ? `ondup=${ondup}` : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
      for (const item of items) {
        const src = typeof item['path'] === 'string' ? item['path'] : '';
        const dest = typeof item['dest'] === 'string' ? item['dest'] : '';
        const newname = typeof item['newname'] === 'string' ? item['newname'] : '';
        if (op === 'rename') detailLines.push(`${src} -> ${newname}`);
        else detailLines.push(`${src} -> ${dest}${newname ? ` (${newname})` : ''}`);
      }
    }
    return {
      title: english
        ? `${actor} requests to ${action} in Baidu Netdisk`
        : `${actor}申请在百度网盘${action}`,
      summary,
      content: detailLines.join('\n').slice(0, 24000),
    };
  }
  const title = english
    ? `${actor} requests to ${trashing ? 'move content to trash in' : deleting ? 'remove content from' : creating ? 'create a page in' : commenting ? 'comment in' : 'modify'} your ${app}`
    : `${actor}申请${trashing ? `将你的 ${app} 内容移入回收站` : deleting ? `删除你的 ${app} 内容` : creating ? `在你的 ${app} 创建页面` : commenting ? `在你的 ${app} 发表评论` : `修改你的 ${app}`}`;
  const children = body['children'];
  const target = record.path.match(
    /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-f0-9]{32}/i,
  )?.[0];
  const suffix = target ? ` · ${target.slice(0, 8)}…` : '';
  const summary = Array.isArray(children)
    ? (english ? `Append ${children.length} content blocks` : `追加 ${children.length} 个内容块`) +
      suffix
    : (toolTitle ?? (english ? 'Requested changes' : '本次修改')) + suffix;
  const texts: string[] = [];
  function visit(value: unknown, depth: number) {
    if (depth > 20 || texts.length >= 100 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if ((key === 'content' || key === 'markdown') && typeof child === 'string') texts.push(child);
      else visit(child, depth + 1);
    }
  }
  visit(body, 0);
  return { title, summary, content: texts.join('\n').slice(0, 24000) };
}
