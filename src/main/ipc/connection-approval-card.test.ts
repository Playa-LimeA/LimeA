import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { assertSamePendingApproval } from './approval-confirmation.ts';
import { connectionApprovalPresentation } from '../../shared/approval-presentation.ts';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';

test('多张审批独立取消创建；隐藏自己和清空窗口取消尚未完成的挂载', async () => {
  // Run the production lifecycle with a view double: assertions cover its await boundaries.
  // Trusted clicks and actual native rendering are covered by connection-approval-electron.
  const compiled = ts.transpileModule(
    readFileSync(new URL('./connection-approval-card.ts', import.meta.url), 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    },
  ).outputText;
  let made = 0;
  let parentZoom = 1;
  const attached = new Set<unknown>();
  class View {
    zoom = 1;
    bounds: unknown;
    constructor() {
      made++;
    }
    webContents = {
      isDestroyed: () => false,
      close() {},
      setWindowOpenHandler() {},
      on() {},
      loadURL: async () => {},
      getZoomFactor: () => this.zoom,
      setZoomFactor: (value: number) => {
        this.zoom = value;
      },
    };
    setBackgroundColor() {}
    setBounds(value: unknown) {
      this.bounds = value;
    }
  }
  const exports: Record<string, unknown> = {};
  const dependencies: Record<string, unknown> = {
    electron: { WebContentsView: View },
    './approval-confirmation': { assertSamePendingApproval },
    '../../shared/approval-presentation': { connectionApprovalPresentation },
    'node:crypto': await import('node:crypto'),
  };
  new Function('require', 'exports', compiled)((name: string) => {
    if (!Object.hasOwn(dependencies, name)) throw new Error('Unexpected dependency ' + name);
    return dependencies[name];
  }, exports);
  const create = exports[
    'createConnectionApprovalCards'
  ] as typeof import('./connection-approval-card.ts').createConnectionApprovalCards;
  const parent = {
    isDestroyed: () => false,
    getContentSize: () => [1000, 1000],
    on() {},
    once() {},
    off() {},
    webContents: { getZoomFactor: () => parentZoom, on() {}, off() {} },
    contentView: {
      addChildView: (v: unknown) => attached.add(v),
      removeChildView: (v: unknown) => attached.delete(v),
    },
  };
  const visible = {
    approvalId: 'A',
    sessionId: 'session',
    visible: true,
    bounds: { x: 10, y: 10, width: 600, height: 146 },
    dark: true,
    accent: '#bd4562',
    language: 'zh-CN' as const,
  };
  for (const scenario of ['hide-other', 'hide-self', 'invalid-bounds', 'clear'] as const) {
    const lookup = Promise.withResolvers<ToolApproval>();
    const service = create({
      parent: () => parent as never,
      lookup: () => lookup.promise,
      icon: async () => undefined,
      decide: async () => {},
    });
    try {
      const before = made;
      const mounting = service.mount(visible);
      if (scenario === 'clear') service.clear();
      else
        await service.mount({
          ...visible,
          approvalId: scenario === 'hide-other' ? 'B' : 'A',
          ...(scenario === 'invalid-bounds'
            ? { bounds: { ...visible.bounds, x: 2000 } }
            : { visible: false }),
        });
      lookup.resolve({
        request: { approvalId: 'A' },
        sessionId: 'session',
        kind: 'connection-write',
        status: 'pending',
        path: 'POST /v1/pages',
        inputJson: '{}',
      } as ToolApproval);
      await mounting;
      assert.equal(made - before, scenario === 'hide-other' ? 1 : 0, scenario);
      assert.equal(attached.size, scenario === 'hide-other' ? 1 : 0, scenario);
      if (scenario === 'hide-other') {
        const view = [...attached][0] as View;
        parentZoom = 0.67;
        await service.mount(visible);
        assert.equal(view.zoom, parentZoom);
        assert.deepEqual(view.bounds, { x: 7, y: 7, width: 402, height: 98 });
      }
    } finally {
      service.dispose();
      parentZoom = 1;
    }
    assert.equal(attached.size, 0);
  }
});
