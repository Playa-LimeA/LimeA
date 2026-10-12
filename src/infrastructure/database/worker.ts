import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase } from './open-database.ts';
import type { DatabaseEvent, DatabaseRequest } from './protocol.ts';
import { STORE_METHODS } from './protocol.ts';
import { serializeFailure } from './errors.ts';

if (!parentPort) throw new Error('数据库入口必须运行在工作线程');
const port = parentPort;
const send = (message: DatabaseEvent): void => {
  port.postMessage(message);
};
let database: Awaited<ReturnType<typeof openDatabase>>;
let closing = false;
let queue = openDatabase({
  ...workerData,
  onProgress: (value) => send({ type: 'progress', value }),
})
  .then((opened) => {
    database = opened;
    send({ type: 'ready' });
  })
  .catch((error: unknown) => {
    closing = true;
    send({ type: 'fatal', error: serializeFailure(error) });
    process.exitCode = 1;
    port.close();
  });

port.on('message', (request: DatabaseRequest) => {
  queue = queue.then(async () => {
    try {
      if (closing) throw new Error('数据库正在关闭');
      if (request.method === 'close') {
        closing = true;
        database.close();
        send({ type: 'reply', id: request.id, value: { closed: true } });
        port.close();
        return;
      }
      if (request.method !== 'backup' && !STORE_METHODS.includes(request.method))
        throw new Error('未知仓储操作');
      const value =
        request.method === 'backup'
          ? await database.backup(request.args[0])
          : await Reflect.apply(database.store[request.method], database.store, request.args);
      send({ type: 'reply', id: request.id, value });
    } catch (error) {
      send({ type: 'reply', id: request.id, error: serializeFailure(error) });
      if (request.method === 'close') {
        process.exitCode = 1;
        port.close();
      }
    }
  });
});
