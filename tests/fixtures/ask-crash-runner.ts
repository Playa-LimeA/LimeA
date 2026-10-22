import { openDatabase } from '../../src/infrastructure/database/open-database.ts';
import { createRunController } from '../../src/harness/core/run-controller.ts';
import { createAskTool } from '../../src/harness/tools/builtin/ask.ts';
import { createQuestionService } from '../../src/application/conversations/question-service.ts';
import type { ConversationStore } from '../../src/application/ports/conversation-store.ts';
import type { ModelEvent } from '../../src/harness/ports/model-driver.ts';
import { resolve } from 'node:path';
const [databasePath, root] = process.argv.slice(2);
if (!databasePath || !root) throw new Error('Missing test paths');
const db = await openDatabase({
  databasePath,
  migrationsDirectory: resolve('src/infrastructure/database/migrations'),
});
const store = Object.fromEntries(
  Object.entries(db.store)
    .filter(([, v]) => typeof v === 'function')
    .map(([key, value]) => [
      key,
      async (...args: unknown[]) => Reflect.apply(value, db.store, args),
    ]),
) as unknown as ConversationStore;
const service = createQuestionService({
  store,
  readAskSettings: async () => ({ askAnswerTimeoutMs: null }),
});
const runs = createRunController({
  store,
  tools: { store, definitions: [createAskTool(service)] },
  emit: (event) => {
    if (event.type === 'tool-updated' && event.part.tool?.questionPending)
      process.send?.({
        kind: 'pending',
        runId: event.runId,
        executionId: event.part.tool.executionId,
      });
  },
});
process.on('message', (message) => {
  if (message === 'stop') void runs.dispose().then(() => db.close());
});
await runs.start({
  sessionId: 'session',
  requestKey: 'crash-run',
  content: '崩溃恢复',
  modelRef: 'test',
  workspaceRoot: root,
  loadHistory: async () => [],
  model: {
    toolsSupported: true,
    async *stream(): AsyncGenerator<ModelEvent> {
      yield {
        type: 'tool-call',
        id: 'ask',
        name: 'Ask',
        input: {
          questions: [
            {
              id: 'q',
              question: '继续吗',
              type: 'single',
              options: [{ label: '继续' }, { label: '停止' }],
            },
          ],
        },
      };
      yield { type: 'finish', toolCalls: true };
    },
  },
});
