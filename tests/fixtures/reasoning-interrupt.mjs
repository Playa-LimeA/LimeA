import { once } from 'node:events';
import { createRunController } from '../../out/execution/harness/index.js';
import { openDatabase } from '../../out/storage/infrastructure/database/open-database.js';

const database = await openDatabase({
  databasePath: process.argv[2],
  migrationsDirectory: process.argv[3],
});
database.store.createSession({ sessionId: 'session', title: '推理中断恢复' });
const runs = createRunController({
  store: {
    beginRun: async (input) => database.store.beginRun(input),
    saveOutput: async (input) => {
      const result = database.store.saveOutput(input);
      process.send({
        runId: input.runId,
        messageId: result.messageId,
        partIds: database.store.getMessage(result.messageId).parts.map(({ partId }) => partId),
      });
      return result;
    },
    finishRun: async (input) => database.store.finishRun(input),
  },
  emit() {},
});
await runs.start({
  sessionId: 'session',
  requestKey: 'reasoning-interrupted',
  content: '崩溃前输入',
  modelRef: 'test/model',
  loadHistory: async () => [],
  model: {
    async *stream({ signal }) {
      yield { type: 'text-start', id: 'text' };
      yield { type: 'text-delta', id: 'text', delta: '崩溃前正文' };
      yield { type: 'text-end', id: 'text' };
      yield { type: 'reasoning-start', id: 'reasoning' };
      yield { type: 'reasoning-delta', id: 'reasoning', delta: '崩溃前可见推理🌱' };
      if (!signal.aborted) await once(signal, 'abort');
      yield { type: 'aborted', reason: 'cancelled' };
    },
  },
});
