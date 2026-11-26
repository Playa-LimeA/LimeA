import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolApproval } from './contracts/approvals.ts';
import { connectionApprovalPresentation } from './approval-presentation.ts';
test('申请卡使用保存的角色名与实际操作，正文只作为文本', () => {
  const record = {
    actorName: '西西',
    path: 'PATCH /v1/blocks/11111111-1111-4111-8111-111111111111/children',
    inputJson: JSON.stringify({
      blockId: '11111111-1111-4111-8111-111111111111',
      children: [
        { paragraph: { rich_text: [{ text: { content: '<script>not executable</script>' } }] } },
      ],
    }),
  } as ToolApproval;
  const view = connectionApprovalPresentation(record);
  assert.equal(view.title, '西西申请修改你的 Notion');
  assert.match(view.summary, /追加 1 个内容块/);
  assert.equal(view.content, '<script>not executable</script>');
  assert.equal(
    connectionApprovalPresentation({ ...record, path: 'plugin_example_write' }, false, 'Example')
      .title,
    '西西申请修改你的 Example',
  );
});

test('历史损坏或非对象输入仍可展示申请并查看原始内容', () => {
  for (const inputJson of [
    'null',
    '[]',
    'true',
    'invalid json',
    '{"body":null}',
    '{"body":"text"}',
  ]) {
    const record = { path: 'plugin_example_write', inputJson } as ToolApproval;
    assert.doesNotThrow(() => connectionApprovalPresentation(record));
  }
});

test('Gmail sends surface the approved recipient list, subject and full body in the host card', () => {
  const input = { to: ['a@example.org', 'b@example.org'], subject: '交付', text: '第一行\n第二行' };
  const card = connectionApprovalPresentation(
    {
      path: 'POST /gmail/v1/users/me/messages/send',
      inputJson: JSON.stringify(input),
      actorName: '西西',
    } as ToolApproval,
    false,
    'Gmail',
    '发送邮件',
  );
  assert.match(card.title, /西西.*Gmail.*发送邮件/);
  assert.match(card.summary, /a@example.org, b@example.org.*交付/);
  assert.equal(card.content, input.text);
});

test('Todoist writes surface task title, human priority and target id in the approval card', () => {
  const createCard = connectionApprovalPresentation(
    {
      path: 'POST /api/v1/tasks',
      inputJson: JSON.stringify({
        content: '发布 Todoist 插件',
        description: '核对回调地址与权限',
        priority: 4,
        due_string: '明天 18:00',
      }),
      actorName: '西西',
    } as ToolApproval,
    false,
    'Todoist',
    '创建任务',
  );
  assert.equal(createCard.title, '西西申请在 Todoist 创建任务');
  assert.match(createCard.summary, /发布 Todoist 插件 · P1 · 明天 18:00/);
  assert.match(createCard.content, /核对回调地址与权限/);

  const deleteCard = connectionApprovalPresentation(
    {
      path: 'DELETE /api/v1/tasks/task_42',
      inputJson: JSON.stringify({ taskId: 'task_42' }),
      actorName: 'Xixi',
    } as ToolApproval,
    true,
    'Todoist',
    'Delete task',
  );
  assert.equal(deleteCard.title, 'Xixi requests to delete a task in Todoist');
  assert.match(deleteCard.summary, /task_42/);
});

test('Dida365 writes surface task title, priority label and target id in the approval card', () => {
  const card = connectionApprovalPresentation(
    {
      path: 'POST /open/v1/task',
      inputJson: JSON.stringify({
        title: '提交报销单',
        content: '附上发票截图',
        priority: 5,
        dueDate: '2026-12-01T18:00:00+0800',
      }),
      actorName: '西西',
    } as ToolApproval,
    false,
    '滴答清单',
    '创建任务',
  );
  assert.equal(card.title, '西西申请在滴答清单创建任务');
  assert.match(card.summary, /提交报销单 · 高优先级 · 2026-12-01T18:00:00\+0800/);
  assert.match(card.content, /附上发票截图/);
});

test('Baidu Netdisk writes surface operation, target paths and conflict policy in the approval card', () => {
  const moveCard = connectionApprovalPresentation(
    {
      path: 'POST /rest/2.0/xpan/file/move',
      inputJson: JSON.stringify({
        items: [{ path: '/apps/LimeA/report.pdf', dest: '/apps/LimeA/2026', newname: 'Q4.pdf' }],
        ondup: 'newcopy',
      }),
      actorName: '西西',
    } as ToolApproval,
    false,
    '百度网盘',
    '移动文件',
  );
  assert.equal(moveCard.title, '西西申请在百度网盘移动文件');
  assert.match(moveCard.summary, /移动文件（1 项） · \/apps\/LimeA\/report\.pdf · ondup=newcopy/);
  assert.match(moveCard.content, /\/apps\/LimeA\/report\.pdf -> \/apps\/LimeA\/2026 \(Q4\.pdf\)/);

  const deleteCard = connectionApprovalPresentation(
    {
      path: 'POST /rest/2.0/xpan/file/delete',
      inputJson: JSON.stringify({ paths: ['/apps/LimeA/old.txt'] }),
      actorName: 'Xixi',
    } as ToolApproval,
    true,
    'Baidu Netdisk',
    'Delete files',
  );
  assert.equal(deleteCard.title, 'Xixi requests to delete files in Baidu Netdisk');
  assert.match(deleteCard.summary, /Delete 1 item\(s\) · \/apps\/LimeA\/old\.txt/);
});
