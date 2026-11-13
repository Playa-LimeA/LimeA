import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createFileMutationStore } from '../../infrastructure/filesystem/file-mutation-store.ts';
import type {
  FileChangeRecord,
  FileChangeRewindContext,
  FileChangeRewindPlanItem,
  FileChangeRewindRecord,
  FileChangeStore,
} from '../ports/file-change-store.ts';
import type {
  FileChangeRewindItemResult,
  FileChangeRewindStatus,
} from '../../shared/contracts/file-changes.ts';
import { createFileChangeRewindService } from './file-change-rewind.ts';

function sha(value: string): string {
  return createHash('sha256').update(Buffer.from(value, 'utf8')).digest('hex');
}

interface FakeRewind {
  rewindId: string;
  sessionId: string;
  runId: string;
  status: FileChangeRewindStatus;
  reason: string | null;
  createdAt: number;
  finishedAt: number | null;
  items: Map<
    string,
    {
      action: 'restore' | 'delete';
      expectedSha: string | null;
      journal: string | null;
      result: FileChangeRewindItemResult;
    }
  >;
}

interface FakeState {
  runStatus: FileChangeRewindContext['runStatus'];
  hasRunningRun?: boolean;
  latestRunId: string | null;
  hasPendingRewind?: boolean;
  changes: FileChangeRecord[];
  blobs?: Map<string, string>;
}

function fakeStore(state: FakeState): {
  store: FileChangeStore;
  rewinds: Map<string, FakeRewind>;
  changes: FileChangeRecord[];
} {
  const rewinds = new Map<string, FakeRewind>();
  const changes = state.changes;
  const store: FileChangeStore = {
    async beginFileChange() {
      return { changeId: 'noop', recordable: true };
    },
    async abandonFileChange() {},
    async settleFileChange() {},
    async getFileChange() {
      return null;
    },
    async listFileChangeIntents() {
      return [];
    },
    async listFileChangeRunIntents() {
      return [];
    },
    async queryFileChangeCard() {
      throw new Error('unused');
    },
    async queryLatestFileChangeCard() {
      throw new Error('unused');
    },
    async queryFileChangeDiff() {
      throw new Error('unused');
    },
    async loadFileChangeRewindContext() {
      const active = [...rewinds.values()].find(
        (rewind) => rewind.runId === 'run-1' && rewind.status !== 'failed',
      );
      return {
        runStatus: state.runStatus,
        hasRunningRun: state.hasRunningRun ?? false,
        latestRunId: state.latestRunId,
        activeRewind: active
          ? {
              rewindId: active.rewindId,
              status: active.status as 'pending' | 'applied' | 'unknown',
            }
          : null,
        hasPendingRewind: state.hasPendingRewind ?? false,
        changes,
      };
    },
    async beginFileChangeRewind(input: {
      rewindId: string;
      sessionId: string;
      runId: string;
      plan: FileChangeRewindPlanItem[];
    }) {
      if (rewinds.has(input.rewindId)) return false;
      rewinds.set(input.rewindId, {
        rewindId: input.rewindId,
        sessionId: input.sessionId,
        runId: input.runId,
        status: 'pending',
        reason: null,
        createdAt: Date.now(),
        finishedAt: null,
        items: new Map(
          input.plan.map((item) => [
            item.changeId,
            {
              action: item.action,
              expectedSha: item.expectedSha,
              journal: null,
              result: 'pending' as const,
            },
          ]),
        ),
      });
      return true;
    },
    async recordFileChangeRewindJournal(input) {
      const item = rewinds.get(input.rewindId)?.items.get(input.changeId);
      if (!item) throw new Error('item missing');
      item.journal = input.content;
    },
    async settleFileChangeRewindItem(input) {
      const item = rewinds.get(input.rewindId)?.items.get(input.changeId);
      if (!item) throw new Error('item missing');
      // 与真实仓储一致：非法迁移不抛错，而是返回 false（UPDATE 命中 0 行）。
      if (
        item.result !== 'pending' &&
        !(
          (input.result === 'skipped' || input.result === 'unknown') &&
          (item.result === 'restored' || item.result === 'deleted')
        )
      )
        return false;
      item.result = input.result;
      return true;
    },
    async settleFileChangeRewind(input) {
      const rewind = rewinds.get(input.rewindId);
      if (!rewind || rewind.status !== 'pending') return;
      rewind.status = input.status;
      rewind.reason = input.reason;
      rewind.finishedAt = Date.now();
    },
    async getFileChangeRewind(input): Promise<FileChangeRewindRecord | null> {
      const rewind = rewinds.get(input.rewindId);
      if (!rewind) return null;
      return {
        rewindId: rewind.rewindId,
        sessionId: rewind.sessionId,
        runId: rewind.runId,
        status: rewind.status,
        reason: rewind.reason,
        createdAt: rewind.createdAt,
        finishedAt: rewind.finishedAt,
        items: [...rewind.items.entries()].map(([changeId, item]) => {
          const change = changes.find((row) => row.changeId === changeId)!;
          return {
            changeId,
            path: change.path,
            absolutePath: change.absolutePath,
            action: item.action,
            expectedSha: item.expectedSha,
            beforeSha: change.beforeSha,
            afterSha: change.afterSha,
            journalSha: item.journal === null ? null : sha(item.journal),
            journalBlob: item.journal === null ? null : sha(item.journal),
            result: item.result,
          };
        }),
      };
    },
    async readFileChangeBlob(input) {
      return state.blobs?.get(input.sha) ?? null;
    },
    async maintainFileChanges() {
      return { prunedSnapshots: 0, removedBlobs: 0 };
    },
  };
  return { store, rewinds, changes };
}

const recorder = {
  async reconcileRun() {
    return { settled: 0 };
  },
  isReconciled: () => true,
};

function record(input: {
  changeId: string;
  root: string;
  path: string;
  existedBefore: boolean;
  before?: string;
  after: string;
  createdAt: number;
  state?: FileChangeRecord['state'];
}): FileChangeRecord {
  return {
    changeId: input.changeId,
    sessionId: 'session-1',
    runId: 'run-1',
    messageId: 'message-1',
    workspaceRoot: input.root,
    path: input.path,
    absolutePath: join(input.root, input.path),
    existedBefore: input.existedBefore,
    beforeSha: input.before === undefined ? null : sha(input.before),
    afterSha: sha(input.after),
    beforeBlob: input.before === undefined ? null : sha(input.before),
    afterBlob: sha(input.after),
    writeAdded: 1,
    writeDeleted: 0,
    state: input.state ?? 'committed',
    createdAt: input.createdAt,
    committedAt: input.createdAt,
  };
}

async function workspace(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), 'limea-file-rewind-'));
  return realpath(created);
}

test('文件撤销：恢复与删除、幂等重试、外部修改阻断与各类拒绝原因', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/a.txt'), 'one\ntwo\n');
    await writeFile(join(root, 'src/new.txt'), 'brand new\n');

    const first = record({
      changeId: 'change-1',
      root,
      path: 'src/a.txt',
      existedBefore: true,
      before: 'one\n',
      after: 'one\ntwo\n',
      createdAt: 100,
    });
    const second = record({
      changeId: 'change-2',
      root,
      path: 'src/new.txt',
      existedBefore: false,
      after: 'brand new\n',
      createdAt: 200,
    });
    const blobs = new Map([[sha('one\n'), 'one\n']]);
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [first, second],
      blobs,
    });
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store,
      files: createFileMutationStore(),
      recorder,
    });

    const preview = await service.preview({ sessionId: 'session-1', runId: 'run-1' });
    assert.equal(preview.canApply, true);
    assert.equal(preview.status, 'available');
    assert.deepEqual(
      preview.files.map((file) => [file.path, file.action, file.safe]),
      [
        ['src/a.txt', 'restore', true],
        ['src/new.txt', 'delete', true],
      ],
    );

    const applied = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-1',
    });
    assert.equal(applied.status, 'applied');
    assert.deepEqual(
      applied.files.map((file) => [file.path, file.result]),
      [
        ['src/new.txt', 'deleted'],
        ['src/a.txt', 'restored'],
      ],
    );
    assert.equal(await readFile(join(root, 'src/a.txt'), 'utf8'), 'one\n');
    await assert.rejects(readFile(join(root, 'src/new.txt'), 'utf8'), /ENOENT/);
    const completed = rewinds.get('rewind-1')!;
    assert.equal(completed.items.get('change-1')!.journal, 'one\ntwo\n');

    // 同 rewindId 再调一次：返回既有结果，磁盘不再变动。
    const retried = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-1',
    });
    assert.equal(retried.status, 'applied');
    assert.equal(retried.files.length, 2);

    // 换一个新 rewindId 再撤同一轮：命中已应用的撤销，返回既有状态。
    const again = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-other',
    });
    assert.equal(again.status, 'applied');
    assert.equal(again.rewindId, 'rewind-1');
    assert.equal(await readFile(join(root, 'src/a.txt'), 'utf8'), 'one\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  // 外部修改：磁盘内容与快照不一致时预览拒绝，执行也拒绝。
  const changedRoot = await workspace();
  try {
    await mkdir(join(changedRoot, 'src'), { recursive: true });
    await writeFile(join(changedRoot, 'src/a.txt'), 'changed by user\n');
    const change = record({
      changeId: 'change-1',
      root: changedRoot,
      path: 'src/a.txt',
      existedBefore: true,
      before: 'one\n',
      after: 'one\ntwo\n',
      createdAt: 100,
    });
    const { store } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [change],
      blobs: new Map([[sha('one\n'), 'one\n']]),
    });
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store,
      files: createFileMutationStore(),
      recorder,
    });
    const preview = await service.preview({ sessionId: 'session-1', runId: 'run-1' });
    assert.equal(preview.canApply, false);
    assert.deepEqual(
      preview.files.map((file) => [file.safe, file.reason]),
      [[false, 'external_modified']],
    );
    await assert.rejects(
      service.apply({ sessionId: 'session-1', runId: 'run-1', rewindId: 'rewind-2' }),
      (error: unknown) =>
        typeof error === 'object' && error !== null && 'code' in error
          ? error.code === 'external_modified'
          : false,
    );
  } finally {
    await rm(changedRoot, { recursive: true, force: true });
  }
});

test('文件撤销：非最后轮次、状态未知、链断裂与启动未完成都拒绝', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/a.txt'), 'one\ntwo\n');
    const first = record({
      changeId: 'change-1',
      root,
      path: 'src/a.txt',
      existedBefore: true,
      before: 'one\n',
      after: 'one\ntwo\n',
      createdAt: 100,
    });
    const cases: { name: string; state: FakeState; reason: string }[] = [
      {
        name: '不是最后一轮',
        state: { runStatus: 'completed', latestRunId: 'run-2', changes: [first] },
        reason: 'run_not_latest',
      },
      {
        name: '同会话还有运行中的轮次',
        state: {
          runStatus: 'completed',
          latestRunId: 'run-1',
          hasRunningRun: true,
          changes: [first],
        },
        reason: 'run_in_progress',
      },
      {
        name: '写入状态未知',
        state: {
          runStatus: 'completed',
          latestRunId: 'run-1',
          changes: [{ ...first, state: 'unknown' }],
        },
        reason: null,
      },
    ];
    for (const item of cases) {
      const { store } = fakeStore({ ...item.state, blobs: new Map([[sha('one\n'), 'one\n']]) });
      const service = createFileChangeRewindService({
        paths: createWorkspacePaths(),
        store,
        files: createFileMutationStore(),
        recorder,
      });
      const preview = await service.preview({ sessionId: 'session-1', runId: 'run-1' });
      assert.equal(preview.canApply, false, item.name);
      if (item.reason) assert.equal(preview.reason, item.reason, item.name);
      else {
        assert.equal(preview.status, 'unknown', item.name);
        assert.deepEqual(
          preview.files.map((file) => file.reason),
          ['state_unknown'],
          item.name,
        );
      }
    }

    // 同路径连续写入但链条对不上：不允许按最早快照盲目恢复。
    const broken = [
      record({
        changeId: 'change-a',
        root,
        path: 'src/a.txt',
        existedBefore: true,
        before: 'one\n',
        after: 'one\ntwo\n',
        createdAt: 100,
      }),
      record({
        changeId: 'change-b',
        root,
        path: 'src/a.txt',
        existedBefore: true,
        before: 'other\n',
        after: 'one\ntwo\nthree\n',
        createdAt: 200,
      }),
    ];
    await writeFile(join(root, 'src/a.txt'), 'one\ntwo\nthree\n');
    const brokenStore = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: broken,
      blobs: new Map([[sha('one\n'), 'one\n']]),
    });
    const brokenService = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store: brokenStore.store,
      files: createFileMutationStore(),
      recorder,
    });
    const brokenPreview = await brokenService.preview({
      sessionId: 'session-1',
      runId: 'run-1',
    });
    assert.equal(brokenPreview.canApply, false);
    assert.equal(brokenPreview.files[0]?.reason, 'chain_broken');

    // 启动核对没跑完之前，一律不给撤。
    const pendingService = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store: fakeStore({
        runStatus: 'completed',
        latestRunId: 'run-1',
        changes: [first],
        blobs: new Map([[sha('one\n'), 'one\n']]),
      }).store,
      files: createFileMutationStore(),
      recorder: { ...recorder, isReconciled: () => false },
    });
    const pending = await pendingService.preview({ sessionId: 'session-1', runId: 'run-1' });
    assert.equal(pending.canApply, false);
    assert.equal(pending.reason, 'startup_pending');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：中途失败按 journal 逆序补偿，已恢复的文件回到原状', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/a.txt'), 'a-after\n');
    await writeFile(join(root, 'src/b.txt'), 'b-after\n');
    const first = record({
      changeId: 'change-a',
      root,
      path: 'src/a.txt',
      existedBefore: true,
      before: 'a-before\n',
      after: 'a-after\n',
      createdAt: 100,
    });
    const second = record({
      changeId: 'change-b',
      root,
      path: 'src/b.txt',
      existedBefore: true,
      before: 'b-before\n',
      after: 'b-after\n',
      createdAt: 200,
    });
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [first, second],
      blobs: new Map([
        [sha('a-before\n'), 'a-before\n'],
        [sha('b-before\n'), 'b-before\n'],
      ]),
    });
    const real = createFileMutationStore();
    const patched: typeof real = {
      ...real,
      async write(input, scope) {
        // 第二个执行的文件（a.txt）写入失败，触发对 b.txt 的补偿。
        if (input.path.endsWith('a.txt')) {
          throw Object.assign(new Error('file-write-io-failed'), {
            code: 'file-write-io-failed',
          });
        }
        return real.write(input, scope);
      },
    };
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store,
      files: patched,
      recorder,
    });
    const result = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-3',
    });
    assert.equal(result.status, 'failed');
    assert.deepEqual(
      result.files.map((file) => [file.path, file.result]),
      [
        // 补偿已把 b.txt 写回撤销前，不再显示为已恢复。
        ['src/b.txt', 'skipped'],
        ['src/a.txt', 'failed'],
      ],
    );
    // b.txt 已被补偿回撤销前的内容，a.txt 从未改动。
    assert.equal(await readFile(join(root, 'src/b.txt'), 'utf8'), 'b-after\n');
    assert.equal(await readFile(join(root, 'src/a.txt'), 'utf8'), 'a-after\n');
    assert.equal(rewinds.get('rewind-3')!.status, 'failed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：同一文件多轮写入只撤一次，回到本轮开始前的内容', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/a.txt'), 'one\ntwo\nthree\n');
    const first = record({
      changeId: 'change-1',
      root,
      path: 'src/a.txt',
      existedBefore: true,
      before: 'one\n',
      after: 'one\ntwo\n',
      createdAt: 100,
    });
    const second = record({
      changeId: 'change-2',
      root,
      path: 'src/a.txt',
      existedBefore: true,
      before: 'one\ntwo\n',
      after: 'one\ntwo\nthree\n',
      createdAt: 200,
    });
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [first, second],
      blobs: new Map([[sha('one\n'), 'one\n']]),
    });
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store,
      files: createFileMutationStore(),
      recorder,
    });
    const preview = await service.preview({ sessionId: 'session-1', runId: 'run-1' });
    assert.deepEqual(
      preview.files.map((file) => [file.path, file.action]),
      [['src/a.txt', 'restore']],
    );
    const result = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-4',
    });
    assert.equal(result.status, 'applied');
    assert.equal(await readFile(join(root, 'src/a.txt'), 'utf8'), 'one\n');
    assert.equal(rewinds.get('rewind-4')!.items.size, 1);
    // 撤销前的完整内容进 journal，便于失败补偿。
    assert.equal(rewinds.get('rewind-4')!.items.get('change-2')!.journal, 'one\ntwo\nthree\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：补偿失败整轮收敛为未知，保留 journal 且未执行项不再挂起', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/a.txt'), 'a-after\n');
    await writeFile(join(root, 'src/b.txt'), 'b-after\n');
    await writeFile(join(root, 'src/c.txt'), 'c-after\n');
    const changes = [
      record({
        changeId: 'change-a',
        root,
        path: 'src/a.txt',
        existedBefore: true,
        before: 'a-before\n',
        after: 'a-after\n',
        createdAt: 100,
      }),
      record({
        changeId: 'change-b',
        root,
        path: 'src/b.txt',
        existedBefore: true,
        before: 'b-before\n',
        after: 'b-after\n',
        createdAt: 200,
      }),
      record({
        changeId: 'change-c',
        root,
        path: 'src/c.txt',
        existedBefore: true,
        before: 'c-before\n',
        after: 'c-after\n',
        createdAt: 300,
      }),
    ];
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes,
      blobs: new Map([
        [sha('a-before\n'), 'a-before\n'],
        [sha('b-before\n'), 'b-before\n'],
        [sha('c-before\n'), 'c-before\n'],
      ]),
    });
    const attempts = new Map<string, number>();
    const real = createFileMutationStore();
    const patched: typeof real = {
      ...real,
      async write(input, scope) {
        const count = (attempts.get(input.path) ?? 0) + 1;
        attempts.set(input.path, count);
        // b.txt 首次撤销就失败；c.txt 撤销成功但补偿时失败。
        if (input.path.endsWith('b.txt')) throw new Error('file-write-io-failed');
        if (input.path.endsWith('c.txt') && count > 1) throw new Error('file-write-io-failed');
        return real.write(input, scope);
      },
    };
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store,
      files: patched,
      recorder,
    });
    const result = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-6',
    });
    assert.equal(result.status, 'unknown');
    assert.deepEqual(
      result.files.map((file) => [file.path, file.result]),
      [
        ['src/c.txt', 'unknown'],
        ['src/b.txt', 'failed'],
        // 排在失败项之后、从未执行的文件必须落定，不能停在 pending。
        ['src/a.txt', 'skipped'],
      ],
    );
    // c 的补偿失败，磁盘停在撤销后的内容；b 和 a 从未改动，journal 保留供人工核对。
    assert.equal(await readFile(join(root, 'src/c.txt'), 'utf8'), 'c-before\n');
    assert.equal(await readFile(join(root, 'src/b.txt'), 'utf8'), 'b-after\n');
    assert.equal(await readFile(join(root, 'src/a.txt'), 'utf8'), 'a-after\n');
    const rewind = rewinds.get('rewind-6')!;
    assert.equal(rewind.status, 'unknown');
    assert.equal(rewind.items.get('change-c')!.journal, 'c-after\n');
    assert.equal(rewind.items.get('change-b')!.journal, 'b-after\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：条目落定失败时整轮记未知，磁盘回到撤销前', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/a.txt'), 'a-after\n');
    const change = record({
      changeId: 'change-a',
      root,
      path: 'src/a.txt',
      existedBefore: true,
      before: 'a-before\n',
      after: 'a-after\n',
      createdAt: 100,
    });
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [change],
      blobs: new Map([[sha('a-before\n'), 'a-before\n']]),
    });
    let failOnce = true;
    const patched: FileChangeStore = {
      ...store,
      async settleFileChangeRewindItem(input) {
        // 文件已写盘但数据库瞬时不可写：落定没有命中任何行。
        if (failOnce) {
          failOnce = false;
          return false;
        }
        return store.settleFileChangeRewindItem(input);
      },
    };
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store: patched,
      files: createFileMutationStore(),
      recorder,
    });
    const result = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-7',
    });
    // 写盘成功但落定失败：不能报可重试的 failed，必须收敛为 unknown。
    assert.equal(result.status, 'unknown');
    assert.deepEqual(
      result.files.map((file) => [file.path, file.result]),
      [['src/a.txt', 'skipped']],
    );
    // 文件被撤销后又被 journal 补偿写回，磁盘等于撤销前。
    assert.equal(await readFile(join(root, 'src/a.txt'), 'utf8'), 'a-after\n');
    assert.equal(rewinds.get('rewind-7')!.status, 'unknown');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：删除写盘成功但条目落定失败时用 journal 重建文件', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/new.txt'), 'brand new\n');
    const change = record({
      changeId: 'change-new',
      root,
      path: 'src/new.txt',
      existedBefore: false,
      after: 'brand new\n',
      createdAt: 100,
    });
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [change],
    });
    let failOnce = true;
    const patched: FileChangeStore = {
      ...store,
      async settleFileChangeRewindItem(input) {
        // 文件已被删除，但条目落定失败。
        if (failOnce) {
          failOnce = false;
          return false;
        }
        return store.settleFileChangeRewindItem(input);
      },
    };
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store: patched,
      files: createFileMutationStore(),
      recorder,
    });
    const result = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-10',
    });
    assert.equal(result.status, 'unknown');
    assert.deepEqual(
      result.files.map((file) => [file.path, file.result]),
      [['src/new.txt', 'skipped']],
    );
    // 补偿用 journal 把已删除的文件重建回来，磁盘等于撤销前。
    assert.equal(await readFile(join(root, 'src/new.txt'), 'utf8'), 'brand new\n');
    assert.equal(rewinds.get('rewind-10')!.status, 'unknown');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：删除放回撞 EEXIST 时整轮记未知并保留临时文件', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/new.txt'), 'body\n');
    const change = record({
      changeId: 'change-new',
      root,
      path: 'src/new.txt',
      existedBefore: false,
      after: 'body\n',
      createdAt: 100,
    });
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [change],
    });
    const patched = createFileMutationStore({
      async link(_temporary, targetPath) {
        // 模拟回滚前外部程序抢先重建了同名文件。
        await writeFile(targetPath, 'external\n');
        throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      },
      async unlink() {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      },
    });
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store,
      files: patched,
      recorder,
    });
    const result = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-8',
    });
    // 放回失败：用户内容只剩临时路径，磁盘没有回到撤销前，不能记 failed。
    assert.equal(result.status, 'unknown');
    assert.deepEqual(
      result.files.map((file) => [file.path, file.result]),
      [['src/new.txt', 'unknown']],
    );
    assert.equal(await readFile(join(root, 'src/new.txt'), 'utf8'), 'external\n');
    const temporary = (await readdir(join(root, 'src'))).find((entry) => entry.includes('.limea-'));
    assert.ok(temporary);
    assert.equal(await readFile(join(root, 'src', temporary), 'utf8'), 'body\n');
    assert.equal(rewinds.get('rewind-8')!.status, 'unknown');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：整轮落定失败由 finally 兜底为未知，不留在 pending', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/a.txt'), 'a-after\n');
    const change = record({
      changeId: 'change-a',
      root,
      path: 'src/a.txt',
      existedBefore: true,
      before: 'a-before\n',
      after: 'a-after\n',
      createdAt: 100,
    });
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [change],
      blobs: new Map([[sha('a-before\n'), 'a-before\n']]),
    });
    let failOnce = true;
    const patched: FileChangeStore = {
      ...store,
      async settleFileChangeRewind(input) {
        // 整轮落定第一次失败，finally 的兜底应能写入 unknown。
        if (failOnce) {
          failOnce = false;
          throw new Error('storage-failed');
        }
        return store.settleFileChangeRewind(input);
      },
    };
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store: patched,
      files: createFileMutationStore(),
      recorder,
    });
    const originalError = console.error;
    console.error = () => {};
    try {
      await assert.rejects(
        service.apply({ sessionId: 'session-1', runId: 'run-1', rewindId: 'rewind-9' }),
      );
    } finally {
      console.error = originalError;
    }
    // 撤销本身已生效，但状态必须收敛为 unknown，不能把会话锁在 pending。
    assert.equal(await readFile(join(root, 'src/a.txt'), 'utf8'), 'a-before\n');
    assert.equal(rewinds.get('rewind-9')!.status, 'unknown');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：改动后内容超过 journal 上限时预览判为不可撤销', async () => {
  const root = await workspace();
  try {
    const change = record({
      changeId: 'change-big',
      root,
      path: 'src/big.txt',
      existedBefore: false,
      after: 'big\n',
      createdAt: 100,
    });
    const { store } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      // 快照创建时内容超限，after blob 未存，撤销前无法把磁盘内容写进 journal。
      changes: [{ ...change, afterBlob: null }],
    });
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store,
      files: createFileMutationStore(),
      recorder,
    });
    const preview = await service.preview({ sessionId: 'session-1', runId: 'run-1' });
    assert.equal(preview.canApply, false);
    assert.equal(preview.status, 'not_undoable');
    assert.deepEqual(
      preview.files.map((file) => [file.path, file.reason]),
      [['src/big.txt', 'rollback_unavailable']],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('文件撤销：删除项中途失败时用 journal 重新创建文件', async () => {
  const root = await workspace();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/new-a.txt'), 'a-body\n');
    await writeFile(join(root, 'src/new-b.txt'), 'b-body\n');
    const first = record({
      changeId: 'change-a',
      root,
      path: 'src/new-a.txt',
      existedBefore: false,
      after: 'a-body\n',
      createdAt: 100,
    });
    const second = record({
      changeId: 'change-b',
      root,
      path: 'src/new-b.txt',
      existedBefore: false,
      after: 'b-body\n',
      createdAt: 200,
    });
    const { store, rewinds } = fakeStore({
      runStatus: 'completed',
      latestRunId: 'run-1',
      changes: [first, second],
    });
    const real = createFileMutationStore();
    const patched: typeof real = {
      ...real,
      async delete(input, scope) {
        if (input.path.endsWith('new-a.txt')) {
          throw Object.assign(new Error('file-delete-busy'), { code: 'file-delete-busy' });
        }
        return real.delete(input, scope);
      },
    };
    const service = createFileChangeRewindService({
      paths: createWorkspacePaths(),
      store,
      files: patched,
      recorder,
    });
    const result = await service.apply({
      sessionId: 'session-1',
      runId: 'run-1',
      rewindId: 'rewind-5',
    });
    assert.equal(result.status, 'failed');
    // new-b 已删除后又被 journal 重建，两个文件都回到撤销前。
    assert.equal(await readFile(join(root, 'src/new-b.txt'), 'utf8'), 'b-body\n');
    assert.equal(await readFile(join(root, 'src/new-a.txt'), 'utf8'), 'a-body\n');
    assert.equal(rewinds.get('rewind-5')!.status, 'failed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
