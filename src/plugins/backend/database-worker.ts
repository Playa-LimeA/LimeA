import { parentPort, workerData } from 'node:worker_threads';
import { openPluginDatabaseStore } from './database-store.ts';
import {
  PluginDatabaseError,
  type PluginDatabaseRequest,
  type PluginDatabaseResponse,
  type PluginDatabaseWorkerData,
} from './database-protocol.ts';

const port = parentPort!;
const send = (message: PluginDatabaseResponse) => port.postMessage(message);
const report = (error: unknown, id?: number) =>
  send({
    type: 'error',
    ...(id === undefined ? {} : { id }),
    code: error instanceof PluginDatabaseError ? error.code : 'plugin-database-failed',
    message: error instanceof Error ? error.message : '插件数据库操作失败',
  });
void openPluginDatabaseStore(workerData as PluginDatabaseWorkerData).then(
  (store) => {
    port.on('message', (input: PluginDatabaseRequest) => {
      try {
        const value =
          input.type === 'close'
            ? store.close()
            : input.type === 'transaction'
              ? store.transaction(input.statements)
              : store.statement(input.statements[0]!);
        send({ type: 'result', id: input.id, value });
        if (input.type === 'close') port.close();
      } catch (error) {
        report(error, input.id);
      }
    });
    send({ type: 'ready' });
  },
  (error: unknown) => {
    report(error);
    port.close();
  },
);
