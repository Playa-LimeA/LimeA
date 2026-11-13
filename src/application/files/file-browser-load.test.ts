import assert from 'node:assert/strict';
import { createFileBrowserSystem } from '../../infrastructure/filesystem/file-browser-system.ts';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFileBrowserService } from './file-browser-service.ts';
import type { OpenFileView, DirectorySnapshot, WatchStatus } from '../../shared/contracts/files.ts';
import type { FileEvent } from '../../shared/contracts/files.ts';

test(
  '20k 单目录完整快照和超限状态，立即确认后连续二十次退出回收',
  { timeout: 120_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-files-load-'));
    const service = createFileBrowserService({
      system: createFileBrowserSystem({
        highlightWorkerPath: resolve('out/main/highlight-worker.cjs'),
      }),
      epoch: 'load',
      resolveWorkspace: async () => ({ root }),
      emit: () => {},
    });
    try {
      for (let start = 0; start < 20_000; start += 64)
        await Promise.all(
          Array.from({ length: Math.min(64, 20_000 - start) }, (_, offset) =>
            writeFile(join(root, `file-${String(start + offset).padStart(5, '0')}.txt`), ''),
          ),
        );
      const started = performance.now();
      const opened = (await service.request(
        { type: 'openView', workspaceId: 'load', generation: 1, requestId: randomUUID() },
        'load',
      )) as OpenFileView;
      const elapsed = performance.now() - started;
      assert.equal(opened.rootSnapshot.kind, 'complete');
      assert.equal(opened.rootSnapshot.entries.length, 20_000);
      const context = { backendEpoch: 'load', viewId: opened.viewId, generation: 1 };
      await service.request(
        {
          ...context,
          type: 'ackSnapshot',
          initialSnapshotId: opened.initialSnapshotId,
          initialSequence: 0,
          requestId: randomUUID(),
        },
        'load',
      );
      await writeFile(join(root, 'overflow.txt'), '');
      const overflow = (await service.request(
        { ...context, type: 'listDirectory', relativePath: '.', requestId: randomUUID() },
        'load',
      )) as DirectorySnapshot;
      assert.equal(overflow.kind, 'too-large');
      assert.equal(overflow.entries.length, 0);
      await service.request({ ...context, type: 'disposeView', requestId: randomUUID() }, 'load');
      // 后续生命周期使用小目录，避免把重复扫描20k当作句柄泄漏测试。
      const small = join(root, 'small');
      await mkdir(small);
      const lifecycle = createFileBrowserService({
        system: createFileBrowserSystem({ highlightWorkerPath: '' }),
        epoch: 'cycles',
        resolveWorkspace: async () => ({ root: small }),
        emit: () => {},
      });
      try {
        for (let cycle = 0; cycle < 20; cycle++) {
          const view = (await lifecycle.request(
            { type: 'openView', workspaceId: 'load', generation: cycle, requestId: randomUUID() },
            'cycles',
          )) as OpenFileView;
          await lifecycle.request(
            {
              type: 'disposeView',
              backendEpoch: 'cycles',
              viewId: view.viewId,
              generation: cycle,
              requestId: randomUUID(),
            },
            'cycles',
          );
          const counters = lifecycle.diagnostics();
          assert.equal(counters.activeViews, 0);
          assert.equal(counters.physicalWatchers, 0);
          assert.equal(counters.pendingReady, 0);
          assert.equal(counters.pendingRequests, 0);
        }
      } finally {
        await lifecycle.dispose();
      }
      console.log(
        JSON.stringify({
          sample: '20k backend open',
          milliseconds: elapsed,
          note: 'single sample, not p95',
        }),
      );
    } finally {
      await service.dispose();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test('257 个期望目录明确降级，启动期间折叠和退出不留下迟到监听', { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-files-watch-limit-'));
  const directories = ['.', ...Array.from({ length: 256 }, (_, i) => `dir-${i}`)];
  await Promise.all(directories.slice(1).map((name) => mkdir(join(root, name))));
  const service = createFileBrowserService({
    system: createFileBrowserSystem({ highlightWorkerPath: '' }),
    epoch: 'limit',
    resolveWorkspace: async () => ({ root }),
    emit: () => {},
  });
  try {
    const opened = (await service.request(
      { type: 'openView', workspaceId: 'limit', generation: 1, requestId: randomUUID() },
      'limit',
    )) as OpenFileView;
    const context = { backendEpoch: 'limit', viewId: opened.viewId, generation: 1 };
    const call = (type: string, fields: Record<string, unknown> = {}) =>
      service.request({ ...context, type, requestId: randomUUID(), ...fields }, 'limit');
    await call('ackSnapshot', { initialSnapshotId: opened.initialSnapshotId, initialSequence: 0 });
    const result = (await call('syncSubscriptions', { subscriptionRevision: 1, directories })) as {
      watchStatuses: WatchStatus[];
    };
    assert.equal(result.watchStatuses.length, 257);
    assert.ok(
      result.watchStatuses.some(
        (status) => status.watchState === 'snapshot-only' && status.reason === 'limit',
      ),
    );
    await call('syncSubscriptions', { subscriptionRevision: 2, directories: ['.'] });
    await call('disposeView');
    await delay(100);
    assert.equal(service.diagnostics().physicalWatchers, 0);
    assert.equal(service.diagnostics().pendingReady, 0);
  } finally {
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test(
  '5000 个文件批量变更合并为有界目录失效，快照核对完整且退出无残留',
  // 验证失效事件与快照边界；文件创建和回收不作为固定机器性能门槛。
  { timeout: 120_000 },
  async (t) => {
    const started = performance.now();
    const root = await mkdtemp(join(tmpdir(), 'limea-files-batch-'));
    const events: FileEvent[] = [];
    const service = createFileBrowserService({
      system: createFileBrowserSystem({ highlightWorkerPath: '' }),
      epoch: 'batch',
      resolveWorkspace: async () => ({ root }),
      emit: (event) => events.push(event),
    });
    try {
      const opened = (await service.request(
        { type: 'openView', workspaceId: 'batch', generation: 1, requestId: randomUUID() },
        'batch',
      )) as OpenFileView;
      const context = { backendEpoch: 'batch', viewId: opened.viewId, generation: 1 };
      await service.request(
        {
          ...context,
          type: 'ackSnapshot',
          initialSnapshotId: opened.initialSnapshotId,
          initialSequence: 0,
          requestId: randomUUID(),
        },
        'batch',
      );
      for (let start = 0; start < 5000; start += 64) {
        t.signal.throwIfAborted();
        await Promise.all(
          Array.from({ length: Math.min(64, 5000 - start) }, (_, offset) =>
            writeFile(join(root, `batch-${start + offset}.txt`), ''),
          ),
        );
      }
      t.signal.throwIfAborted();
      await delay(300);
      assert.ok(
        events.some((event) =>
          event.changes.some((change) => change.type === 'directory-invalidated'),
        ),
      );
      assert.ok(events.length < 200, `event batches: ${events.length}`);
      assert.ok(
        events.every(
          (event) =>
            event.changes.length <= 256 && Buffer.byteLength(JSON.stringify(event)) <= 257 * 1024,
        ),
      );
      const snapshot = (await service.request(
        { ...context, type: 'listDirectory', relativePath: '.', requestId: randomUUID() },
        'batch',
      )) as DirectorySnapshot;
      assert.equal(snapshot.kind, 'complete');
      assert.equal(snapshot.entries.length, 5000);
      await service.request({ ...context, type: 'disposeView', requestId: randomUUID() }, 'batch');
      assert.equal(service.diagnostics().physicalWatchers, 0);
      assert.equal(service.diagnostics().pendingRequests, 0);
      console.log(
        JSON.stringify({
          sample: '5000 file mutations',
          milliseconds: performance.now() - started,
          eventBatches: events.length,
        }),
      );
    } finally {
      await service.dispose();
      await rm(root, { recursive: true, force: true });
    }
  },
);
