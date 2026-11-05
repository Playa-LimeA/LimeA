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
