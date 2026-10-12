import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { app, utilityProcess } from 'electron';
import type { Reply, Scenario } from './contracts.mts';

const directory = process.env.LIMEA_SQLITE_PROBE_DIR;
if (!directory || !isAbsolute(directory)) throw new Error('请通过驱动验收测试启动');
const scenario = process.env.LIMEA_SQLITE_PROBE_SCENARIO as Scenario;
const databasePath =
  scenario === 'open-failure'
    ? join(directory, 'missing-directory', 'probe.sqlite')
    : join(directory, 'probe.sqlite');
const userData = join(directory, 'electron-data');
mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const report: Record<string, unknown> = {
  scenario,
  mainNode: process.versions.node,
  electron: process.versions.electron,
};
let phase = 'await-app-ready';
const watchdog = setTimeout(() => {
  console.error(`SQLite 验证超时：${phase}`);
  app.exit(1);
}, 20_000);

// 入口模块先返回，让 Electron 完成就绪；不在模块顶层等待 ready。
void app
  .whenReady()
  .then(async () => {
    phase = 'await-worker-ready';
    const child = utilityProcess.fork(
      fileURLToPath(new URL('./utility.mjs', import.meta.url)),
      [databasePath, directory],
      {
        serviceName: 'LimeA SQLite driver probe',
        stdio: 'pipe',
      },
    );
    child.stdout?.on('data', (data: Buffer) => process.stdout.write(data));
    child.stderr?.on('data', (data: Buffer) => process.stderr.write(data));
    const utilityExit = new Promise<number>((resolve) => child.once('exit', resolve));
    let sequence = 0;
    const pending = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >();
    let busy: () => void;
    const queryStarted = new Promise<void>((resolve) => {
      busy = resolve;
    });
    const ready = new Promise<unknown>((resolve, reject) => {
      child.on('message', (message: Reply | { type: string; state?: unknown }) => {
        if ('type' in message) {
          if (message.type === 'ready') resolve(message.state);
          else if (message.type === 'startup-error')
            reject(new Error('sqlite-worker-startup-failed'));
          else if (message.type === 'busy') busy();
          return;
        }
        const callback = pending.get(message.id);
        if (!callback) return;
        pending.delete(message.id);
        if (message.error) callback.reject(new Error(message.error));
        else callback.resolve(message.value);
      });
      child.on('exit', () => {
        reject(new Error('sqlite-utility-ended'));
        for (const callback of pending.values()) callback.reject(new Error('sqlite-utility-ended'));
        pending.clear();
      });
    });

    function request(operation: string, value?: number): Promise<unknown> {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        child.postMessage({ id, operation, ...(value === undefined ? {} : { value }) });
      });
    }

    let finalQuit = false;
    let cleanup: Promise<void> | undefined;
    let acceptedWrites: Promise<unknown>[] = [];
    let intentionallyTerminated = false;
    app.on('before-quit', (event) => {
      if (finalQuit) return;
      event.preventDefault();
      if (cleanup) return;
      cleanup = (async () => {
        // 关闭请求排在先前提交的请求后，清理等写入与真实线程退出完成。
        if (!intentionallyTerminated) {
          report.shutdown = await request('shutdown');
          await Promise.all(acceptedWrites);
          child.postMessage({ id: 0, operation: 'finish' });
        }
        report.utilityExit = await utilityExit;
        report.pending = pending.size;
        if (!intentionallyTerminated) assert.equal(report.utilityExit, 0);
        assert.equal(report.pending, 0);
        writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2));
        clearTimeout(watchdog);
        finalQuit = true;
        app.quit();
      })();
      void cleanup.catch(() => app.exit(1));
    });

    try {
      if (scenario === 'open-failure') {
        await assert.rejects(ready, /startup/);
        report.startupFailure = true;
      } else {
        report.initial = await ready;
        phase = scenario;
        switch (scenario) {
          case 'core':
            report.validation = await request('validate');
            break;
          case 'shutdown':
            acceptedWrites = Array.from({ length: 100 }, (_, index) =>
              request('append', index + 1),
            );
            // 正文任务等请求可能还在排队，重复退出不能跳过清理。
            app.quit();
            app.quit();
            break;
          case 'responsive': {
            let queryFinished = false;
            const slowQuery = request('slow').then((value) => {
              queryFinished = true;
              return value;
            });
            await queryStarted;
            assert.equal(queryFinished, false);
            const start = performance.now();
            assert.deepEqual(await request('ping'), { pong: true });
            report.pingMs = performance.now() - start;
            assert.equal(queryFinished, false);
            report.pingBeforeQueryComplete = true;
            report.slowQuery = await slowQuery;
            break;
          }
          case 'crash':
            await request('append', 1);
            await request('uncommitted');
            intentionallyTerminated = true;
            assert.equal(child.kill(), true);
            report.termination = {
              method: 'utilityProcess.kill',
              closeAcknowledged: false,
              exitCode: await utilityExit,
            };
            break;
          case 'reopen':
            report.reopened = await request('inspect');
            break;
        }
      }
      phase = 'shutdown';
      app.quit();
    } catch (error) {
      console.error(`SQLite 验证失败：${phase}`, error);
      app.exit(1);
    }
  })
  .catch(() => app.exit(1));
