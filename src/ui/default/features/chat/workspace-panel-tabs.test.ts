import assert from 'node:assert/strict';
import test from 'node:test';
import { MODE_CONFIG } from '../../../../shared/conversation-modes.ts';
import {
  WORKSPACE_ENTRY_IDS,
  filePanelTab,
  pluginPanelTab,
  tabAfterClose,
  workspacePanelTabs,
} from './workspace-panel-tabs.ts';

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

test('模式开放的面板必须是可渲染入口，画布入口已移除', () => {
  const entries: readonly string[] = WORKSPACE_ENTRY_IDS;
  for (const mode of ['work', 'chat', 'learn'] as const) {
    for (const panel of MODE_CONFIG[mode].panels) {
      assert.ok(entries.includes(panel), `${mode} 开放的 ${panel} 没有对应的入口渲染`);
    }
  }
  // 画布曾是 Work 的占位入口，宿主不提供独立页面；插件画布能力与此无关。
  assert.equal(entries.includes('canvas'), false);
  assert.equal((MODE_CONFIG.work.panels as readonly string[]).includes('canvas'), false);
});

test('插件标签按面板去重，排在功能与文件标签之后，关闭时沿用相邻选择', () => {
  const notes = pluginPanelTab('example.tools.notes');
  const tabs = workspacePanelTabs(
    ['browser'],
    ['a.ts'],
    ['example.tools.notes', 'example.tools.board', 'example.tools.notes'],
  );
  assert.deepEqual(
    tabs.map((tab) => tab.id),
    ['browser', filePanelTab('a.ts').id, notes.id, pluginPanelTab('example.tools.board').id],
  );
  // 面板 ID 与内置入口或文件路径同名时身份仍不同。
  assert.notEqual(pluginPanelTab('browser').id, 'browser');
  assert.notEqual(pluginPanelTab('a.ts').id, filePanelTab('a.ts').id);
  assert.equal(
    tabAfterClose(tabs, notes.id, notes.id)?.id,
    pluginPanelTab('example.tools.board').id,
  );
});
