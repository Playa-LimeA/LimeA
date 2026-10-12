import { once } from 'node:events';
import { createRunController } from '../../out/execution/harness/index.js';
import { openDatabase } from '../../out/storage/infrastructure/database/open-database.js';

const database = await openDatabase({
  databasePath: process.argv[2],
  migrationsDirectory: process.argv[3],
});
database.store.createSession({ sessionId: 'session', title: '崩溃恢复' });
const runs = createRunController({
  store: {
    beginRun: async (input) => database.store.beginRun(input),
    saveOutput: async (input) => {
      const result = database.store.saveOutput(input);
      process.send({ runId: input.runId, messageId: result.messageId });
      return result;
    },
    finishRun: async (input) => database.store.finishRun(input),
  },
  emit() {},
});
await runs.start({
  sessionId: 'session',
  requestKey: 'request',
  content: '本次输入',
  modelRef: 'test/model',
  loadHistory: async () => [],
  model: {
    async *stream({ signal }) {
      yield { type: 'text-delta', delta: '崩溃前片段' };
      if (!signal.aborted) await once(signal, 'abort');
      yield { type: 'aborted', reason: 'cancelled' };
    },
  },
});
