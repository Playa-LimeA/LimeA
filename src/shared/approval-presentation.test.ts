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
