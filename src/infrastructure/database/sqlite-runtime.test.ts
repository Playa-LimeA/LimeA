import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createPackage } from '@electron/asar';
import electronPath from 'electron';
import test from 'node:test';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
const probeDirectory = join(project, 'out/probes/sqlite');
const results = [];

async function withTemporaryDirectory(callback) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-sqlite-probe-'));
  try {
    return await callback(directory);
  } finally {
    // 只清理本测试创建并保留到进程退出后的临时目录。
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-sqlite-probe-')));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function assertState(state, count) {
  assert.ok(state.threadId > 0);
  assert.equal(state.journalMode, 'wal');
  assert.equal(state.synchronous, 2);
  assert.equal(state.foreignKeys, 1);
  assert.equal(state.busyTimeout, 250);
  assert.equal(state.userVersion, 1);
  assert.equal(state.integrity, 'ok');
  assert.equal(state.count, count);
}

async function runElectron(entry: string, directory: string, scenario: string) {
  // 环境必须声明索引签名，删除 Electron 调试变量才能通过类型检查。
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_SQLITE_PROBE_DIR: directory,
    LIMEA_SQLITE_PROBE_SCENARIO: scenario,
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  // electron 的类型声明导出的是渲染端跨进程对象；Node 侧 require('electron') 实际返回可执行文件路径字符串。
  const electronExecutable = electronPath as unknown as string;
  const child = spawn(electronExecutable, [entry], {
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let diagnostics = '';
  child.stdout.on('data', (data) => {
    diagnostics = (diagnostics + data).slice(-16_384);
  });
  child.stderr.on('data', (data) => {
    diagnostics = (diagnostics + data).slice(-16_384);
  });
  const watchdog = setTimeout(() => child.kill(), 25_000);
  try {
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, diagnostics);
    const report = JSON.parse(await readFile(join(directory, 'report.json'), 'utf8'));
    assert.equal(report.pending, 0);
    if (scenario !== 'crash') assert.equal(report.utilityExit, 0);
    results.push({ layout: entry.includes('.asar') ? 'asar' : 'files', ...report });
    return report;
  } finally {
    clearTimeout(watchdog);
    if (child.exitCode === null) child.kill();
  }
}

test('开发 Node 的独立数据库线程支持驱动、事务、分页与备份', { timeout: 30_000 }, async () => {
  await withTemporaryDirectory(async (directory) => {
    const worker = new Worker(join(probeDirectory, 'database-worker.mjs'), {
      workerData: { databasePath: join(directory, 'probe.sqlite'), directory },
    });
    const ended = once(worker, 'exit');
    try {
      const [ready] = await once(worker, 'message');
      assert.equal(ready.type, 'ready');
      assertState(ready.state, 0);
      const validationReply = once(worker, 'message');
      worker.postMessage({ id: 1, operation: 'validate' });
      const [validation] = await validationReply;
      assert.equal(validation.error, undefined);
      assertState(validation.value.state, 103);
      const closed = once(worker, 'message');
      worker.postMessage({ id: 2, operation: 'close' });
      assert.deepEqual((await closed)[0].value, { closed: true });
      assert.equal((await ended)[0], 0);
      results.push({ layout: 'node-worker', validation: validation.value });
    } finally {
      await worker.terminate();
    }
  });
});

for (const layout of ['files', 'asar']) {
  test(`真实 Electron 的辅助进程→数据库线程验证（${layout}）`, { timeout: 120_000 }, async () => {
    await withTemporaryDirectory(async (directory) => {
      let entry = join(probeDirectory, 'electron-main.mjs');
      if (layout === 'asar') {
        const staging = join(directory, 'archive-source');
        await mkdir(staging);
        for (const name of [
          'electron-main.mjs',
          'utility.mjs',
          'database-worker.mjs',
          'contracts.mjs',
        ]) {
          await copyFile(join(probeDirectory, name), join(staging, name));
        }
        await writeFile(
          join(staging, 'package.json'),
          JSON.stringify({ name: 'limea-sqlite-probe', type: 'module', main: 'electron-main.mjs' }),
        );
        const archive = join(directory, 'probe.asar');
        await createPackage(staging, archive);
        // 去除散文件，防止归档验证误加载原始入口。
        assert.ok(staging.startsWith(directory));
        await rm(staging, { recursive: true, force: true });
        entry = archive;
      }
      const dataDirectory = join(directory, 'persistent-data');
      await mkdir(dataDirectory);
      const core = await runElectron(entry, dataDirectory, 'core');
      assert.equal(core.initial.electron, manifest.devDependencies.electron);
      assert.equal(core.mainNode, core.initial.node);
      assertState(core.validation.state, 103);
      assert.deepEqual(core.shutdown, { result: { closed: true }, exitCode: 0, pending: 0 });

      const restarted = await runElectron(entry, dataDirectory, 'reopen');
      assertState(restarted.reopened, 103);
      const responsive = await runElectron(entry, dataDirectory, 'responsive');
      assert.equal(responsive.pingBeforeQueryComplete, true);
      assert.deepEqual(responsive.slowQuery, { result: 1 });

      const queueDirectory = join(directory, 'queued-writes');
      await mkdir(queueDirectory);
      const shutdown = await runElectron(entry, queueDirectory, 'shutdown');
      assert.deepEqual(shutdown.shutdown, { result: { closed: true }, exitCode: 0, pending: 0 });
      const queuedRestart = await runElectron(entry, queueDirectory, 'reopen');
      assertState(queuedRestart.reopened, 100);

      const crashDirectory = join(directory, 'crash-data');
      await mkdir(crashDirectory);
      const crashed = await runElectron(entry, crashDirectory, 'crash');
      // 强制终止在当前 Windows 运行时也可能报告 0，不能靠退出码推断已提交。
      assert.equal(crashed.termination.closeAcknowledged, false);
      const recovered = await runElectron(entry, crashDirectory, 'reopen');
      assertState(recovered.reopened, 1);
      assert.equal(recovered.reopened.uncommitted, 0);

      const failedDirectory = join(directory, 'failed-open');
      await mkdir(failedDirectory);
      const failed = await runElectron(entry, failedDirectory, 'open-failure');
      assert.equal(failed.startupFailure, true);
      assert.equal(failed.shutdown.result.closed, false);
      assert.notEqual(failed.shutdown.exitCode, 0);
    });
  });
}

test.after(async () => {
  await mkdir(join(project, 'artifacts'), { recursive: true });
  await writeFile(
    join(project, 'artifacts/sqlite-probe-results.json'),
    JSON.stringify(
      {
        verifiedAt: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        results,
      },
      null,
      2,
    ),
  );
});
