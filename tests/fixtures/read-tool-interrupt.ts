import { openDatabase } from '../../src/infrastructure/database/open-database.ts';
import { createRunController } from '../../src/harness/index.ts';
import { createFileReader } from '../../src/infrastructure/filesystem/file-reader.ts';
import { createReadTool } from '../../src/harness/tools/builtin/read.ts';
import type { RunStore } from '../../src/harness/ports/run-store.ts';
import type { ToolStore } from '../../src/harness/ports/tool-store.ts';
import type { FileReader } from '../../src/harness/ports/file-reader.ts';
import type { ReadResult } from '../../src/shared/contracts/tools/read.ts';
const [databasePath, migrationsDirectory, root, mode] = process.argv.slice(2);
const database = await openDatabase({ databasePath, migrationsDirectory });
database.store.createSession({ sessionId: 'crash', title: '中断读取' });
database.store.setSessionWorkspace({ sessionId: 'crash', workspaceRoot: root });
// 生产仓储暴露同步方法，Harness 端口是异步的：按运行时方法名逐个包一层 Promise。
function asyncStore(source: Record<string, (...args: never[]) => unknown>): RunStore & ToolStore {
  return Object.fromEntries(
    Object.entries(source).map(([name, method]) => [
      name,
      async (...args: unknown[]) => Reflect.apply(method, source, args),
    ]),
  ) as unknown as RunStore & ToolStore;
}
const store = asyncStore(database.store);
let step = 0;
const reader: FileReader =
  mode === 'running'
    ? {
        async read(): Promise<ReadResult> {
          process.stdout.write('READ_RUNNING\n');
          return new Promise<ReadResult>(() => {});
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
