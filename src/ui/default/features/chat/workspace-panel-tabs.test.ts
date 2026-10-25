import assert from 'node:assert/strict';
import test from 'node:test';
import { filePanelTab, tabAfterClose, workspacePanelTabs } from './workspace-panel-tabs.ts';

test('统一标签区分文件路径与功能身份，同一入口和路径只出现一次', () => {
  const tabs = workspacePanelTabs(
    ['review', 'files', 'browser', 'review'],
    ['review', 'src/a.ts', 'review'],
  );
  assert.deepEqual(
    tabs.map((tab) => tab.id),
    ['review', filePanelTab('review').id, filePanelTab('src/a.ts').id, 'files', 'browser'],
  );
  assert.notEqual(filePanelTab('left/a.ts').id, filePanelTab('right/a.ts').id);
  assert.equal(workspacePanelTabs([], ['src/a.ts'])[0]?.id, filePanelTab('src/a.ts').id);
});

test('关闭标签保持后台选择，活动标签选择右邻或左邻，最后一个回到空状态', () => {
  const tabs = workspacePanelTabs(['review', 'files', 'browser'], ['a.ts']);
  assert.equal(tabAfterClose(tabs, 'browser', filePanelTab('a.ts').id)?.id, 'browser');
  assert.equal(tabAfterClose(tabs, filePanelTab('a.ts').id, filePanelTab('a.ts').id)?.id, 'files');
  assert.equal(tabAfterClose(tabs, 'browser', 'browser')?.id, 'files');
  assert.equal(tabAfterClose(workspacePanelTabs(['review'], []), 'review', 'review'), null);
});
