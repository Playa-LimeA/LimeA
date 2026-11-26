import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../../out/execution/infrastructure/filesystem/workspace-paths.js';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  copyFile,
  rm,
  utimes,
  symlink,
  realpath,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createFileSearch } from '../../../out/execution/infrastructure/filesystem/file-search.js';
import { searchGlob } from '../../../out/execution/infrastructure/filesystem/glob-search.js';
import { createRipgrepResolver } from '../../../out/execution/infrastructure/filesystem/ripgrep-runtime.js';
import {
  createGlobTool,
  createGrepTool,
} from '../../../out/execution/harness/tools/builtin/search.js';
import { createToolPermissions } from '../../../out/execution/application/conversations/tool-permissions.js';
import { createRunController } from '../../../out/execution/harness/index.js';
import type {
  ModelDriver,
  ModelEvent,
  RunController,
  RunEvent,
} from '../../../out/execution/harness/index.js';
import type { RunRecord } from '../../../out/execution/harness/ports/run-store.js';
import type { ToolExecution } from '../../../out/execution/harness/ports/tool-store.js';
import type {
  FileSearch,
  FileSearchScope,
} from '../../../out/execution/harness/ports/file-search.js';
import type { ToolApproval } from '../../../out/execution/shared/contracts/approvals.js';
import type { PermissionMode } from '../../../out/execution/shared/contracts/workspaces.js';
import { createFileReader } from '../../../out/execution/infrastructure/filesystem/file-reader.js';
import { createFileMutationStore } from '../../../out/execution/infrastructure/filesystem/file-mutation-store.js';
import { createReadTool } from '../../../out/execution/harness/tools/builtin/read.js';
import {
  createEditTool,
  createWriteTool,
} from '../../../out/execution/harness/tools/builtin/file-mutations.js';
import { ConversationView } from '../../../out/execution/ui/default/features/chat/message-events.js';
import { openDatabase } from '../../../out/storage/infrastructure/database/open-database.js';
import {
  globInputSchema,
  GLOB_MAX_VISITED_ENTRIES,
  SEARCH_MAX_RESULT_BYTES,
} from '../../../out/execution/shared/contracts/tools/search.js';
import type {
  GlobInput,
  GlobResult,
  GrepInput,
  GrepResult,
} from '../../../out/execution/shared/contracts/tools/search.js';

type OpenedDatabase = Awaited<ReturnType<typeof openDatabase>>;
// fixture 仓储把数据库的同步方法包成异步转发，键与签名同数据库仓储一一对应。
type AsyncStore = {
  [K in keyof OpenedDatabase['store']]: (
    ...args: Parameters<OpenedDatabase['store'][K]>
  ) => Promise<Awaited<ReturnType<OpenedDatabase['store'][K]>>>;
};
type ToolPermissions = ReturnType<typeof createToolPermissions>;
// emit 只在终态事件 resolve；run-unconfirmed 没有 status 字段，类型上补可选的
// undefined 占位，让断言处无需逐个收窄。
type TerminalRunEvent =
  | Extract<RunEvent, { type: 'run-finished' }>
  | (Extract<RunEvent, { type: 'run-unconfirmed' }> & { status?: undefined });
// exerciseRun 只运行 Glob/Grep；把泛化的 ToolResult 收窄到搜索契约，断言点免重复收窄。
type SearchToolExecution = Omit<ToolExecution, 'result'> & {
  result: GlobResult | GrepResult | null;
};

type FixtureContext = { directory: string; root: string };

test('Glob applies the scan deadline to preparing the root and verifying directories and paths', async (t) => {
  const root = resolve('fixture-glob-deadline');
  const candidate = join(root, 'file.txt');
  let now = 0;
  let inspections = 0;
  t.mock.method(performance, 'now', () => now);
  const signal = new AbortController().signal;
  const source = {
    async root() {
      return root;
    },
    async *entries() {
      yield {
        name: 'file.txt',
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => true,
      };
    },
    async inspect(_root: string, path: string) {
      const file = path === candidate;
      if (file && ++inspections === 2) now = 11;
      return { isDirectory: () => !file, isFile: () => file, mtimeMs: 0, identity: 'stable' };
    },
    display: (path: string) => relative(root, path),
  };
  await assert.rejects(searchGlob({ pattern: '*.txt' }, { signal }, source, { timeoutMs: 10 }), {
    code: 'search-timeout',
  });
  assert.equal(inspections, 2);
  await assert.rejects(
    searchGlob(
      { pattern: '*.txt' },
      { signal },
      {
        ...source,
        async root() {
          now += 11;
          return root;
        },
      },
      { timeoutMs: 10 },
    ),
    { code: 'search-timeout' },
  );
  assert.equal(inspections, 2);

  let directoryInspections = 0;
  await assert.rejects(
    searchGlob(
      { pattern: '*.png' },
      { signal },
      {
        ...source,
        async inspect(searchRoot: string, path: string) {
          if (path === root && ++directoryInspections === 2) now += 11;
          return source.inspect(searchRoot, path);
        },
      },
      { timeoutMs: 10 },
    ),
    { code: 'search-timeout' },
  );
  assert.equal(directoryInspections, 2);

  inspections = 0;
  const work = await searchGlob(
    { pattern: '*.txt' },
    { signal },
    {
      ...source,
      async *entries() {
        yield* source.entries();
        now += 11;
      },
      async inspect(_root: string, path: string) {
        const file = path === candidate;
        if (file) inspections++;
        return { isDirectory: () => !file, isFile: () => file, mtimeMs: 0, identity: 'stable' };
      },
    },
    { timeoutMs: 10, verifyWithinDeadline: false },
  );
  assert.equal(inspections, 2);
  assert.equal(work.scanComplete, false);
  assert.equal(work.truncationReason, 'time-limit');
  assert.deepEqual(work.files, ['file.txt']);
});

async function fixture(action: (context: FixtureContext) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'limea-search-'));
  const root = join(directory, 'workspace');
  await mkdir(root);
  try {
    await action({ directory, root: await realpath(root) });
  } finally {
    const child = relative(resolve(tmpdir()), resolve(directory));
    assert.ok(child.startsWith('limea-search-') && !child.startsWith('..') && !isAbsolute(child));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
const scopeFor = (workspaceRoot: string): FileSearchScope => ({
  workspaceRoot,
  signal: new AbortController().signal,
});

test('Glob includes hidden/gitignored files, excludes VCS and links, and orders newest first', async () =>
  fixture(async ({ root, directory }) => {
    await mkdir(join(root, '.hidden'));
    await mkdir(join(root, 'src'));
    await mkdir(join(root, '.git'));
    await mkdir(join(root, 'vendor'));
    await writeFile(join(root, '.gitignore'), 'vendor/');
    await utimes(join(root, '.gitignore'), 1000, 1000);
    const paths = [
      '.env',
      'src/.eslintrc',
      '.hidden/config.ts',
      'vendor/ignored.ts',
      'visible.ts',
      '.git/secret.ts',
    ];
    for (const path of paths) {
      await writeFile(join(root, path), 'needle');
      await utimes(join(root, path), 1000, 1000);
    }
    await utimes(join(root, 'visible.ts'), 2000, 2000);
    await mkdir(join(directory, 'outside'));
    await writeFile(join(directory, 'outside', 'secret.ts'), 'secret');
    await symlink(
      join(directory, 'outside'),
      join(root, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const search = createFileSearch(),
      scope = scopeFor(root);
    const result = await createGlobTool(search).execute({ pattern: '**/*' }, scope);
    assert.equal(result.files[0], 'visible.ts');
    for (const path of paths.filter((path) => !path.startsWith('.git/')))
      assert.ok(result.files.includes(path), path);
    assert.ok(!result.files.some((path) => path.includes('secret')));
    assert.equal(result.scanComplete, true);
    assert.equal(result.truncated, false);
    assert.deepEqual((await search.glob({ pattern: '**/*.ts', path: '.hidden' }, scope)).files, [
      '.hidden/config.ts',
    ]);
    assert.ok((await search.glob({ pattern: '*.ts' }, scope)).files.includes('vendor/ignored.ts'));
    assert.deepEqual((await search.glob({ pattern: '*.nothing' }, scope)).files, []);
  }));

test('Glob limits visited entries before filtering, retains bounded top results, and cancels', async () =>
  fixture(async ({ root }) => {
    for (let index = 0; index < 110; index++)
      await writeFile(join(root, `${index.toString().padStart(3, '0')}.ts`), 'text');
    const scope = scopeFor(root);
    const result = await createFileSearch().glob({ pattern: '**/*' }, scope);
    assert.equal(result.files.length, 100);
    assert.equal(result.matchedFiles, 110);
    assert.equal(result.truncationReason, 'result-limit');
    assert.equal(result.scanComplete, true);
    const limited = await createFileSearch({ maxVisitedEntries: 5 }).glob(
      { pattern: '*.missing' },
      scope,
    );
    assert.equal(limited.visitedEntries, 5);
    assert.equal(limited.scanComplete, false);
    assert.equal(limited.truncationReason, 'entry-limit');
    assert.equal(GLOB_MAX_VISITED_ENTRIES, 50_000);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= SEARCH_MAX_RESULT_BYTES);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      createFileSearch().glob({ pattern: '**/*' }, { ...scope, signal: controller.signal }),
      (e: { code: string }) => e.code === 'search-cancelled',
    );
    const middle = new AbortController();
    const pending = createFileSearch().glob(
      { pattern: '**/*' },
      { ...scope, signal: middle.signal },
    );
    setTimeout(() => middle.abort(), 1);
    await assert.rejects(pending, (e: { code: string }) => e.code === 'search-cancelled');
    await assert.rejects(
      createFileSearch({ timeoutMs: 0 }).glob({ pattern: '**/*' }, scope),
      (e: { code: string }) => e.code === 'search-timeout',
    );
  }));

test('Glob rejects escaping patterns, unauthorized roots, files as roots, and link roots', async () =>
  fixture(async ({ directory, root }) => {
    await mkdir(join(directory, 'outside'));
    await writeFile(join(root, 'file.ts'), 'text');
    for (const pattern of ['../*.ts', '/absolute', 'C:/file', 'a\0b'])
      assert.equal(globInputSchema.safeParse({ pattern }).success, false);
    const search = createFileSearch(),
      scope = scopeFor(root);
    await assert.rejects(
      search.glob({ pattern: '*', path: '../outside' }, scope),
      (e: { code: string }) => e.code === 'search-path-denied',
    );
    await assert.rejects(
      search.glob({ pattern: '*', path: 'file.ts' }, scope),
      (e: { code: string }) => e.code === 'search-not-directory',
    );
    await assert.rejects(
      search.glob({ pattern: '*', path: 'missing' }, scope),
      (e: { code: string }) => e.code === 'search-path-missing',
    );
    await symlink(
      join(directory, 'outside'),
      join(root, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await assert.rejects(
      search.glob({ pattern: '*', path: 'linked' }, { ...scope, fullAccess: true }),
      (e: { code: string }) => e.code === 'search-path-denied',
    );
  }));

type ExerciseRunOptions = {
  name?: 'Glob' | 'Grep';
  input?: GlobInput | GrepInput;
  mode?: PermissionMode;
  approved?: boolean;
  search?: FileSearch;
};
async function exerciseRun(
  { directory, root }: FixtureContext,
  {
    name = 'Glob',
    input = { pattern: '**/*' },
    mode = 'request',
    approved = true,
    search = createFileSearch(),
  }: ExerciseRunOptions = {},
): Promise<{ prompts: number; saved: SearchToolExecution }> {
  const databasePath = join(directory, `search-${crypto.randomUUID()}.sqlite`);
  let database = await openDatabase({
    databasePath,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  let runs: RunController | undefined;
  try {
    database.store.createSession({ sessionId: 'session', title: 'Search' });
    database.store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: root });
    database.store.setPermission({ sessionId: 'session', mode });
    // fixture 仓储把数据库的同步方法包成异步转发，键与签名同数据库仓储一一对应。
    const store = Object.fromEntries(
      Object.entries(database.store)
        .filter(([, value]) => typeof value === 'function')
        .map(([key, value]) => [
          key,
          async (...args: unknown[]) => (value as (...a: unknown[]) => unknown)(...args),
        ]),
    ) as unknown as AsyncStore;
    const permissions = createToolPermissions(store, createWorkspacePaths());
    const finished = Promise.withResolvers<TerminalRunEvent>();
    let requests = 0,
      prompts = 0;
    runs = createRunController({
      store,
      tools: {
        definitions: [createGlobTool(search), createGrepTool(search)],
        store,
        release: permissions.release,
        authorize: (run, record, signal, pending) =>
          permissions.authorize(run, record, signal, async () => {
            await pending();
            prompts++;
            const [item] = await store.listApprovals('session');
            assert.equal(item.accessMode, 'read');
            assert.equal(
              item.kind,
              name === 'Grep' && input.path?.endsWith('.ts') ? 'file' : 'directory',
            );
            assert.equal(item.inputJson, JSON.stringify(input));
            await permissions.decide({ approvalId: item.request.approvalId, approved });
          }),
      },
      emit: (event) => {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          finished.resolve(event);
      },
    });
    const model: ModelDriver = {
      toolsSupported: true,
      // 事件字面量在 yield 位置会被拓宽成 string，标注生成器返回类型以保留契约判别。
      async *stream({ messages }): AsyncGenerator<ModelEvent> {
        if (requests++ === 0) {
          yield { type: 'tool-input-start', id: 'call', name };
          yield { type: 'tool-input-delta', id: 'call', delta: JSON.stringify(input) };
          yield { type: 'tool-input-end', id: 'call' };
          yield { type: 'tool-call', id: 'call', name, input };
          yield { type: 'finish', toolCalls: true };
        } else {
          assert.ok(
            JSON.stringify(messages).includes(approved ? 'rootPath' : 'search-approval-denied'),
          );
          yield { type: 'text-delta', delta: 'done' };
          yield { type: 'finish' };
        }
      },
    };
    const run = await runs.start({
      sessionId: 'session',
      requestKey: 'search-request',
      content: 'search',
      modelRef: 'test',
      workspaceRoot: root,
      permissionMode: mode,
      loadHistory: async () => [],
      model,
    });
    assert.equal((await finished.promise).status, 'completed');
    const message = await store.getMessage(run.outputMessageId);
    const tool = message.parts.find((part) => part.tool)?.tool;
    assert.equal(tool.name, name);
    const saved = await store.getToolExecution(tool.executionId);
    if (approved) {
      assert.equal(saved.status, 'succeeded');
      assert.equal(
        await store.getLatestReadSnapshot({ sessionId: 'session', filePath: join(root, 'a.ts') }),
        null,
      );
    } else {
      assert.equal(saved.status, 'failed');
      assert.equal(saved.errorCode, 'search-approval-denied');
    }
    // 流式摘要契约不含全文字段，运行时同样不携带；用宽松结构断言其缺失。
    assert.equal(
      (tool.result as { files?: unknown } | undefined)?.files,
      undefined,
      'stream summary must not contain full search results',
    );
    await runs.dispose();
    runs = undefined;
    database.close();
    database = await openDatabase({
      databasePath,
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    assert.deepEqual(database.store.getToolExecution(tool.executionId).result, saved.result);
    const restored = database.store.getMessage(run.outputMessageId);
    const view = new ConversationView({
      sessionId: 'session',
      subscriptionId: 'restored',
      epoch: 'reopened',
      sequence: 0,
      activeRun: null,
      messages: { items: [restored], nextCursor: null },
    });
    try {
      await view.initialize();
      const visible = view.getMessages()[0].parts.find((part) => part.tool)?.tool;
      assert.deepEqual(visible.result, tool.result);
      // 摘要契约不含全文字段；断言缺失时用宽松结构收窄，不改变运行时取值。
      const visibleSummary = visible.result as { files?: unknown; entries?: unknown } | undefined;
      assert.equal(visibleSummary?.files, undefined);
      assert.equal(visibleSummary?.entries, undefined);
    } finally {
      view.close();
    }
    return { prompts, saved: saved as SearchToolExecution };
  } finally {
    await runs?.dispose();
    database.close();
  }
}

test('Glob persists intent/result and survives reopen; all three workspace modes are automatic', async () =>
  fixture(async (context) => {
    await writeFile(join(context.root, 'a.ts'), 'needle');
    for (const mode of ['request', 'auto', 'full'] as const) {
      const result = await exerciseRun(context, { mode });
      assert.equal(result.prompts, 0);
      assert.deepEqual(result.saved.result.files, ['a.ts']);
    }
  }));

test('Glob external directory requires recorded read approval, denial prevents searching', async () =>
  fixture(async (context) => {
    const outside = join(context.directory, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'a.ts'), 'needle');
    let calls = 0;
    const actual = createFileSearch();
    // 只包裹 glob 以统计调用次数，其余能力透传原实例。
    const search: FileSearch = {
      ...actual,
      async glob(input: GlobInput, scope: FileSearchScope) {
        calls++;
        return actual.glob(input, scope);
      },
    };
    const denied = await exerciseRun(context, {
      input: { pattern: '*.ts', path: outside },
      approved: false,
      search,
    });
    assert.equal(denied.prompts, 1);
    assert.equal(calls, 0);
    const allowed = await exerciseRun(context, {
      input: { pattern: '*.ts', path: outside },
      approved: true,
      search,
    });
    assert.equal(allowed.prompts, 1);
    assert.equal(calls, 1);
    assert.deepEqual(allowed.saved.result.files, [join(outside, 'a.ts')]);
  }));
const searchWithGrep = (options: Parameters<typeof createFileSearch>[0] = {}) =>
  createFileSearch({ grepBinary: createRipgrepResolver(), ...options });

test('Grep includes hidden files, honors ignore even with glob, excludes VCS/binary/links', async () =>
  fixture(async ({ root, directory }) => {
    await mkdir(join(root, '.hidden'));
    await mkdir(join(root, '.git'));
    await mkdir(join(root, 'ignored'));
    await writeFile(join(root, '.gitignore'), 'ignored/\n');
    await writeFile(join(root, '.env'), 'needle\n');
    await writeFile(join(root, '.hidden/中文.ts'), 'needle\n');
    await writeFile(join(root, 'ignored/a.ts'), 'needle\n');
    await writeFile(join(root, '.git/a.ts'), 'needle\n');
    await writeFile(join(root, 'binary.ts'), Buffer.from('needle\n\0secret\n'));
    await mkdir(join(directory, 'outside'));
    await writeFile(join(directory, 'outside/secret.ts'), 'needle\n');
    await symlink(
      join(directory, 'outside'),
      join(root, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const search = searchWithGrep(),
      scope = scopeFor(root);
    assert.deepEqual((await search.grep({ pattern: 'needle' }, scope)).files, [
      '.env',
      '.hidden/中文.ts',
    ]);
    assert.deepEqual((await search.grep({ pattern: 'needle', glob: '**/*.ts' }, scope)).files, [
      '.hidden/中文.ts',
    ]);
    const binary = await search.grep(
      { pattern: 'needle', path: 'binary.ts', output_mode: 'content' },
      scope,
    );
    assert.deepEqual(binary.entries, []);
    assert.equal(binary.observedMatches, 0);
    assert.equal((await search.grep({ pattern: 'not_present' }, scope)).scanComplete, true);
  }));

test('Grep modes preserve Unicode, line numbers, context and pagination; invalid regex is explicit', async () =>
  fixture(async ({ root }) => {
    await writeFile(
      join(root, '中文.ts'),
      'before\r\nNeedle 中文😀\r\nafter\r\nneedle needle\r\nend\r\n',
    );
    const search = searchWithGrep(),
      scope = scopeFor(root);
    const content = await search.grep(
      { pattern: 'needle', '-i': true, output_mode: 'content', context: 1 },
      scope,
    );
    assert.deepEqual(
      content.entries.map(({ lineNumber, isContext }) => [lineNumber, isContext]),
      [
        [1, true],
        [2, false],
        [3, true],
        [4, false],
        [5, true],
      ],
    );
    assert.equal(content.entries[1].text, 'Needle 中文😀');
    const count = await search.grep({ pattern: 'needle', '-i': true, output_mode: 'count' }, scope);
    assert.deepEqual(count.entries, [{ path: '中文.ts', count: 2 }]);
    const page = await search.grep(
      { pattern: 'needle', '-i': true, output_mode: 'content', offset: 1, head_limit: 1 },
      scope,
    );
    assert.equal(page.entries[0].lineNumber, 4);
    assert.equal(page.scanComplete, true);
    assert.equal(page.truncated, false);
    const first = await search.grep(
      { pattern: 'needle', '-i': true, output_mode: 'content', head_limit: 1 },
      scope,
    );
    assert.equal(first.entries.length, 1);
    assert.equal(first.truncated, true);
    const exact = await search.grep(
      { pattern: 'needle', path: '中文.ts', output_mode: 'content' },
      scope,
    );
    assert.equal(exact.entries[0].lineNumber, 4);
    await assert.rejects(
      search.grep({ pattern: '(' }, scope),
      (e: { code: string }) => e.code === 'search-invalid-pattern',
    );
    await assert.rejects(
      search.grep({ pattern: '(?=needle)' }, scope),
      (e: { code: string }) => e.code === 'search-invalid-pattern',
    );
  }));

test('Grep enforces result/byte limits and waits for cancellation/timeout cleanup', async () =>
  fixture(async ({ root }) => {
    await writeFile(join(root, 'a.ts'), 'needle ' + 'x'.repeat(25_000) + '\n');
    const scope = scopeFor(root),
      search = searchWithGrep();
    const long = await search.grep({ pattern: 'needle', output_mode: 'content' }, scope);
    assert.equal(long.truncated, true);
    assert.equal(long.truncationReason, 'byte-limit');
    assert.ok(Buffer.byteLength(JSON.stringify(long)) <= SEARCH_MAX_RESULT_BYTES);
    await writeFile(join(root, 'a.ts'), 'a'.repeat(16 * 1024 * 1024));
    const cancel = new AbortController();
    const started = performance.now();
    const pending = search.grep(
      { pattern: '^(a+)+$', output_mode: 'content' },
      { ...scope, signal: cancel.signal },
    );
    setTimeout(() => cancel.abort(), 10);
    await assert.rejects(pending, (e: { code: string }) => e.code === 'search-cancelled');
    assert.ok(
      performance.now() - started < 1000,
      'cancelled native process must close within one second',
    );
    await assert.rejects(
      searchWithGrep({ timeoutMs: 0 }).grep({ pattern: 'needle' }, scope),
      (e: { code: string }) => e.code === 'search-timeout',
    );
    await assert.rejects(
      searchWithGrep({ grepBinary: async () => join(root, 'missing.exe') }).grep(
        { pattern: 'needle' },
        scope,
      ),
      (e: { code: string }) => e.code === 'search-engine-unavailable',
    );
    await writeFile(join(root, 'a.ts'), 'needle\n');
    assert.deepEqual((await search.grep({ pattern: 'needle' }, scope)).files, ['a.ts']);
  }));

test('Grep result persistence/approval matches Glob and never creates a Read snapshot', async () =>
  fixture(async (context) => {
    await writeFile(join(context.root, 'a.ts'), 'needle\n');
    const search = searchWithGrep();
    for (const mode of ['request', 'auto', 'full'] as const) {
      const result = await exerciseRun(context, {
        name: 'Grep',
        input: { pattern: 'needle' },
        mode,
        search,
      });
      assert.equal(result.prompts, 0);
      assert.deepEqual(result.saved.result.files, ['a.ts']);
    }
    const outside = join(context.directory, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'a.ts'), 'needle\n');
    for (const path of [outside, join(outside, 'a.ts')])
      for (const approved of [false, true]) {
        const result = await exerciseRun(context, {
          name: 'Grep',
          input: { pattern: 'needle', path },
          approved,
          search,
        });
        assert.equal(result.prompts, 1);
        if (approved) assert.deepEqual(result.saved.result.files, [join(outside, 'a.ts')]);
      }
  }));

test('Grep excluded long lines do not consume the selected file output budget', async () =>
  fixture(async ({ root }) => {
    await writeFile(join(root, 'a.log'), 'needle ' + 'x'.repeat(1024 * 1024) + '\n');
    await writeFile(join(root, 'b.ts'), 'needle\n');
    const result = await searchWithGrep().grep(
      { pattern: 'needle', glob: '*.ts', output_mode: 'content' },
      scopeFor(root),
    );
    assert.equal(result.truncated, false);
    assert.deepEqual(
      result.entries.map((entry) => entry.path),
      ['b.ts'],
    );
  }));
test('Bundled Grep resolves ASAR-external resources and rejects missing or modified engines', async () =>
  fixture(async ({ directory }) => {
    const actual = join(directory, 'app.asar.unpacked', 'search-resources');
    const requested = join(directory, 'app.asar', 'search-resources');
    const name = process.platform === 'win32' ? 'rg.exe' : 'rg';
    const file = join(actual, name);
    await mkdir(actual, { recursive: true });
    await assert.rejects(
      createRipgrepResolver(requested)(),
      (e: { code: string }) => e.code === 'search-engine-unavailable',
    );
    const source = await createRipgrepResolver()();
    await copyFile(source, file);
    const manifest = {
      version: '1.18.0',
      platform: process.platform,
      arch: process.arch,
      sha256: createHash('sha256')
        .update(await readFile(file))
        .digest('hex'),
    };
    await writeFile(join(actual, 'manifest.json'), JSON.stringify(manifest));
    assert.equal(await createRipgrepResolver(requested)(), file);
    await writeFile(
      join(actual, 'manifest.json'),
      JSON.stringify({ ...manifest, arch: 'unsupported' }),
    );
    await assert.rejects(
      createRipgrepResolver(requested)(),
      (e: { code: string }) => e.code === 'search-engine-unavailable',
    );
    await writeFile(join(actual, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(file, 'corrupt engine');
    await assert.rejects(
      createRipgrepResolver(requested)(),
      (e: { code: string }) => e.code === 'search-engine-unavailable',
    );
  }));
// Exercise successive real tool calls in one session, including run-scoped approvals.
type WorkflowCall = { name: string; input: unknown };
type WorkflowRunOptions = {
  decision?: (approval: ToolApproval) => boolean | 'cancel';
  mode?: PermissionMode;
};
type WorkflowRunResult = {
  started: RunRecord;
  terminal: TerminalRunEvent;
  approvals: ToolApproval[];
  executions: (ToolExecution | null)[];
  modelMessages: ModelMessage[][];
};
type WorkflowRun = (
  calls: WorkflowCall[],
  options?: WorkflowRunOptions,
) => Promise<WorkflowRunResult>;
async function withSearchWorkflow(
  { directory, root }: FixtureContext,
  action: (context: {
    run: WorkflowRun;
    store: AsyncStore;
    permissions: ToolPermissions;
  }) => Promise<void>,
  { search = searchWithGrep() }: { search?: FileSearch } = {},
) {
  const database = await openDatabase({
    databasePath: join(directory, 'workflow.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  // fixture 仓储把数据库的同步方法包成异步转发，键与签名同数据库仓储一一对应。
  const store = Object.fromEntries(
    Object.entries(database.store)
      .filter(([, value]) => typeof value === 'function')
      .map(([key, value]) => [
        key,
        async (...args: unknown[]) => (value as (...a: unknown[]) => unknown)(...args),
      ]),
  ) as unknown as AsyncStore;
  let controller: RunController | undefined;
  try {
    await store.createSession({ sessionId: 'session', title: '搜索权限回归' });
    await store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: root });
    const permissions = createToolPermissions(store, createWorkspacePaths()),
      files = createFileMutationStore();
    const run: WorkflowRun = async (calls, { decision = () => true, mode = 'auto' } = {}) => {
      await store.setPermission({ sessionId: 'session', mode });
      const finished = Promise.withResolvers<TerminalRunEvent>(),
        approvals: ToolApproval[] = [];
      // 每次模型调用都会推入一整份消息数组，因此是二维数组。
      const modelMessages: ModelMessage[][] = [];
      controller = createRunController({
        store,
        tools: {
          store,
          definitions: [
            createReadTool(createFileReader()),
            createGlobTool(search),
            createGrepTool(search),
            createEditTool(files),
            createWriteTool(files),
          ],
          release: permissions.release,
          authorize: (run, record, signal, pending) =>
            permissions.authorize(run, record, signal, async () => {
              await pending();
              const [approval] = await store.listApprovals('session');
              approvals.push(approval);
              const answer = await decision(approval);
              if (answer === 'cancel') controller.cancel(run.runId);
              else
                await permissions.decide({
                  approvalId: approval.request.approvalId,
                  approved: answer,
                });
            }),
        },
        emit: (event) => {
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            finished.resolve(event);
        },
      });
      let step = 0;
      const started = await controller.start({
        sessionId: 'session',
        requestKey: crypto.randomUUID(),
        content: 'search regression',
        modelRef: 'test',
        workspaceRoot: root,
        permissionMode: mode,
        loadHistory: async () => [],
        model: {
          toolsSupported: true,
          // 事件字面量在 yield 位置会被拓宽成 string，标注生成器返回类型以保留契约判别；
          // structuredClone 返回全新可变副本，仅把 readonly 收窄回可变数组。
          async *stream({ messages }): AsyncGenerator<ModelEvent> {
            modelMessages.push(structuredClone(messages) as ModelMessage[]);
            const call = calls[step++];
            if (!call) {
              yield { type: 'text-delta', delta: 'done' };
              yield { type: 'finish' };
              return;
            }
            const id = `call-${step}`;
            yield { type: 'tool-input-start', id, name: call.name };
            yield { type: 'tool-input-delta', id, delta: JSON.stringify(call.input) };
            yield { type: 'tool-input-end', id };
            yield { type: 'tool-call', id, name: call.name, input: call.input };
            yield { type: 'finish', toolCalls: true };
          },
        },
      });
      const terminal = await finished.promise;
      const message = await store.getMessage(started.outputMessageId);
      const executions = await Promise.all(
        message.parts
          .filter((part) => part.tool)
          .map((part) => store.getToolExecution(part.tool.executionId)),
      );
      await controller.dispose();
      controller = undefined;
      return { started, terminal, approvals, executions, modelMessages };
    };
    await action({ run, store, permissions });
  } finally {
    await controller?.dispose();
    database.close();
  }
}

test('单文件读取授权供 Grep 复用，但不授权相邻文件或后续运行', { timeout: 10_000 }, async () =>
  fixture((context) =>
    withSearchWorkflow(context, async ({ run }) => {
      const outside = join(context.directory, 'outside');
      await mkdir(outside);
      const a = join(outside, 'a.ts'),
        b = join(outside, 'b.ts');
      await writeFile(a, 'needle\n');
      await writeFile(b, 'needle\n');
      const first = await run(
        [
          { name: 'Read', input: { file_path: a } },
          { name: 'Grep', input: { pattern: 'needle', path: a } },
          { name: 'Grep', input: { pattern: 'needle', path: b } },
        ],
        { decision: (approval) => approval.path === a },
      );
      assert.equal(first.terminal.status, 'completed');
      assert.deepEqual(
        first.approvals.map((item) => [item.toolName, item.path, item.kind]),
        [
          ['Read', a, 'file'],
          ['Grep', b, 'file'],
        ],
      );
      assert.deepEqual(
        first.executions.map((item) => item.status),
        ['succeeded', 'succeeded', 'failed'],
      );
      assert.equal(first.executions[2].errorCode, 'search-approval-denied');
      assert.deepEqual((first.executions[1].result as GrepResult).files, [a]);
      const next = await run([{ name: 'Grep', input: { pattern: 'needle', path: a } }], {
        decision: () => false,
      });
      assert.equal(next.approvals.length, 1);
      assert.equal(next.executions[0].errorCode, 'search-approval-denied');
    }),
  ),
);

test('目录搜索只读授权覆盖子目录，不授权同前缀目录或文件修改', { timeout: 10_000 }, async () =>
  fixture((context) =>
    withSearchWorkflow(context, async ({ run }) => {
      const outside = join(context.directory, 'outside'),
        sibling = join(context.directory, 'outside-other');
      await mkdir(join(outside, 'nested'), { recursive: true });
      await mkdir(sibling);
      const target = join(outside, 'nested', 'a.ts'),
        created = join(outside, 'new.ts');
      await writeFile(target, 'needle\n');
      await writeFile(join(sibling, 'secret.ts'), 'needle\n');
      const result = await run(
        [
          { name: 'Glob', input: { pattern: '**/*.ts', path: outside } },
          { name: 'Grep', input: { pattern: 'needle', path: join(outside, 'nested') } },
          { name: 'Read', input: { file_path: target } },
          {
            name: 'Edit',
            input: { file_path: target, old_string: 'needle', new_string: 'changed' },
          },
          { name: 'Write', input: { file_path: created, content: 'changed' } },
          { name: 'Glob', input: { pattern: '**/*', path: sibling } },
        ],
        { decision: (approval) => approval.toolName === 'Glob' && approval.path === outside },
      );
      assert.equal(result.terminal.status, 'completed');
      assert.deepEqual(
        result.approvals.map((item) => [item.toolName, item.accessMode]),
        [
          ['Glob', 'read'],
          ['Edit', 'write'],
          ['Write', 'write'],
          ['Glob', 'read'],
        ],
      );
      assert.deepEqual(
        result.executions.map((item) => item.status),
        ['succeeded', 'succeeded', 'succeeded', 'failed', 'failed', 'failed'],
      );
      assert.equal(await readFile(target, 'utf8'), 'needle\n');
      await assert.rejects(readFile(created), { code: 'ENOENT' });
      assert.equal(result.executions.at(-1).errorCode, 'search-approval-denied');
    }),
  ),
);

for (const name of ['Glob', 'Grep'])
  test(`${name} 等待外部审批时取消：不执行、审批失效且不继续模型`, { timeout: 10_000 }, async () =>
    fixture(async (context) => {
      const outside = join(context.directory, 'outside');
      await mkdir(outside);
      await writeFile(join(outside, 'a.ts'), 'needle\n');
      let searches = 0;
      const actual = searchWithGrep();
      // 只包裹 glob/grep 以统计调用次数。
      const search: FileSearch = {
        glob(input: GlobInput, scope: FileSearchScope) {
          searches++;
          return actual.glob(input, scope);
        },
        grep(input: GrepInput, scope: FileSearchScope) {
          searches++;
          return actual.grep(input, scope);
        },
      };
      await withSearchWorkflow(
        context,
        async ({ run, store, permissions }) => {
          const result = await run(
            [{ name, input: { pattern: name === 'Glob' ? '**/*' : 'needle', path: outside } }],
            { decision: () => 'cancel' },
          );
          assert.equal(result.terminal.status, 'cancelled');
          assert.equal(searches, 0);
          assert.equal(result.executions[0].status, 'cancelled');
          assert.equal(result.executions[0].errorCode, 'search-cancelled');
          assert.equal(result.modelMessages.length, 1);
          const approval = await store.getApproval(result.approvals[0].request.approvalId);
          assert.equal(approval.status, 'expired');
          await assert.rejects(
            permissions.decide({ approvalId: approval.request.approvalId, approved: true }),
            (error: { code: string }) => error.code === 'approval-expired',
          );
        },
        { search },
      );
    }),
  );

for (const name of ['Glob', 'Grep'])
  test(`${name} 搜索成功也不能代替 Edit/Write 需要的完整 Read`, { timeout: 10_000 }, async () =>
    fixture((context) =>
      withSearchWorkflow(context, async ({ run, store }) => {
        const target = join(context.root, 'a.ts');
        await writeFile(target, 'needle\nsecond\n');
        const result = await run([
          {
            name,
            input:
              name === 'Glob' ? { pattern: '*.ts' } : { pattern: 'needle', output_mode: 'content' },
          },
          {
            name: 'Edit',
            input: { file_path: 'a.ts', old_string: 'needle', new_string: 'changed' },
          },
          { name: 'Write', input: { file_path: 'a.ts', content: 'changed' } },
        ]);
        assert.equal(result.terminal.status, 'completed');
        assert.equal(result.approvals.length, 0);
        assert.deepEqual(
          result.executions.map((item) => item.status),
          ['succeeded', 'failed', 'failed'],
        );
        assert.deepEqual(
          result.executions.slice(1).map((item) => item.errorCode),
          ['file-read-required', 'file-read-required'],
        );
        assert.equal(
          await store.getLatestReadSnapshot({ sessionId: 'session', filePath: target }),
          null,
        );
        assert.equal(await readFile(target, 'utf8'), 'needle\nsecond\n');
        assert.ok(JSON.stringify(result.modelMessages.at(-1)).includes('file-read-required'));
      }),
    ),
  );
test('Grep 跨文件分页不漏行或重复，上下文与三种输出模式均保持顺序', async () =>
  fixture(async ({ root }) => {
    for (const name of ['a.ts', 'b.ts', '中文.ts'])
      await writeFile(
        join(root, name),
        `before\nneedle ${name}\nbridge\nneedle needle ${name}\nafter\n`,
      );
    const search = searchWithGrep(),
      scope = scopeFor(root);
    for (const mode of ['files_with_matches', 'count', 'content'] as const) {
      const input = {
        pattern: 'needle',
        output_mode: mode,
        ...(mode === 'content' ? { context: 1 } : {}),
      };
      const full = await search.grep({ ...input, head_limit: 250 }, scope);
      const rows = mode === 'files_with_matches' ? full.files : full.entries;
      const pageSize = mode === 'content' ? 4 : 1,
        actual = [];
      for (let offset = 0; offset < rows.length; offset += pageSize) {
        const page = await search.grep({ ...input, head_limit: pageSize, offset }, scope);
        const pageRows = mode === 'files_with_matches' ? page.files : page.entries;
        actual.push(...pageRows);
        assert.equal(page.appliedOffset, offset);
        assert.equal(page.appliedLimit, pageSize);
        assert.equal(page.truncated, offset + pageSize < rows.length);
        if (page.truncated) assert.equal(page.truncationReason, 'result-limit');
      }
      assert.deepEqual(actual, rows, mode);
      const empty = await search.grep({ ...input, offset: 10_000 }, scope);
      assert.deepEqual(empty.files, []);
      assert.deepEqual(empty.entries, []);
      assert.equal(empty.scanComplete, true);
      assert.equal(empty.truncated, false);
      if (mode === 'count')
        assert.deepEqual(
          rows.map((row) => row.count),
          [2, 2, 2],
        );
    }
  }));

test('Glob 同时间按路径排序，反斜杠模式与所有 VCS 目录过滤保持一致', async () =>
  fixture(async ({ root }) => {
    await mkdir(join(root, 'src'));
    await mkdir(join(root, 'src', '.hidden'));
    const paths = ['src/a.ts', 'src/z.ts', 'src/中文.ts', 'src/.hidden/a.ts'];
    for (const path of paths) {
      await writeFile(join(root, path), 'needle\n');
      await utimes(join(root, path), 1000, 1000);
    }
    for (const vcs of ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']) {
      await mkdir(join(root, vcs));
      await writeFile(join(root, vcs, 'secret.ts'), 'needle\n');
    }
    const scope = scopeFor(root),
      search = searchWithGrep();
    const result = await search.glob({ pattern: 'src\\**\\*.ts' }, scope);
    assert.deepEqual(result.files, [...paths].sort());
    assert.deepEqual(
      new Set((await search.grep({ pattern: 'needle', glob: '**/*' }, scope)).files),
      new Set(paths),
    );
  }));

test('Grep 把短横线查询当作正则参数，转义与多字节内容不改变路径和行号', async () =>
  fixture(async ({ root }) => {
    const path = '中文 空格.ts';
    await writeFile(join(root, path), '--files\n[needle] 中文😀\n');
    const search = searchWithGrep(),
      scope = scopeFor(root);
    assert.deepEqual((await search.grep({ pattern: '--files' }, scope)).files, [path]);
    const result = await search.grep({ pattern: '\\[needle\\]', output_mode: 'content' }, scope);
    assert.deepEqual(result.entries, [
      { path, lineNumber: 2, text: '[needle] 中文😀', isContext: false },
    ]);
  }));

test('Grep 超大原始事件与 UTF-8 非法字节不会伪报完整结果', async () =>
  fixture(async ({ root }) => {
    const search = searchWithGrep(),
      scope = scopeFor(root);
    await writeFile(join(root, 'long.ts'), 'needle ' + 'x'.repeat(300 * 1024) + '\n');
    const long = await search.grep(
      { pattern: 'needle', path: 'long.ts', output_mode: 'content' },
      scope,
    );
    assert.equal(long.scanComplete, false);
    assert.equal(long.truncated, true);
    assert.equal(long.truncationReason, 'byte-limit');
    assert.ok(Buffer.byteLength(JSON.stringify(long)) <= SEARCH_MAX_RESULT_BYTES);
    await writeFile(
      join(root, 'invalid.ts'),
      Buffer.concat([Buffer.from('needle '), Buffer.from([0xff]), Buffer.from('\n')]),
    );
    await assert.rejects(
      search.grep({ pattern: 'needle', path: 'invalid.ts', output_mode: 'content' }, scope),
      (error: { code: string }) => error.code === 'search-unsupported-encoding',
    );
  }));

test('截断搜索结果及摘要在数据库重启和界面重建后保留', async () =>
  fixture(async (context) => {
    for (let index = 0; index < 105; index++)
      await writeFile(join(context.root, `${String(index).padStart(3, '0')}.ts`), 'needle\n');
    const glob = await exerciseRun(context);
    assert.equal(glob.saved.result.scanComplete, true);
    assert.equal(glob.saved.result.truncationReason, 'result-limit');
    const grep = await exerciseRun(context, {
      name: 'Grep',
      input: { pattern: 'needle', output_mode: 'content', head_limit: 2 },
      search: searchWithGrep(),
    });
    assert.equal(grep.saved.result.scanComplete, false);
    assert.equal(grep.saved.result.truncationReason, 'result-limit');
    assert.equal((grep.saved.result as GrepResult).entries.length, 2);
  }));
