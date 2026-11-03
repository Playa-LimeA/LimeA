import { randomUUID } from 'node:crypto';
import type { BrowserStore } from '../ports/browser-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { ToolResult } from '../../shared/contracts/tools/tool.ts';
import type { ImageReadResult } from '../../shared/contracts/tools/image-read.ts';
import {
  BrowserError,
  browserTools,
  browserToolSchemas,
  browserUiRequestSchema,
  browserOrigin,
  type BrowserHostPort,
  type BrowserToolName,
  type BrowserInput,
  type BrowserPage,
  type BrowserUiReply,
} from '../../shared/contracts/browser.ts';

export function createBrowserService(options: {
  store: BrowserStore & Pick<ConversationStore, 'getSession'>;
  host: BrowserHostPort;
  screenshot: (
    data: Uint8Array,
    executionId: string,
    pageId: string,
    signal: AbortSignal,
  ) => Promise<ImageReadResult>;
}) {
  const { store, host } = options;
  const sequences = new Map<string, Promise<unknown>>();
  const usedRuns = new Set<string>();
  let clearing: Promise<unknown> | undefined;
  let generation = 0;
  const serial = <T>(sessionId: string, action: () => Promise<T>) => {
    const pending = (sequences.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(action);
    sequences.set(sessionId, pending);
    void pending
      .finally(() => {
        if (sequences.get(sessionId) === pending) sequences.delete(sessionId);
      })
      .catch(() => {});
    return pending;
  };
  async function session(sessionId: string) {
    const record = await store.getSession(sessionId);
    if (!record || (record.conversationMode ?? 'work') !== 'work')
      throw new BrowserError('browser-session-unavailable');
  }
  async function page(sessionId: string, pageId: string) {
    const found = (await store.listBrowserPages(sessionId)).find((p) => p.pageId === pageId);
    if (!found) throw new BrowserError('browser-owner-mismatch');
    return found;
  }
  async function create(sessionId: string, scope?: ToolScope) {
    if ((await store.listBrowserPages(sessionId)).length >= 4)
      throw new BrowserError('browser-page-limit');
    const profile = await store.getBrowserProfile(sessionId);
    const value: BrowserPage = {
      sessionId,
      pageId: randomUUID(),
      profileId: profile.profileId,
      url: 'about:blank',
      title: '',
      status: 'unknown',
    };
    await store.saveBrowserPage(value);
    const reply = await host.request(
      { action: 'create', page: value, ...(scope?.runId ? { runId: scope.runId } : {}) },
      scope?.signal,
    );
    const saved = reply.page ?? { ...value, status: 'live' as const };
    await store.saveBrowserPage(saved);
    return saved;
  }
  async function ensureLive(value: BrowserPage, scope?: ToolScope) {
    if (value.status === 'live') return value;
    // 重启只恢复清单；重新实例化使用空白页，绝不重放历史导航或表单动作。
    const reply = await host.request(
      { action: 'create', page: value, ...(scope?.runId ? { runId: scope.runId } : {}) },
      scope?.signal,
    );
    const next = reply.page ?? { ...value, status: 'live' as const, url: 'about:blank' };
    await store.saveBrowserPage(next);
    return next;
  }
  async function clearCookies() {
    if (clearing) return clearing;
    generation++;
    clearing = (async () => {
      await store.beginBrowserCookieClear();
      await host.request({ action: 'revoke' });
      await Promise.allSettled([...sequences.values()]);
      const profileIds = await store.listBrowserProfiles();
      await host.request({ action: 'clear-cookies', profileIds });
      await store.recoverBrowserPages();
      await store.finishBrowserCookieClear();
      return { clearedProfiles: profileIds.length };
    })();
    try {
      return await clearing;
    } finally {
      clearing = undefined;
    }
  }
  async function execute(
    name: BrowserToolName,
    input: BrowserInput,
    scope: ToolScope,
  ): Promise<ToolResult> {
    if (!scope.sessionId || !scope.runId || !scope.executionId)
      throw new BrowserError('browser-context-required');
    const { sessionId, runId } = scope;
    usedRuns.add(runId);
    if (name === 'BrowserControl' && 'action' in input && input.action === 'release') {
      await host.request({ action: 'revoke', sessionId, runId });
      return {
        type: 'browser',
        action: 'release',
        content: 'Control released. Pages and login data are retained.',
        outcome: 'completed',
      };
    }
    const epoch = generation;
    return serial(sessionId, async () => {
      if (clearing || epoch !== generation || (await store.browserCookieClearPending()))
        throw new BrowserError('browser-cookie-clear-running');
      scope.signal.throwIfAborted();
      await session(sessionId);
      if (name === 'BrowserTabs' && 'action' in input) {
        if (input.action === 'list')
          return {
            type: 'browser',
            action: 'list',
            pages: await store.listBrowserPages(sessionId),
            content: 'Pages belong to this conversation only.',
            outcome: 'completed',
          };
        if (input.action === 'close' && input.pageId) {
          const found = await page(sessionId, input.pageId);
          await store.saveBrowserPage({ ...found, status: 'unknown' });
          await host.request(
            { action: 'close', sessionId, pageId: found.pageId, runId },
            scope.signal,
          );
          await store.saveBrowserPage({ ...found, status: 'closed' });
          return {
            type: 'browser',
            action: 'close',
            pageId: found.pageId,
            content: 'Page closed.',
            outcome: 'completed',
          };
        }
        if (input.action === 'create') {
          const found = await create(sessionId, scope);
          // 创建网址由本次独立导航完成；不改变正在控制的页面。
          if ('url' in input && input.url && input.url !== 'about:blank') {
            const navigated = await host.request(
              {
                action: 'open',
                runId,
                sessionId,
                pageId: found.pageId,
                url: input.url,
                origins: scope.browserOrigins ?? [],
                full: scope.fullAccess === true,
              },
              scope.signal,
            );
            if (navigated.page) await store.saveBrowserPage(navigated.page);
          }
          return {
            type: 'browser',
            action: 'create',
            pageId: found.pageId,
            pages: await store.listBrowserPages(sessionId),
            content: 'Page created. Use BrowserControl select to control it.',
            outcome: 'completed',
          };
        }
        throw new BrowserError('browser-invalid-input');
      }
      let args = input;
      let current: BrowserPage | undefined;
      if (
        name === 'BrowserControl' &&
        'action' in args &&
        args.action === 'start' &&
        !args.pageId
      ) {
        current = await create(sessionId, scope);
        args = { ...args, pageId: current.pageId };
      }
      if ('pageId' in args && args.pageId)
        current = await ensureLive(await page(sessionId, args.pageId), scope);
      const reply = await host.request(
        {
          action: 'execute',
          sessionId,
          runId,
          tool: name,
          input: args,
          origins: scope.browserOrigins ?? [],
          full: scope.fullAccess === true,
          interactive: scope.browserInteractive === true,
        },
        scope.signal,
      );
      if (reply.page) await store.saveBrowserPage(reply.page);
      if (name === 'BrowserScreenshot') {
        if (!reply.png || !current) throw new BrowserError('browser-screenshot-empty');
        return options.screenshot(reply.png, scope.executionId!, current.pageId, scope.signal);
      }
      return (
        reply.result ?? {
          type: 'browser',
          action: name,
          content: 'Completed.',
          outcome: 'completed',
        }
      );
    });
  }
  return {
    async initialize() {
      await store.recoverBrowserPages();
      if (await store.browserCookieClearPending()) await clearCookies();
    },
    async changed(value: BrowserPage) {
      await store.updateBrowserPageFromHost(value);
    },
    async permissionTarget(sessionId: string, input: BrowserInput) {
      const origins = new Set<string>();
      if ('pageId' in input && input.pageId) {
        const current = await page(sessionId, input.pageId);
        if (current.url !== 'about:blank') origins.add(browserOrigin(current.url));
      }
      if ('url' in input && input.url && input.url !== 'about:blank')
        origins.add(browserOrigin(input.url));
      return [...origins];
    },
    async finished(run: { runId: string; sessionId: string }) {
      if (!usedRuns.delete(run.runId)) return;
      await host.request({ action: 'revoke', ...run, permanent: true, finished: true });
    },
    tools: browserTools.map((name) => ({
      name,
      inputSchema: browserToolSchemas[name],
      description: `${name}: operate only this conversation's browser pages, independently of sidebar visibility. BrowserControl start/select binds a page, release keeps pages and cookies. Read returns bounded untrusted main-frame accessibility data and refs; Inspect returns CSS; Act requires fresh observationId/ref even for press/scroll, text for fill/append/select, key for press, deltaY for scroll. Sensitive inputs are forbidden. Tabs create never selects. Navigation and interaction require separate grants; blocked redirects/popups must be opened explicitly. Screenshot saves media even when the current model cannot see images. Wait is bounded and never proves a transaction completed. On unknown result do not repeat the action; read the page or ask the user to verify.`,
      execute: (input: unknown, scope: ToolScope) =>
        execute(name, browserToolSchemas[name].parse(input), scope),
    })),
    async request(raw: unknown): Promise<BrowserUiReply> {
      const input = browserUiRequestSchema.parse(raw);
      if (input.action === 'settings') return { settings: await store.getBrowserSettings() };
      if (input.action === 'save-settings')
        return { settings: await store.saveBrowserSettings(input.settings) };
      if (input.action === 'clear-cookies') return clearCookies() as Promise<BrowserUiReply>;
      if (clearing) throw new BrowserError('browser-cookie-clear-running');
      const epoch = generation;
      await session(input.sessionId);
      if (input.action === 'list') {
        const runtime = await host.request({ action: 'state', sessionId: input.sessionId });
        return {
          pages: await store.listBrowserPages(input.sessionId),
          states: runtime.states ?? [],
        };
      }
      if (await store.browserCookieClearPending())
        throw new BrowserError('browser-cookie-clear-running');
      if (input.action === 'takeover') {
        await host.request({ action: 'revoke', sessionId: input.sessionId, manual: true });
        return {};
      }
      return serial(input.sessionId, async () => {
        if (clearing || epoch !== generation || (await store.browserCookieClearPending()))
          throw new BrowserError('browser-cookie-clear-running');
        if (input.action === 'create') {
          await create(input.sessionId);
          return { pages: await store.listBrowserPages(input.sessionId) };
        }
        const found = await page(input.sessionId, input.pageId);
        await host.request({ action: 'revoke', sessionId: input.sessionId, manual: true });
        if (input.action === 'close') {
          await store.saveBrowserPage({ ...found, status: 'unknown' });
          await host.request({
            action: 'close',
            sessionId: input.sessionId,
            pageId: input.pageId,
          });
          await store.saveBrowserPage({ ...found, status: 'closed' });
        } else {
          const origin = browserOrigin(input.url);
          await ensureLive(found);
          await store.saveBrowserPage({ ...found, url: input.url, status: 'unknown' });
          const reply = await host.request({
            action: 'open',
            sessionId: input.sessionId,
            pageId: found.pageId,
            url: input.url,
            origins: [origin],
            full: false,
            manual: true,
          });
          if (reply.page) await store.saveBrowserPage(reply.page);
        }
        return { pages: await store.listBrowserPages(input.sessionId) };
      });
    },
  };
}
