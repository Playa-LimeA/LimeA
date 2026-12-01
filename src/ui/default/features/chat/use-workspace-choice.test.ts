import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useWorkspaceChoice } from './use-workspace-choice.ts';
import type { DesktopApi } from '../../../../shared/contracts/app.ts';
import type { Workspace, WorkspaceSelection } from '../../../../shared/contracts/workspaces.ts';

function setupWorkspaceChoice(
  services: Partial<DesktopApi>,
  onRender?: (choice: ReturnType<typeof useWorkspaceChoice>) => void,
) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://limea.test' });
  const saved = new Map(
    ['window', 'document', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: dom.window.localStorage,
  });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    value: true,
  });
  let rendered!: ReturnType<typeof useWorkspaceChoice>;
  function Harness() {
    rendered = useWorkspaceChoice(services as DesktopApi);
    onRender?.(rendered);
    return null;
  }
  const root = createRoot(dom.window.document.getElementById('root')!);
  return {
    get choice() {
      return rendered;
    },
    mount: () => act(async () => root.render(createElement(Harness))),
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('command receipts clear only the submitted draft revision across edits, switches and eviction', async () => {
  let choice!: ReturnType<typeof useWorkspaceChoice>;
  const harness = setupWorkspaceChoice({}, (rendered) => (choice = rendered));
  try {
    await harness.mount();
    await act(async () => {
      choice.open('a');
      choice.setContent('submitted');
    });
    const submitted = choice.current.current;
    const reply = Promise.withResolvers<void>();
    const receipt = reply.promise.then(() => choice.clearSubmittedDraft(submitted));
    await act(async () => {
      choice.open('b');
      choice.setContent('unsent in b');
    });
    await act(async () => {
      reply.resolve();
      await receipt;
    });
    assert.equal(choice.draft.content, 'unsent in b');
    await act(async () => choice.open('a'));
    assert.equal(choice.draft.content, '');
    await act(async () => choice.setContent('original'));
    const old = choice.current.current;
    await act(async () => choice.setContent('new text'));
    await act(async () => choice.clearSubmittedDraft(old));
    assert.equal(choice.draft.content, 'new text');
    await act(async () => choice.setContent('original'));
    await act(async () => choice.clearSubmittedDraft(old));
    assert.equal(choice.draft.content, 'original', 'editing back must not revive an old receipt');
    const task = {
      type: 'knowledge',
      version: 1,
      action: 'ask',
      baseId: 'base-one',
      baseName: '同名知识库',
    } as const;
    await act(async () => choice.setInputContext(task));
    const withTask = choice.current.current;
    await act(async () => choice.setInputContext({ ...task, baseId: 'base-two' }));
    await act(async () => choice.clearSubmittedDraft(withTask));
    assert.equal(choice.draft.inputContext?.baseId, 'base-two', '迟到回执不能清除已更换的目标');
    await act(async () => choice.open('b'));
    assert.equal(choice.draft.inputContext, undefined, '任务上下文不能泄漏到其他会话');
    await act(async () => choice.open('a'));
    assert.equal(choice.draft.inputContext?.baseId, 'base-two');
    await act(async () => choice.setInputContext(undefined));
    assert.equal(choice.draft.content, 'original', '移除任务保留用户正文');
    await act(async () => choice.setInputContext(task));
    const accepted = choice.current.current;
    await act(async () => choice.clearSubmittedDraft(accepted));
    assert.equal(choice.draft.content, '');
    assert.equal(choice.draft.inputContext, undefined, '成功回执同时清除原任务上下文');
    const evicted = choice.current.current;
    await act(async () => {
      for (let i = 0; i < 40; i++) choice.open('other-' + i);
      choice.setContent('keep');
    });
    await act(async () => choice.clearSubmittedDraft(evicted));
    assert.equal(choice.draft.content, 'keep');
    await act(async () => choice.open('a'));
    assert.equal(choice.draft.content, '', 'evicted draft must not be re-created from stale data');
  } finally {
    await harness.close();
  }
});

test('late project selection and default replies preserve the current Work draft and preference', async () => {
  const project: Workspace = {
    workspaceId: 'project-a',
    root: '/first',
    kind: 'project',
    visible: true,
    available: true,
    lastSelectedAt: 1,
    revision: 0,
  };
  const other = { ...project, workspaceId: 'project-b', root: '/other' };
  const result: WorkspaceSelection = {
    defaultWorkspace: { ...project, workspaceId: 'ordinary', kind: 'conversation' },
    recent: [project, other],
    archived: [],
    defaultPermissionMode: 'request',
  };
  const delayed = Promise.withResolvers<Workspace>();
  const harness = setupWorkspaceChoice({
    getWorkspaces: async () => result,
    selectWorkspace: async (id) => (id === other.workspaceId ? delayed.promise : project),
  });
  try {
    await harness.mount();
    await act(async () => harness.choice.select(project.workspaceId));
    await act(async () => harness.choice.startNew());
    const firstDraftId = harness.choice.draft.id;
    let lateChoice!: Promise<void>;
    await act(async () => {
      lateChoice = harness.choice.select(other.workspaceId);
      harness.choice.applySelection(result, firstDraftId);
    });
    assert.equal(harness.choice.draft.workspace, null, '用户开始选项目后不再回填旧项目');
    assert.ok(harness.choice.draft.workspaceRequest, '确认目录期间禁止发送');

    await act(async () => {
      harness.choice.startNew();
      harness.choice.setContent('保留草稿文字');
      harness.choice.setMode('full');
      harness.choice.applySelection(result, firstDraftId);
    });
    assert.equal(harness.choice.draft.workspace, null, '旧草稿的回填不能命中新草稿');
    assert.equal(harness.choice.draft.workspaceRequest, undefined, '新草稿无需等旧草稿选择目录');
    await act(async () => {
      delayed.resolve(other);
      await lateChoice;
    });
    assert.equal(harness.choice.draft.workspace, null);

    const updated = { ...project, root: '/renamed', revision: 1 };
    await act(async () =>
      harness.choice.applySelection(
        { ...result, recent: [updated, other] },
        harness.choice.draft.id,
      ),
    );
    assert.equal(harness.choice.draft.workspace, updated);
    assert.equal(harness.choice.draft.content, '保留草稿文字');
    assert.equal(harness.choice.draft.mode, 'full');
    await act(async () => {
      harness.choice.startNew();
      harness.choice.applySelection(result, harness.choice.current.current.id);
    });
    assert.equal(harness.choice.draft.workspace, project, '迟到选择不能改掉下一次的默认项目');

    await act(async () => {
      harness.choice.rememberUsedProject(other.workspaceId);
      harness.choice.rememberUsedProject(result.defaultWorkspace.workspaceId);
      harness.choice.startNew();
      harness.choice.applySelection(result, harness.choice.current.current.id);
    });
    assert.equal(harness.choice.draft.workspace, other, '记住实际使用的项目，普通续聊不会清除');
  } finally {
    await harness.close();
  }
});
