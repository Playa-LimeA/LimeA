import { Worker } from 'node:worker_threads';
import type { Operation, Reply } from './contracts.mts';

const port = process.parentPort;
if (!port) throw new Error('驱动验证必须在 Electron 辅助进程运行');
const [databasePath, directory] = process.argv.slice(2);
const worker = new Worker(new URL('./database-worker.mjs', import.meta.url), {
  workerData: { databasePath, directory },
});
let sequence = 0;
let closing = false;
let workerEnded = false;
const pending = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
const exited = new Promise<number>((resolve) => worker.once('exit', resolve));

function request(operation: Operation, value?: number): Promise<unknown> {
  if (workerEnded) return Promise.reject(new Error('worker-ended'));
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, operation, ...(value === undefined ? {} : { value }) });
  });
}

worker.on('message', (message: Reply | { type: 'ready' | 'busy'; state?: unknown }) => {
  if ('type' in message) {
    port.postMessage(message);
    return;
  }
  const callback = pending.get(message.id);
  if (!callback) return;
  pending.delete(message.id);
  if (message.error) callback.reject(new Error(message.error));
  else callback.resolve(message.value);
});
worker.on('error', () => {
  workerEnded = true;
  port.postMessage({ type: 'startup-error', code: 'sqlite-worker-failed' });
});
worker.on('exit', () => {
  workerEnded = true;
  for (const callback of pending.values()) callback.reject(new Error('sqlite-worker-ended'));
  pending.clear();
});

port.on('message', (event) => {
  const command = event.data as {
    id: number;
    operation: Operation | 'ping' | 'shutdown' | 'finish';
    value?: number;
  };
  const operation = command.operation;
  if (operation === 'finish') {
    process.exit(0);
  }
  if (operation === 'ping') {
    port.postMessage({ id: command.id, value: { pong: true } });
    return;
  }
  void (async () => {
    if (operation === 'shutdown') {
      closing = true;
      const result = workerEnded ? { closed: false } : await request('close');
      const exitCode = await exited;
      port.postMessage({ id: command.id, value: { result, exitCode, pending: pending.size } });
    } else {
      if (closing) throw new Error('sqlite-probe-closing');
      const value = await request(operation, command.value);
      port.postMessage({ id: command.id, value });
    }
  })().catch(() => port.postMessage({ id: command.id, error: 'sqlite-probe-request-failed' }));
});
