import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

/**
 * 渲染层桥接是 UI 唯一的 DesktopApi 实现，它按方法逐个转发到 window.limea。
 * 少传一个实参时 TypeScript 不报错（参数少的函数可赋给参数多的类型），
 * 会导致工作区接口丢失会话模式、回落到默认模式，因此这里按源码校验转发契约。
 * 不直接 import 该模块：tests/harness-electron.test.ts 声明了全局 Window.limea，
 * 同一编译单元里引入真实桥接会与那份窄类型冲突。
 */
test('渲染层桥接逐个透传工作区接口的会话模式参数', async () => {
  const source = await readFile(new URL('./desktop-client.ts', import.meta.url), 'utf8');
  const forwarding = [
    'chooseWorkspace: (draftId, mode) => bridge.chooseWorkspace(draftId, mode)',
    'getWorkspaces: (mode) => bridge.getWorkspaces(mode)',
    'selectWorkspace: (id, mode) => bridge.selectWorkspace(id, mode)',
    'removeWorkspace: (id, mode) => bridge.removeWorkspace(id, mode)',
    'setWorkspaceArchived: (input, mode) => bridge.setWorkspaceArchived(input, mode)',
    'setWorkspaceOrder: (ids, mode) => bridge.setWorkspaceOrder(ids, mode)',
  ];
  for (const line of forwarding) assert.ok(source.includes(line), `桥接转发缺少模式参数：${line}`);
});
