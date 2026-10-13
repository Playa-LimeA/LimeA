import { openDatabase } from '../../out/storage/infrastructure/database/open-database.js';
import { createRunController } from '../../out/execution/harness/index.js';
import { createFileReader } from '../../out/execution/infrastructure/filesystem/file-reader.js';
import { createReadTool } from '../../out/execution/harness/tools/builtin/read.js';
const [databasePath, migrationsDirectory, root, mode] = process.argv.slice(2);
const database = await openDatabase({ databasePath, migrationsDirectory });
database.store.createSession({ sessionId: 'crash', title: '中断读取' });
database.store.setSessionWorkspace({ sessionId: 'crash', workspaceRoot: root });
const store = Object.fromEntries(
  Object.keys(database.store).map((name) => [
    name,
    async (...args) => database.store[name](...args),
  ]),
);
let step = 0;
const reader =
  mode === 'running'
    ? {
        async read() {
          process.stdout.write('READ_RUNNING\n');
          await new Promise(() => {});
        },
      }
    : createFileReader();
const runs = createRunController({
  store,
  tools: { definitions: [createReadTool(reader)], store },
  emit() {},
});
await runs.start({
  sessionId: 'crash',
  requestKey: 'crash',
  modelRef: 'test',
  workspaceRoot: root,
  content: '读取',
  loadHistory: async () => [],
  model: {
    toolsSupported: true,
    async *stream() {
      if (step++ === 0) {
        yield { type: 'tool-input-start', id: 'crash-call', name: 'Read' };
        yield { type: 'tool-input-delta', id: 'crash-call', delta: '{"file_path":"notes.txt"}' };
        yield { type: 'tool-input-end', id: 'crash-call' };
        yield {
          type: 'tool-call',
          id: 'crash-call',
          name: 'Read',
          input: { file_path: 'notes.txt' },
        };
        yield { type: 'finish', toolCalls: true };
      } else {
        process.stdout.write('RESULT_SAVED\n');
        await new Promise(() => {});
      }
    },
  },
});
setInterval(() => {}, 1_000);
