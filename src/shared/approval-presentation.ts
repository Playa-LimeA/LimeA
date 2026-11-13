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
