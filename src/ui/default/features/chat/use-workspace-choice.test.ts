import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useWorkspaceChoice } from './use-workspace-choice.ts';
import type { DesktopApi } from '../../../../shared/contracts/app.ts';

test('command receipts clear only the submitted draft revision across edits, switches and eviction', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const saved = new Map(
    ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    value: true,
  });
  let choice!: ReturnType<typeof useWorkspaceChoice>;
  function Harness() {
    choice = useWorkspaceChoice({} as DesktopApi);
    return null;
  }
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => root.render(createElement(Harness)));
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
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
