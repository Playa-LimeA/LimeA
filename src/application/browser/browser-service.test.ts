import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createDatabaseClient } from '../../infrastructure/database/client.ts';
import { createBrowserService } from './browser-service.ts';
import type { BrowserStore } from '../ports/browser-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import {
  BrowserError,
  browserToolSchemas,
  browserSettingsSchema,
  DEFAULT_BROWSER_SETTINGS,
  type BrowserHostPort,
  type BrowserHostRequest,
  type BrowserPage,
} from '../../shared/contracts/browser.ts';
import { dispatchTool } from '../../harness/tools/dispatcher.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import { createImageService } from '../images/image-service.ts';
import { createImageFiles } from '../../infrastructure/filesystem/image-files.ts';
import { modelVisibleToolResult } from '../../shared/contracts/tools/tool.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ModelMessage } from 'ai';
import sharp from 'sharp';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

test('browser runtime notices reflect host ownership and remain separate from stable tool definitions', async () => {
  let control: import('../../shared/contracts/browser.ts').BrowserHostReply['control'] = {
    state: 'not-acquired',
  };
  const calls: BrowserHostRequest[] = [];
  let fail = false;
  const service = createBrowserService({
    store: {} as BrowserStore & Pick<ConversationStore, 'getSession'>,
    host: {
      async request(input) {
        calls.push(input);
        if (fail) throw Error('unavailable');
        return { control };
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const definitions = JSON.stringify(service.tools.map((tool) => tool.description));
  const run = { sessionId: 'A', runId: 'first' };
  assert.match(
    String((await service.modelContext(run))[0]!.content),
    /no browser control.*BrowserControl select/,
  );
  control = { state: 'owned', pageId: 'page' };
  assert.match(String((await service.modelContext(run))[0]!.content), /owns pageId="page"/);
  control = { state: 'revoked' };
  assert.match(String((await service.modelContext(run))[0]!.content), /do not select\/start again/);
  control = { state: 'not-acquired' };
  assert.match(
    String((await service.modelContext({ ...run, runId: 'second' }))[0]!.content),
    /no browser control/,
  );
  fail = true;
  assert.match(String((await service.modelContext(run))[0]!.content), /unavailable/);
  assert.ok(calls.every((call) => call.action === 'control-state'));
  assert.equal(JSON.stringify(service.tools.map((tool) => tool.description)), definitions);
});
test('browser sensitive settings are read for each action independently of full access and cannot be supplied by the model', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-sensitive-settings-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  db.store.createSession({ sessionId: 'A', title: 'A' });
  db.store.getBrowserProfile('A');
  db.store.saveBrowserPage({
    sessionId: 'A',
    pageId: 'page',
    profileId: 'shared',
    status: 'live',
    url: 'about:blank',
    title: '',
  });
  const calls: Extract<BrowserHostRequest, { action: 'execute' }>[] = [];
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input) {
        if (input.action === 'execute') calls.push(input);
        return {};
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const tool = service.tools.find((tool) => tool.name === 'BrowserAct')!;
  const input = {
    pageId: 'page',
    action: 'fill',
    observationId: 'snapshot',
    ref: 'e1',
    text: 'fixture-value',
  };
  const scope = {
    sessionId: 'A',
    runId: 'run',
    executionId: 'execution',
    workspaceRoot: directory,
    signal: new AbortController().signal,
    browserInteractive: true,
  };
  await tool.execute(input, { ...scope, fullAccess: true });
  assert.deepEqual(calls.at(-1)?.sensitiveActions, DEFAULT_BROWSER_SETTINGS.sensitiveActions);
  const settings = {
    ...DEFAULT_BROWSER_SETTINGS,
    sensitiveActions: { passwords: true, verificationCodes: true, payments: false },
  };
  await service.request({ action: 'save-settings', settings });
  await tool.execute(input, scope);
  assert.equal(calls.at(-1)?.full, false);
  assert.deepEqual(calls.at(-1)?.sensitiveActions, settings.sensitiveActions);
  await service.request({ action: 'save-settings', settings: DEFAULT_BROWSER_SETTINGS });
  await tool.execute(input, { ...scope, fullAccess: true });
  assert.deepEqual(calls.at(-1)?.sensitiveActions, DEFAULT_BROWSER_SETTINGS.sensitiveActions);
  await assert.rejects(
    async () => tool.execute({ ...input, sensitiveActions: settings.sensitiveActions }, scope),
    /Unrecognized key/,
  );
  assert.equal(calls.length, 3);
});

test('仅用户空面板和新标签打开 Bing，助手创建、接管和恢复互不干扰', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-home-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (const sessionId of ['A', 'B']) db.store.createSession({ sessionId, title: sessionId });
  const calls: BrowserHostRequest[] = [];
  let controlled = '';
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input) {
        calls.push(input);
        if (input.action === 'state' && controlled)
          return {
            states: [{ pageId: controlled, controlled: true, loading: false, zoomPercent: 100 }],
          };
        if (input.action === 'open') {
          const page = db.store
            .listBrowserPages(input.sessionId)
            .find((p) => p.pageId === input.pageId)!;
          return { page: { ...page, status: 'live', url: input.url } };
        }
        return {};
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const initial = { action: 'create', sessionId: 'A', home: 'if-empty' };
  await Promise.all([service.request(initial), service.request(initial)]);
  const [home] = db.store.listBrowserPages('A');
  assert.equal(home?.url, 'https://www.bing.com/');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['create', 'open'],
  );
  assert.deepEqual(calls[1], {
    action: 'open',
    sessionId: 'A',
    pageId: home!.pageId,
    url: 'https://www.bing.com/',
    origins: ['https://www.bing.com'],
    full: false,
    manual: true,
  });

  const scope = {
    sessionId: 'B',
    runId: 'run-B',
    executionId: randomUUID(),
    workspaceRoot: directory,
    signal: new AbortController().signal,
  };
  const tool = (name: string) => service.tools.find((entry) => entry.name === name)!;
  calls.length = 0;
  await tool('BrowserControl').execute({ action: 'start' }, scope);
  const assistant = db.store.listBrowserPages('B')[0]!;
  controlled = assistant.pageId;
  await service.request({ ...initial, sessionId: 'B' });
  assert.equal(assistant.url, 'about:blank');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['create', 'execute'],
  );
  assert.equal(
    browserToolSchemas.BrowserTabs.safeParse({ action: 'create', home: 'new-tab' }).success,
    false,
  );
  await tool('BrowserTabs').execute({ action: 'create', url: 'https://example.test/' }, scope);
  assert.deepEqual(
    calls.filter((c) => c.action === 'open').map((c) => c.url),
    ['https://example.test/'],
  );

  const tab = await service.request({ ...initial, sessionId: 'B', home: 'new-tab' });
  const userPage = tab.pages!.at(-1)!;
  assert.equal(userPage.url, 'https://www.bing.com/');
  const navigation = {
    action: 'navigate',
    sessionId: 'B',
    url: 'https://www.bing.com/search?q=test',
  };
  await service.request({ ...navigation, pageId: userPage.pageId });
  await assert.rejects(
    service.request({ ...navigation, pageId: controlled }),
    /browser-control-busy/,
  );
  assert.deepEqual(db.store.listBrowserPages('B')[0], assistant);
  assert.ok(!calls.some((c) => c.action === 'revoke'));
  calls.length = 0;
  await service.initialize();
  await service.request(initial);
  assert.equal(db.store.listBrowserPages('A')[0]?.status, 'suspended');
  assert.deepEqual(calls, []);
});

test('manual stop interrupts a queued agent operation before waiting for its completion', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-stop-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  db.store.createSession({ sessionId: 'A', title: 'A' });
  db.store.getBrowserProfile('A');
  const current: BrowserPage = {
    sessionId: 'A',
    pageId: 'page',
    profileId: 'shared',
    status: 'live',
    url: 'about:blank',
    title: '',
  };
  db.store.saveBrowserPage(current);
  const entered = Promise.withResolvers<void>();
  const interrupted = Promise.withResolvers<never>();
  const calls: string[] = [];
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input) {
        calls.push(input.action);
        if (input.action === 'execute') {
          entered.resolve();
          return interrupted.promise;
        }
        if (input.action === 'revoke') {
          assert.equal(input.ifControllingPageId, 'page');
          interrupted.reject(new BrowserError('browser-control-revoked'));
        }
        if (input.action === 'stop') {
          assert.equal(db.store.listBrowserPages('A')[0]?.status, 'unknown');
          return { page: current };
        }
        return {};
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const running = service.tools
    .find((tool) => tool.name === 'BrowserWait')!
    .execute(
      { pageId: 'page', condition: 'loaded' },
      {
        sessionId: 'A',
        runId: 'run',
        executionId: 'execution',
        workspaceRoot: directory,
        signal: new AbortController().signal,
      },
    );
  const rejected = assert.rejects(running, /browser-control-revoked/);
  await entered.promise;
  await service.request({ action: 'stop', sessionId: 'A', pageId: 'page' });
  await rejected;
  assert.deepEqual(calls, ['execute', 'revoke', 'state', 'stop', 'state']);
  assert.equal(db.store.listBrowserPages('A')[0]?.status, 'live');
});

test('page zoom keeps existing control and returns the live page state without saving it', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-zoom-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  db.store.createSession({ sessionId: 'A', title: 'A' });
  db.store.getBrowserProfile('A');
  const savedPage: BrowserPage = {
    sessionId: 'A',
    pageId: 'page',
    profileId: 'shared',
    status: 'live',
    url: 'https://example.com/',
    title: 'Example',
  };
  db.store.saveBrowserPage(savedPage);
  const request = { action: 'zoom', sessionId: 'A', pageId: 'page', zoomPercent: 67 } as const;
  const calls: BrowserHostRequest[] = [];
  const states = [{ pageId: 'page', controlled: false, loading: false, zoomPercent: 67 }];
  let controlled = true;
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input) {
        calls.push(input);
        if (input.action === 'zoom' && controlled) throw new BrowserError('browser-control-busy');
        return { states };
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });

  await assert.rejects(service.request(request), /browser-control-busy/);
  controlled = false;
  assert.deepEqual(await service.request(request), { states });
  assert.deepEqual(calls, [request, request]);
  assert.deepEqual(db.store.listBrowserPages('A'), [savedPage]);
});

test('popup creates a durable same-session page before host consumption; expired tickets leave no open tab', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-popup-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  db.store.createSession({ sessionId: 'A', title: 'A' });
  db.store.saveBrowserSettings({ ...DEFAULT_BROWSER_SETTINGS, isolateSessions: true });
  const profile = db.store.getBrowserProfile('A');
  const source: BrowserPage = {
    sessionId: 'A',
    pageId: 'source',
    profileId: profile.profileId,
    status: 'live',
    url: 'https://example.com',
    title: '',
  };
  db.store.saveBrowserPage(source);
  let expired = false;
  let uncertain = false;
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input) {
        assert.equal(input.action, 'popup');
        if (input.action !== 'popup') throw Error('unexpected request');
        assert.equal(input.page.profileId, source.profileId);
        assert.deepEqual(
          db.store.listBrowserPages('A').find((page) => page.pageId === input.page.pageId),
          input.page,
        );
        assert.equal(input.page.status, 'unknown');
        if (uncertain) throw new BrowserError('browser-transport-timeout', true);
        if (expired) throw new BrowserError('browser-popup-expired');
        return { page: { ...input.page, status: 'live' as const } };
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const popup = {
    sessionId: 'A',
    sourcePageId: 'source',
    token: 'host-ticket',
    url: 'https://example.com/child',
  };
  await service.popup(popup);
  assert.equal(db.store.listBrowserPages('A').length, 2);
  expired = true;
  await assert.rejects(service.popup(popup), /browser-popup-expired/);
  assert.equal(db.store.listBrowserPages('A').length, 2);
  await assert.rejects(
    service.popup({ ...popup, sourcePageId: 'missing' }),
    /browser-owner-mismatch/,
  );
  uncertain = true;
  await assert.rejects(service.popup(popup), /browser-transport-timeout/);
  assert.equal(db.store.listBrowserPages('A').at(-1)?.status, 'unknown');
});

test('tool create, reopen and close carry the run and cancellation signal; manual UI requests do not', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-run-context-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  db.store.createSession({ sessionId: 'A', title: 'A' });
  const abort = new AbortController();
  const scope = {
    sessionId: 'A',
    runId: 'run-A',
    executionId: 'execution',
    workspaceRoot: directory,
    signal: abort.signal,
  };
  const calls: BrowserHostRequest[] = [];
  let manual = false;
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input, signal) {
        calls.push(input);
        assert.equal('runId' in input ? input.runId : undefined, manual ? undefined : 'run-A');
        assert.equal(signal, manual ? undefined : abort.signal);
        return {};
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const tool = (name: string) => service.tools.find((t) => t.name === name)!;
  await tool('BrowserControl').execute({ action: 'start' }, scope);
  const first = db.store.listBrowserPages('A')[0]!;
  db.store.saveBrowserPage({ ...first, status: 'suspended' });
  await tool('BrowserRead').execute({ pageId: first.pageId }, scope);
  await tool('BrowserTabs').execute({ action: 'create' }, scope);
  const second = db.store.listBrowserPages('A').find((p) => p.pageId !== first.pageId)!;
  await tool('BrowserTabs').execute({ action: 'close', pageId: second.pageId }, scope);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['create', 'execute', 'create', 'execute', 'create', 'close'],
  );
  manual = true;
  await service.request({ action: 'create', sessionId: 'A' });
  const count = calls.length;
  abort.abort();
  await assert.rejects(tool('BrowserTabs').execute({ action: 'create' }, scope), {
    name: 'AbortError',
  });
  assert.equal(calls.length, count);
});

test('浏览器能力跟随模式配置：学习模式可用，未开放模式的会话被拒绝', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-mode-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  db.store.createSession({ sessionId: 'LEARN', title: '学习', conversationMode: 'learn' });
  db.store.createSession({ sessionId: 'CHAT', title: '聊天', conversationMode: 'chat' });
  const calls: BrowserHostRequest[] = [];
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input) {
        calls.push(input);
        return {};
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const tool = (name: string) => service.tools.find((t) => t.name === name)!;
  const scope = (sessionId: string) => ({
    sessionId,
    runId: `run-${sessionId}`,
    executionId: 'execution',
    workspaceRoot: directory,
    signal: new AbortController().signal,
  });
  await tool('BrowserControl').execute({ action: 'start' }, scope('LEARN'));
  assert.ok(calls.length > 0, '学习模式应能驱动浏览器宿主');
  await assert.rejects(
    tool('BrowserControl').execute({ action: 'start' }, scope('CHAT')),
    /browser-session-unavailable/,
  );
});

test('host events cannot resurrect closed pages or update a different owner through the database worker', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-event-race-'));
  const databasePath = join(directory, 'limea.sqlite');
  const db = createDatabaseClient({
    workerPath: resolve('src/infrastructure/database/worker.ts'),
    databasePath,
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await db.ready;
  await db.store.createSession({ sessionId: 'A', title: 'A' });
  await db.store.getBrowserProfile('A');
  let current: BrowserPage;
  let changed = Promise.resolve();
  const service = createBrowserService({
    store: db.store,
    host: {
      async request(input) {
        // 正式宿主先发 destroyed/changed 通知，再确认 close；两条数据库写路径并发。
        if (input.action === 'close')
          changed = service.changed({ ...current, status: 'suspended' });
        return {};
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  for (let index = 0; index < 30; index++) {
    current = {
      pageId: `page-${index}`,
      sessionId: 'A',
      profileId: 'shared',
      url: 'about:blank',
      title: '',
      status: 'live',
    };
    await db.store.saveBrowserPage(current);
    await service.changed({ ...current, sessionId: 'B', title: 'wrong session' });
    await service.changed({ ...current, profileId: 'wrong profile', title: 'wrong profile' });
    assert.equal((await db.store.listBrowserPages('A'))[0]?.title, '');
    await service.request({ action: 'close', sessionId: 'A', pageId: current.pageId });
    await changed;
    await service.changed({ ...current, status: 'live' });
    assert.deepEqual(await db.store.listBrowserPages('A'), []);
  }
  await service.changed({ ...current!, pageId: 'missing', status: 'live' });
  assert.deepEqual(await db.store.listBrowserPages('A'), []);
});

test('unknown browser action is durable and the same execution is never replayed after restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-unknown-'));
  const databasePath = join(directory, 'limea.sqlite');
  let db = await openDatabase({ databasePath, migrationsDirectory });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  db.store.createSession({ sessionId: 'A', title: 'A' });
  db.store.beginRun({
    sessionId: 'A',
    runId: 'run',
    requestKey: 'request',
    inputMessageId: 'user',
    outputMessageId: 'assistant',
    content: 'Click',
    modelRef: 'test/model',
  });
  await db.store.beginModelStep({ runId: 'run', stepId: 'step', ordinal: 0 });
  const input = {
    pageId: 'page',
    action: 'click' as const,
    observationId: 'observation',
    ref: 'e1',
  };
  const record = await db.store.beginTool({
    name: 'BrowserAct',
    executionId: 'execution',
    runId: 'run',
    stepId: 'step',
    callId: 'call',
    messageId: 'assistant',
    partId: 'part',
    ordinal: 0,
    revision: 1,
    parts: [
      {
        partId: 'part',
        kind: 'tool',
        ordinal: 0,
        text: JSON.stringify(input),
        state: 'complete',
        startedAt: 10,
        endedAt: 11,
        tool: {
          executionId: 'execution',
          stepId: 'step',
          callId: 'call',
          name: 'BrowserAct',
          status: 'input-streaming',
          inputText: JSON.stringify(input),
          startedAt: null,
          finishedAt: null,
        },
      },
    ],
  });
  await db.store.finishModelStep('step');
  let actions = 0;
  const options = {
    record,
    input,
    workspaceRoot: directory,
    signal: new AbortController().signal,
    publish: () => {},
    definition: {
      name: 'BrowserAct' as const,
      description: 'Interrupted action',
      inputSchema: browserToolSchemas.BrowserAct,
      async execute() {
        actions++;
        throw new BrowserError('browser-result-unknown', true);
      },
    },
  };
  const first = await dispatchTool({ ...options, store: db.store as unknown as ToolStore });
  assert.equal(first.status, 'unknown');
  assert.equal(first.errorCode, 'browser-result-unknown');
  assert.equal(
    (await dispatchTool({ ...options, store: db.store as unknown as ToolStore })).status,
    'unknown',
  );
  await db.close();
  db = await openDatabase({ databasePath, migrationsDirectory });
  const saved = await db.store.getToolExecution(record.executionId);
  assert.equal(saved?.status, 'unknown');
  await assert.rejects(
    dispatchTool({
      ...options,
      record: saved!,
      store: db.store as unknown as ToolStore,
    }),
    /conversation-storage-failed/,
  );
  assert.equal((await db.store.getToolExecution(record.executionId))?.status, 'unknown');
  assert.equal(actions, 1);
});

test('browser profiles default to shared, opt in applies to new bindings, page ownership and restart are durable', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-store-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const path = join(directory, 'limea.sqlite');
  let database = await openDatabase({ databasePath: path, migrationsDirectory });
  for (const sessionId of ['A', 'B', 'C', 'D'])
    database.store.createSession({ sessionId, title: sessionId });
  assert.deepEqual(database.store.getBrowserSettings(), DEFAULT_BROWSER_SETTINGS);
  assert.deepEqual(
    browserSettingsSchema.parse({ isolateSessions: false }),
    DEFAULT_BROWSER_SETTINGS,
  );
  assert.equal(database.store.getBrowserProfile('A').profileId, 'shared');
  assert.equal(database.store.getBrowserProfile('B').profileId, 'shared');
  const savedSettings = {
    isolateSessions: true,
    requireHumanAssistance: true,
    sensitiveActions: { passwords: true, verificationCodes: true, payments: false },
  };
  database.store.saveBrowserSettings(savedSettings);
  const c = database.store.getBrowserProfile('C');
  const d = database.store.getBrowserProfile('D');
  assert.notEqual(c.profileId, d.profileId);
  assert.equal(database.store.getBrowserProfile('A').profileId, 'shared');
  const page: BrowserPage = {
    pageId: 'page-A',
    sessionId: 'A',
    profileId: 'shared',
    url: 'https://example.test/form',
    title: 'Form',
    status: 'live',
  };
  database.store.saveBrowserPage(page);
  assert.throws(() => database.store.saveBrowserPage({ ...page, sessionId: 'B' }));
  assert.deepEqual(database.store.listBrowserPages('B'), []);
  database.store.beginBrowserCookieClear();
  await database.close();
  database = await openDatabase({ databasePath: path, migrationsDirectory });
  try {
    assert.equal(database.store.getBrowserProfile('C').profileId, c.profileId);
    assert.deepEqual(database.store.getBrowserSettings(), savedSettings);
    assert.equal(database.store.browserCookieClearPending(), true);
    database.store.recoverBrowserPages();
    assert.deepEqual(database.store.listBrowserPages('A'), [{ ...page, status: 'suspended' }]);
    assert.deepEqual(
      new Set(database.store.listBrowserProfiles()),
      new Set(['shared', c.profileId, d.profileId]),
    );
  } finally {
    await database.close();
  }
});

test('browser service persists create/close intentions, keeps release separate, and never restores navigation implicitly', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-service-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  for (const sessionId of ['A', 'B']) db.store.createSession({ sessionId, title: sessionId });
  const calls: BrowserHostRequest[] = [];
  const host: BrowserHostPort = {
    async request(input) {
      calls.push(input);
      if (input.action === 'create') {
        assert.ok(
          db.store
            .listBrowserPages(input.page.sessionId)
            .some((p) => p.pageId === input.page.pageId),
        );
        return { page: { ...input.page, url: 'about:blank', status: 'live' } };
      }
      if (input.action === 'close')
        assert.equal(
          db.store.listBrowserPages(input.sessionId).find((p) => p.pageId === input.pageId)?.status,
          'unknown',
        );
      return {};
    },
  };
  const store = db.store as unknown as BrowserStore & ConversationStore;
  const service = createBrowserService({
    store,
    host,
    screenshot: async () => {
      throw Error('unused');
    },
  });
  await service.initialize();
  const created = await service.request({ action: 'create', sessionId: 'A' });
  const pageId = created.pages![0]!.pageId;
  await assert.rejects(
    service.request({ action: 'close', sessionId: 'B', pageId }),
    /owner-mismatch/,
  );
  const control = service.tools.find((tool) => tool.name === 'BrowserControl')!;
  await control.execute(
    { action: 'start', pageId },
    {
      sessionId: 'A',
      runId: 'run-A',
      executionId: randomUUID(),
      workspaceRoot: directory,
      signal: new AbortController().signal,
    },
  );
  await control.execute(
    { action: 'release' },
    {
      sessionId: 'A',
      runId: 'run-A',
      executionId: randomUUID(),
      workspaceRoot: directory,
      signal: new AbortController().signal,
    },
  );
  assert.equal(db.store.listBrowserPages('A').length, 1);
  db.store.saveBrowserPage({
    ...created.pages![0]!,
    url: 'https://example.test/submit',
    status: 'live',
  });
  calls.length = 0;
  await service.initialize();
  assert.equal(calls.length, 0, 'recovery must not create live pages or navigate');
  await service.request({ action: 'clear-cookies' });
  assert.equal(db.store.browserCookieClearPending(), false);
  assert.ok(calls.some((c) => c.action === 'clear-cookies' && c.profileIds.includes('shared')));
  await service.request({ action: 'close', sessionId: 'A', pageId });
  assert.deepEqual(db.store.listBrowserPages('A'), []);
});

test('cookie clearing fences queued UI operations before closing profiles', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-clear-queue-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  db.store.createSession({ sessionId: 'A', title: 'A' });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const revoked = Promise.withResolvers<void>();
  let created = 0;
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input) {
        if (input.action === 'create') {
          created++;
          entered.resolve();
          await release.promise;
          return { page: { ...input.page, status: 'live' as const } };
        }
        if (input.action === 'revoke') revoked.resolve();
        if (input.action === 'clear-cookies') assert.equal(created, 1);
        return {};
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const first = service.request({ action: 'create', sessionId: 'A' });
  await entered.promise;
  const queued = assert.rejects(
    service.request({ action: 'create', sessionId: 'A' }),
    /cookie-clear-running/,
  );
  const clear = service.request({ action: 'clear-cookies' });
  await revoked.promise;
  release.resolve();
  await Promise.all([first, queued, clear]);
  assert.equal(created, 1);
  assert.equal(db.store.listBrowserPages('A')[0]?.status, 'suspended');
  assert.equal(db.store.browserCookieClearPending(), false);
});

test('failed cookie clearing remains a durable pending task and initialization retries it before browser use', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-clear-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  let fail = true;
  const service = createBrowserService({
    store: db.store as unknown as BrowserStore & ConversationStore,
    host: {
      async request(input) {
        if (fail && input.action === 'clear-cookies') throw Error('clear failed');
        return {};
      },
    },
    screenshot: async () => {
      throw Error('unused');
    },
  });
  await assert.rejects(service.request({ action: 'clear-cookies' }), /clear failed/);
  assert.equal(db.store.browserCookieClearPending(), true);
  fail = false;
  await service.initialize();
  assert.equal(db.store.browserCookieClearPending(), false);
});

test('browser screenshot stays saved for text models and uses the existing explicit image omission notice', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-browser-image-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const executionId = randomUUID();
  const run = { sessionId: 'A', runId: 'run-A' } as RunRecord;
  const store = {
    getToolExecution: async () => record,
    getRun: async () => run,
    listImageOmissions: async () => [],
    omitImageOccurrences: async () => {},
  };
  const files = createImageFiles(directory);
  const images = createImageService(store, files);
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const result = await images.captureBrowserScreenshot(
    png,
    executionId,
    'page-A',
    new AbortController().signal,
  );
  const record = {
    executionId,
    runId: run.runId,
    callId: 'call-A',
    name: 'BrowserScreenshot',
    status: 'succeeded',
    result,
  } as ToolExecution;
  const history: ModelMessage[] = [
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call-A',
          toolName: 'BrowserScreenshot',
          output: {
            type: 'text',
            value: JSON.stringify(modelVisibleToolResult(result, executionId)),
          },
        },
      ],
    },
  ];
  const text = await images.prepareModelMessages(run, history, new AbortController().signal, false);
  assert.match(JSON.stringify(text), /pixels are NOT present/);
  assert.ok((await files.load(result, new AbortController().signal)).byteLength > 0);
  const visual = await images.prepareModelMessages(
    run,
    history,
    new AbortController().signal,
    true,
  );
  assert.ok(
    visual.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some((part) => part.type === 'file' && part.mediaType.startsWith('image/')),
    ),
  );
  await assert.rejects(
    images.reader.read(
      { image_ref_id: executionId },
      {
        workspaceRoot: directory,
        sessionId: 'B',
        executionId: randomUUID(),
        approvedFile: result.filePath,
        signal: new AbortController().signal,
      },
    ),
    /image-reference-missing/,
  );
});
