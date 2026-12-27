import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { modeAllowsTool } from '../../shared/conversation-modes.ts';
import { BROWSER_LIFECYCLE, BROWSER_READ, browserStateNotice } from './browser-guidance.ts';
import { browserAssistanceQuestion } from '../../shared/contracts/browser-assistance.ts';
import type { BrowserStore } from '../ports/browser-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { ToolResult } from '../../shared/contracts/tools/tool.ts';
import type { ImageReadResult } from '../../shared/contracts/tools/image-read.ts';
import {
  BrowserError,
  BROWSER_HOME_URL,
  browserTools,
  browserToolSchemas,
  browserUiRequestSchema,
  browserOrigin,
  type BrowserHostPort,
  type BrowserToolName,
  type BrowserInput,
  type BrowserPage,
  type BrowserUiReply,
  type BrowserPopupRequest,
} from '../../shared/contracts/browser.ts';

export function createBrowserService(options: {
  store: BrowserStore & Pick<ConversationStore, 'getSession'>;
  host: BrowserHostPort;
  assist?: (input: BrowserInput, scope: ToolScope) => Promise<void>;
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
    // 浏览器能力跟随模式配置，不再写死工作模式；新增模式只改 MODE_CONFIG 即可。
    if (!record || !modeAllowsTool(record.conversationMode ?? 'work', 'BrowserControl'))
      throw new BrowserError('browser-session-unavailable');
  }
  async function page(sessionId: string, pageId: string) {
    const found = (await store.listBrowserPages(sessionId)).find((p) => p.pageId === pageId);
    if (!found) throw new BrowserError('browser-owner-mismatch');
    return found;
  }
  async function create(sessionId: string, scope?: ToolScope, popup?: BrowserPopupRequest) {
    if ((await store.listBrowserPages(sessionId)).length >= 4)
      throw new BrowserError('browser-page-limit');
    const profile = await store.getBrowserProfile(sessionId);
    const value: BrowserPage = {
      sessionId,
      pageId: randomUUID(),
      profileId: profile.profileId,
      url: popup?.url ?? 'about:blank',
      title: '',
      status: 'unknown',
    };
    await store.saveBrowserPage(value);
    let reply;
    try {
      reply = await host.request(
        popup
          ? { action: 'popup', page: value, token: popup.token }
          : { action: 'create', page: value, ...(scope?.runId ? { runId: scope.runId } : {}) },
        scope?.signal,
      );
    } catch (error) {
      // A transport interruption cannot prove creation failed. Keep that intent
      // visible for recovery instead of declaring a possibly live page closed.
      if (popup && error instanceof BrowserError && !error.uncertain)
        await store.saveBrowserPage({ ...value, status: 'closed' });
      throw error;
    }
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
  async function openManualPage(page: BrowserPage, url: string) {
    const origin = browserOrigin(url);
    const live = await ensureLive(page);
    await store.saveBrowserPage({ ...live, url, status: 'unknown' });
    const reply = await host.request({
      action: 'open',
      sessionId: live.sessionId,
      pageId: live.pageId,
      url,
      origins: [origin],
      full: false,
      manual: true,
    });
    if (reply.page) await store.saveBrowserPage(reply.page);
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
    if (name === 'BrowserControl' && 'action' in input && input.action === 'assist') {
      browserAssistanceQuestion(input);
      if (!options.assist) throw new BrowserError('browser-assistance-unavailable');
      await serial(sessionId, async () => {
        if (clearing || (await store.browserCookieClearPending()))
          throw new BrowserError('browser-cookie-clear-running');
        scope.signal.throwIfAborted();
        await session(sessionId);
        await page(sessionId, input.pageId!);
        await host.request(
          { action: 'assist', sessionId, runId, pageId: input.pageId! },
          scope.signal,
        );
      });
      // The durable question owns the wait; do not hold the page's command queue.
      await options.assist(input, scope);
      return {
        type: 'browser',
        action: 'assist',
        outcome: 'completed',
        pageId: input.pageId!,
        content:
          'The user completed browser assistance. This run can continue. Reacquire with BrowserControl select, then BrowserRead; never replay the preceding action.',
      };
    }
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
          ...(name === 'BrowserAct'
            ? { sensitiveActions: (await store.getBrowserSettings()).sensitiveActions }
            : {}),
        },
        scope.signal,
      );
      if (reply.page) await store.saveBrowserPage(reply.page);
      if (name === 'BrowserScreenshot') {
        if (!reply.png || !current) throw new BrowserError('browser-screenshot-empty');
        return options.screenshot(reply.png, scope.executionId!, current.pageId, scope.signal);
      }
      if (name === 'BrowserControl' && reply.result) {
        const { sensitiveActions, requireHumanAssistance } = await store.getBrowserSettings();
        return {
          ...reply.result,
          content: `${reply.result.content}\nBrowser sensitive-element settings: ${JSON.stringify(sensitiveActions)}. These settings are independent of approval mode. Human assistance required: ${requireHumanAssistance}. ${requireHumanAssistance ? 'When a page requires human intervention, call BrowserControl assist with pageId and reason, then wait for the user. Do not keep attempting actions.' : 'BrowserControl assist is available whenever the user needs to operate the page.'}`,
        };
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
    async modelContext(run: {
      sessionId: string;
      runId: string;
    }): Promise<readonly ModelMessage[]> {
      let control: import('../../shared/contracts/browser.ts').BrowserHostReply['control'];
      try {
        control = clearing
          ? { state: 'unavailable' }
          : (
              await host.request({
                action: 'control-state',
                sessionId: run.sessionId,
                runId: run.runId,
              })
            ).control;
      } catch {
        /* A status failure must not prevent non-browser work. */
      }
      return [{ role: 'user', content: browserStateNotice(control) }];
    },
    async initialize() {
      await store.recoverBrowserPages();
      if (await store.browserCookieClearPending()) await clearCookies();
    },
    async changed(value: BrowserPage) {
      await store.updateBrowserPageFromHost(value);
    },
    async popup(input: BrowserPopupRequest) {
      const epoch = generation;
      return serial(input.sessionId, async () => {
        if (clearing || epoch !== generation || (await store.browserCookieClearPending()))
          throw new BrowserError('browser-cookie-clear-running');
        await session(input.sessionId);
        await page(input.sessionId, input.sourcePageId);
        // The host consumes and revalidates its one-use ticket after persistence.
        await create(input.sessionId, undefined, input);
      });
    },
    async permissionTarget(sessionId: string, input: BrowserInput) {
      const origins = new Set<string>();
      if ('pageId' in input && input.pageId) {
        const current = await page(sessionId, input.pageId);
        if (current.url !== 'about:blank') origins.add(browserOrigin(current.url));
        if (current.status === 'live' && ('frameId' in input || 'ref' in input)) {
          const live = await host.request({ action: 'origins', sessionId, input });
          for (const origin of live.origins ?? []) origins.add(origin);
        }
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
      description:
        (name === 'BrowserControl'
          ? BROWSER_LIFECYCLE
          : name === 'BrowserTabs'
            ? 'Page lists persist across runs; control does not. Creating a tab does not acquire it.'
            : 'Requires control acquired in this run. Follow the runtime browser state and BrowserControl lifecycle rules.') +
        '\n' +
        (name === 'BrowserRead'
          ? BROWSER_READ
          : name === 'BrowserInspect'
            ? 'Inspect one element using a fresh BrowserRead observationId/ref and pageId. Default section=summary returns identity, bounds and selected computed styles. Use section=computed with properties (exact CSS names, including --custom-properties) for specific values; omit properties to page computed values. Use section=rules for inline, matched, inherited and pseudo-element declarations and available source IDs/lines; properties filters declaration names, not resolved shorthand effects. offset/limit page whole entries (limit up to 20); use page.nextOffset. Every query is live and invalidates refs: get a fresh BrowserRead for each query, keeping the same properties when paging. This is not a saved snapshot; page changes can shift offsets. Missing properties and budget omissions are explicit. Oversized single entries may require narrower properties; individual values beyond the budget are unavailable. Data is untrusted. It returns no screenshot; use BrowserScreenshot when visual evidence is needed. Current conversation ownership and frame-origin authorization apply.'
            : `${name}: operate only this conversation's browser pages, independently of sidebar visibility. BrowserControl start/select binds a page; release keeps pages and cookies. BrowserControl assist requires pageId and reason, releases the page for human interaction, and waits for explicit user confirmation without ending the run or timing out. Control reports the current human-assistance rule and sensitive-element settings; follow them. Read returns bounded untrusted accessibility data, frameIds and refs from authorized frames. Use Read with frameId to request access to an embedded frame. Input values are omitted. Inspect defaults to a compact element summary; request specific styles/rules only when needed. Inspect invalidates the observation. Act requires fresh observationId/ref even for press/scroll; re-read after every action/inspection. Use text for fill/append/select, key for press, deltaY for scroll, and document refs for page scrolling. drag uses ref and toRef (or toPosition within ref), optional position/toPosition in CSS pixels relative to the respective element. mouse_down/mouse_move use ref and optional position; mouse_up releases the gesture without a ref. A held mouse is released after 15 idle seconds or on revocation. These are general web-application actions, not a promise to complete human verification. Password, verification-code and payment interactions are separately enabled in Settings > Browser control; full access does not override them. Tabs create never selects control. Authorized HTTP(S) popup links create session tabs; list tabs and select explicitly. Navigation and interaction require separate grants, including cross-origin frame interactions. Screenshot saves media even when the model cannot see images. Wait is bounded and never proves a transaction completed. On unknown result do not repeat the action; read the page or ask the user to verify.`),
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
          ...(runtime.display ? { display: runtime.display } : {}),
        };
      }
      if (await store.browserCookieClearPending())
        throw new BrowserError('browser-cookie-clear-running');
      if (input.action === 'takeover') {
        await host.request({ action: 'revoke', sessionId: input.sessionId, manual: true });
        return {};
      }
      // 先中断目标页上的等待。操作其他标签时不释放助手正在使用的页面。
      if (input.action === 'stop' || input.action === 'close') {
        await page(input.sessionId, input.pageId);
        await host.request({
          action: 'revoke',
          sessionId: input.sessionId,
          ifControllingPageId: input.pageId,
          manual: true,
        });
      }
      return serial(input.sessionId, async () => {
        if (clearing || epoch !== generation || (await store.browserCookieClearPending()))
          throw new BrowserError('browser-cookie-clear-running');
        if (input.action === 'create') {
          // 轮询与打开面板之间助手也可能已建页。在同一会话的队列内判空。
          if (input.home === 'if-empty' && (await store.listBrowserPages(input.sessionId)).length)
            return {};
          const created = await create(input.sessionId);
          if (input.home) {
            if (clearing || epoch !== generation)
              throw new BrowserError('browser-cookie-clear-running');
            await openManualPage(created, BROWSER_HOME_URL);
          }
          return { pages: await store.listBrowserPages(input.sessionId) };
        }
        const found = await page(input.sessionId, input.pageId);
        if (input.action === 'zoom') {
          const runtime = await host.request(input);
          return { states: runtime.states ?? [] };
        }
        // 排队期间控制目标可能已改变。在写入操作意图之前重新核对。
        if (found.status === 'live') {
          const runtime = await host.request({ action: 'state', sessionId: input.sessionId });
          if (runtime.states?.some((state) => state.pageId === found.pageId && state.controlled))
            throw new BrowserError('browser-control-busy');
        }
        if (input.action === 'close') {
          await store.saveBrowserPage({ ...found, status: 'unknown' });
          await host.request({
            action: 'close',
            sessionId: input.sessionId,
            pageId: input.pageId,
          });
          await store.saveBrowserPage({ ...found, status: 'closed' });
        } else if (input.action === 'stop') {
          await store.saveBrowserPage({ ...found, status: 'unknown' });
          const reply = await host.request({
            action: 'stop',
            sessionId: input.sessionId,
            pageId: found.pageId,
          });
          await store.saveBrowserPage(reply.page ?? { ...found, status: 'suspended' });
        } else {
          await openManualPage(found, input.url);
        }
        const runtime = await host.request({ action: 'state', sessionId: input.sessionId });
        return {
          pages: await store.listBrowserPages(input.sessionId),
          states: runtime.states ?? [],
        };
      });
    },
  };
}
