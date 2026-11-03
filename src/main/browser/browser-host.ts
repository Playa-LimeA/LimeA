import {
  session,
  WebContentsView,
  type BrowserWindow,
  type Session,
  type WebContents,
} from 'electron';
import { BrowserPageController } from './browser-page';
import {
  BrowserError,
  browserOrigin,
  type BrowserHostRequest,
  type BrowserHostReply,
  type BrowserPage,
  type BrowserMount,
} from '../../shared/contracts/browser';

interface LivePage {
  page: BrowserPage;
  view: WebContentsView;
  controller: BrowserPageController;
  origins: Set<string>;
  full: boolean;
  manual?: boolean;
  blocked?: string | undefined;
  touched: number;
  authorizationRunId?: string | undefined;
}
export function createBrowserHost(options: {
  window: () => BrowserWindow | undefined;
  changed: (page: BrowserPage) => void;
}) {
  const pages = new Map<string, LivePage>();
  const profiles = new Map<string, Session>();
  const selected = new Map<string, { runId: string; pageId: string }>();
  let display: { pageId: string; window: BrowserWindow } | undefined;
  let mount: { id: string; sequence: number } | undefined;
  let clearing = false;
  let networkGeneration = 0;
  const retiredMounts = new Set<string>();
  const revokedRuns = new Map<string, number>();
  let shield: WebContentsView | undefined;
  const destruction = (contents: WebContents): Promise<void> => {
    if (contents.isDestroyed()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        contents.off('destroyed', done);
        reject(new BrowserError('browser-close-unconfirmed', true));
      }, 5000);
      contents.once('destroyed', done);
    });
  };
  const updateShield = () => {
    if (!display || display.window.isDestroyed()) return;
    const entry = pages.get(display.pageId);
    if (shield) display.window.contentView.removeChildView(shield);
    if (!entry?.controller.owner) return;
    // 原生事件拦截也会拦住协议输入。独立透明展示层只接收人的输入，网页继续后台运行。
    if (!shield || shield.webContents.isDestroyed()) {
      shield = new WebContentsView({
        webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
      });
      shield.setBackgroundColor('#00000000');
      void shield.webContents
        .loadURL(
          'data:text/html,<html><body style="margin:0;background:transparent;width:100vw;height:100vh"></body></html>',
        )
        .catch(() => {});
    }
    shield.setBounds(entry.view.getBounds());
    display.window.contentView.addChildView(shield);
    if (entry.view.webContents.isFocused()) shield.webContents.focus();
  };
  const snapshot = (entry: LivePage): BrowserPage => ({
    ...entry.page,
    url: entry.view.webContents.getURL() || entry.page.url,
    title: entry.view.webContents.getTitle().slice(0, 512),
    status: 'live',
  });
  const publish = (entry: LivePage) => {
    if (!entry.controller.contents.isDestroyed()) {
      entry.page = snapshot(entry);
      options.changed(entry.page);
    }
  };
  const detach = () => {
    if (display) {
      const entry = pages.get(display.pageId);
      if (entry && !display.window.isDestroyed()) entry.view.setVisible(false);
      if (shield && !display.window.isDestroyed())
        display.window.contentView.removeChildView(shield);
      display = undefined;
    }
  };
  const required = (sessionId: string, pageId: string) => {
    const page = pages.get(pageId);
    if (!page || page.page.sessionId !== sessionId || page.controller.contents.isDestroyed())
      throw new BrowserError('browser-page-unavailable');
    return page;
  };
  const close = async (entry: LivePage) => {
    if (display?.pageId === entry.page.pageId) detach();
    const contents = entry.controller.contents;
    const closed = destruction(contents);
    pages.delete(entry.page.pageId);
    entry.controller.revoke();
    const window = options.window();
    if (window && !window.isDestroyed()) window.contentView.removeChildView(entry.view);
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    if (selected.get(entry.page.sessionId)?.pageId === entry.page.pageId)
      selected.delete(entry.page.sessionId);
    await closed;
    options.changed({ ...entry.page, status: 'suspended' });
  };
  const profile = (profileId: string) => {
    if (!/^(shared|[0-9a-f-]{36})$/.test(profileId))
      throw new BrowserError('browser-profile-invalid');
    const found = profiles.get(profileId);
    if (found) return found;
    const value = session.fromPartition(`persist:limea-browser-${profileId}`);
    value.setPermissionCheckHandler(() => false);
    value.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    value.on('will-download', (event) => event.preventDefault());
    const requests = new Map<number, number>();
    value.webRequest.onBeforeRequest((details, callback) => {
      if (clearing) {
        callback({ cancel: true });
        return;
      }
      requests.set(details.id, networkGeneration);
      // Ordinary browser networking: approval gates top-level destinations, not
      // third-party resources, frames, fetch/beacon or WebSocket traffic. The
      // signed-in browser approval discloses this; it is not an origin firewall.
      if (details.resourceType !== 'mainFrame') {
        callback({});
        return;
      }
      const entry = [...pages.values()].find(
        (p) => p.view.webContents.id === details.webContentsId,
      );
      let allowed = false;
      try {
        const origin = browserOrigin(details.url);
        allowed =
          origin === 'about:blank' ||
          Boolean(
            entry &&
            (entry.full || (entry.manual && !entry.controller.owner) || entry.origins.has(origin)),
          );
      } catch {
        /* 非 HTTP(S) 始终拒绝 */
      }
      if (!allowed && entry) entry.blocked = details.url.slice(0, 8192);
      callback({ cancel: !allowed });
    });
    // 部分协议的连接关闭不会阻止迟到响应；清理前发出的响应也不能再写入 Cookie。
    value.webRequest.onHeadersReceived((details, callback) => {
      callback({ cancel: clearing || requests.get(details.id) !== networkGeneration });
    });
    value.webRequest.onCompleted((details) => requests.delete(details.id));
    value.webRequest.onErrorOccurred((details) => requests.delete(details.id));
    profiles.set(profileId, value);
    return value;
  };
  async function request(input: BrowserHostRequest): Promise<BrowserHostReply> {
    if (input.action === 'state')
      return {
        states: [...pages.values()]
          .filter(
            (entry) =>
              entry.page.sessionId === input.sessionId && !entry.controller.contents.isDestroyed(),
          )
          .map((entry) => ({
            pageId: entry.page.pageId,
            controlled: Boolean(entry.controller.owner),
            loading: entry.controller.contents.isLoadingMainFrame(),
          })),
      };
    if (input.action === 'revoke') {
      const fences: Promise<void>[] = [];
      if (input.permanent && input.runId)
        revokedRuns.set(input.runId, input.finished ? Date.now() + 60_000 : Infinity);
      for (const entry of pages.values())
        if (
          (!input.sessionId || entry.page.sessionId === input.sessionId) &&
          (!input.runId ||
            entry.controller.owner === input.runId ||
            entry.authorizationRunId === input.runId)
        ) {
          if (input.manual) {
            if (entry.controller.owner) revokedRuns.set(entry.controller.owner, Infinity);
            if (entry.authorizationRunId) revokedRuns.set(entry.authorizationRunId, Infinity);
          }
          if (entry.controller.executing) fences.push(destruction(entry.controller.contents));
          entry.controller.revoke();
          entry.full = false;
          entry.origins.clear();
          entry.authorizationRunId = undefined;
          entry.manual = input.manual ?? false;
          entry.touched = Date.now();
          selected.delete(entry.page.sessionId);
        }
      updateShield();
      await Promise.all(fences);
      return {};
    }
    if (clearing) throw new BrowserError('browser-cookie-clear-running');
    if ('runId' in input && input.runId && revokedRuns.has(input.runId))
      throw new BrowserError('browser-control-revoked');
    if (input.action === 'clear-cookies') {
      clearing = true;
      networkGeneration++;
      try {
        await Promise.all([...pages.values()].map(close));
        for (const profileId of input.profileIds) {
          const value = profile(profileId);
          await value.closeAllConnections();
          await value.clearStorageData({ storages: ['cookies'] });
          await value.cookies.flushStore();
        }
        return {};
      } finally {
        clearing = false;
      }
    }
    if (input.action === 'create') {
      const existing = pages.get(input.page.pageId);
      if (existing) {
        if (existing.page.sessionId !== input.page.sessionId)
          throw new BrowserError('browser-owner-mismatch');
        return { page: snapshot(existing) };
      }
      if (
        pages.size >= 12 ||
        [...pages.values()].filter((p) => p.page.sessionId === input.page.sessionId).length >= 4
      )
        throw new BrowserError('browser-page-limit');
      const view = new WebContentsView({
        webPreferences: {
          session: profile(input.page.profileId),
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
          webSecurity: true,
          safeDialogs: true,
          navigateOnDragDrop: false,
        },
      });
      view.setBounds({ x: 0, y: 0, width: 1200, height: 800 });
      view.setVisible(false);
      const owner = options.window();
      if (!owner || owner.isDestroyed()) {
        view.webContents.close({ waitForBeforeUnload: false });
        throw new BrowserError('browser-window-unavailable');
      }
      owner.contentView.addChildView(view);
      const controller = new BrowserPageController(view.webContents);
      const entry: LivePage = {
        page: input.page,
        view,
        controller,
        origins: new Set(),
        full: false,
        touched: Date.now(),
        authorizationRunId: input.runId,
      };
      pages.set(input.page.pageId, entry);
      view.webContents.setWindowOpenHandler(({ url }) => {
        entry.blocked = url.slice(0, 8192);
        return { action: 'deny' };
      });
      const guardNavigation = (event: Electron.Event, url: string) => {
        try {
          const origin = browserOrigin(url);
          if (
            origin !== 'about:blank' &&
            !entry.full &&
            !(entry.manual && !entry.controller.owner) &&
            !entry.origins.has(origin)
          ) {
            entry.blocked = url.slice(0, 8192);
            event.preventDefault();
          }
        } catch {
          event.preventDefault();
        }
      };
      view.webContents.on('will-navigate', guardNavigation);
      view.webContents.on('will-redirect', guardNavigation);
      view.webContents.on('will-attach-webview', (event) => event.preventDefault());
      view.webContents.on('page-title-updated', () => publish(entry));
      view.webContents.on('did-navigate', () => publish(entry));
      view.webContents.on('did-navigate-in-page', () => publish(entry));
      view.webContents.on('destroyed', () => {
        if (pages.get(input.page.pageId) !== entry) return;
        pages.delete(input.page.pageId);
        selected.delete(input.page.sessionId);
        options.changed({ ...entry.page, status: 'suspended' });
      });
      try {
        const creatingRun = input.runId ?? `create:${input.page.pageId}`;
        controller.acquire(creatingRun);
        await controller.execute(creatingRun, async (_send, check) => {
          await view.webContents.loadURL('about:blank');
          check();
          await controller.initialize();
          check();
        });
        return { page: snapshot(entry) };
      } catch (error) {
        await close(entry);
        throw error;
      } finally {
        controller.revoke();
      }
    }
    if (input.action === 'close') {
      if (pages.has(input.pageId)) await close(required(input.sessionId, input.pageId));
      return {};
    }
    if (input.action === 'open') {
      if (input.runId && revokedRuns.has(input.runId))
        throw new BrowserError('browser-control-revoked');
      const entry = required(input.sessionId, input.pageId);
      const origin = browserOrigin(input.url);
      if (origin !== 'about:blank' && !input.full && !input.origins.includes(origin))
        throw new BrowserError('browser-origin-approval-required');
      entry.origins = new Set(input.origins);
      entry.full = input.full;
      entry.manual = input.manual ?? false;
      entry.authorizationRunId = input.runId;
      const temporaryRun = input.runId ?? `open:${input.pageId}`;
      entry.controller.acquire(temporaryRun);
      try {
        await entry.controller.execute(temporaryRun, async (_send, check) => {
          await entry.view.webContents.loadURL(input.url);
          check();
        });
        return { page: snapshot(entry) };
      } finally {
        entry.controller.revoke();
        entry.full = false;
      }
    }
    const { sessionId, runId, tool } = input;
    if (revokedRuns.has(runId)) throw new BrowserError('browser-control-revoked');
    const args = input.input;
    const binding = selected.get(sessionId);
    if (tool === 'BrowserControl' && 'action' in args && args.action === 'release')
      return request({ action: 'revoke', sessionId, runId });
    if (tool === 'BrowserControl' && 'action' in args && args.action === 'status')
      return {
        result: {
          type: 'browser',
          action: 'status',
          content: binding
            ? JSON.stringify({ pageId: binding.pageId, owned: binding.runId === runId })
            : 'No page is controlled.',
          outcome: 'completed',
        },
      };
    if (!('pageId' in args) || !args.pageId) throw new BrowserError('browser-page-required');
    const entry = required(sessionId, args.pageId);
    entry.touched = Date.now();
    const pageId = args.pageId;
    const controls = tool === 'BrowserControl';
    if (controls) {
      if (binding && binding.runId !== runId) throw new BrowserError('browser-control-busy');
      if (binding && binding.pageId !== pageId) pages.get(binding.pageId)?.controller.revoke();
      entry.controller.acquire(runId);
      selected.set(sessionId, { runId, pageId });
      updateShield();
    } else if (binding?.runId !== runId || binding.pageId !== pageId)
      throw new BrowserError('browser-control-required');
    entry.full = input.full;
    entry.authorizationRunId = runId;
    entry.origins = new Set(input.origins);
    entry.blocked = undefined;
    entry.manual = false;
    const origin = browserOrigin(entry.view.webContents.getURL() || 'about:blank');
    if (origin !== 'about:blank' && !input.full && !entry.origins.has(origin))
      throw new BrowserError('browser-origin-approval-required');
    if (controls)
      return {
        result: {
          type: 'browser',
          action: 'control',
          pageId,
          content: 'Control acquired. Display selection is unchanged.',
          outcome: 'completed',
        },
        page: snapshot(entry),
      };
    if (tool === 'BrowserNavigate') {
      if (!('action' in args)) throw new BrowserError('browser-invalid-input');
      if (args.action !== 'goto' && !input.interactive)
        throw new BrowserError('browser-interaction-approval-required');
      await entry.controller.execute(runId, async (_send, check) => {
        entry.controller.invalidate();
        if (args.action === 'goto') {
          if (!('url' in args) || !args.url) throw new BrowserError('browser-invalid-url');
          const target = browserOrigin(args.url);
          if (target !== 'about:blank' && !input.full && !entry.origins.has(target))
            throw new BrowserError('browser-origin-approval-required');
          await entry.view.webContents.loadURL(args.url);
        } else if (args.action === 'reload') entry.view.webContents.reload();
        else if (args.action === 'back' && entry.view.webContents.navigationHistory.canGoBack())
          entry.view.webContents.navigationHistory.goBack();
        else if (
          args.action === 'forward' &&
          entry.view.webContents.navigationHistory.canGoForward()
        )
          entry.view.webContents.navigationHistory.goForward();
        else throw new BrowserError('browser-navigation-unavailable');
        check();
      });
    } else if (tool === 'BrowserRead')
      return { result: { ...(await entry.controller.read(runId)), pageId }, page: snapshot(entry) };
    else if (tool === 'BrowserInspect')
      return { result: { ...(await entry.controller.inspect(runId, args)), pageId } };
    else if (tool === 'BrowserAct') {
      if (!input.interactive) throw new BrowserError('browser-interaction-approval-required');
      await entry.controller.act(runId, args);
    } else if (tool === 'BrowserScreenshot')
      return { png: await entry.controller.screenshot(runId), page: snapshot(entry) };
    else if (tool === 'BrowserWait' && 'condition' in args) {
      const deadline = Date.now() + args.timeoutMs;
      while (true) {
        const value =
          args.condition === 'text'
            ? (await entry.controller.read(runId)).content
            : entry.view.webContents.getURL();
        const ready =
          args.condition === 'loaded'
            ? !entry.view.webContents.isLoadingMainFrame()
            : args.value && value.includes(args.value);
        if (ready) break;
        if (Date.now() >= deadline)
          return {
            result: {
              type: 'browser',
              action: 'wait',
              pageId,
              content: 'Condition not satisfied before the timeout.',
              outcome: 'timeout',
            },
          };
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))),
        );
        if (entry.controller.owner !== runId) throw new BrowserError('browser-control-revoked');
      }
    }
    return {
      result: {
        type: 'browser',
        action: tool,
        pageId,
        content: entry.blocked
          ? `Navigation or popup blocked: ${entry.blocked}. Request permission for this origin and navigate explicitly.`
          : 'Completed. Read a fresh snapshot before using element references. Navigation completion does not prove business completion.',
        outcome: entry.blocked ? 'blocked' : 'completed',
      },
      page: snapshot(entry),
    };
  }
  const idleTimer = setInterval(() => {
    for (const [runId, deadline] of revokedRuns)
      if (deadline < Date.now()) revokedRuns.delete(runId);
    for (const entry of [...pages.values()])
      if (
        !entry.controller.owner &&
        display?.pageId !== entry.page.pageId &&
        Date.now() - entry.touched > 15 * 60_000
      )
        void close(entry).catch(() => {});
  }, 60_000);
  idleTimer.unref();
  return {
    request,
    mount(input: BrowserMount) {
      if (retiredMounts.has(input.mountId)) return;
      if (mount?.id === input.mountId && input.sequence <= mount.sequence) return;
      const entry =
        input.pageId && input.bounds ? required(input.sessionId, input.pageId) : undefined;
      const window = options.window();
      if (entry && input.bounds && window && !window.isDestroyed()) {
        const [width = 0, height = 0] = window.getContentSize();
        if (
          input.bounds.x + input.bounds.width > width + 2 ||
          input.bounds.y + input.bounds.height > height + 2
        )
          throw new BrowserError('browser-display-outside-window');
      }
      // Reject bad bounds/ownership before replacing a valid display binding.
      if (mount && mount.id !== input.mountId) {
        if (retiredMounts.size >= 1000) throw new BrowserError('browser-display-expired');
        retiredMounts.add(mount.id);
      }
      mount = { id: input.mountId, sequence: input.sequence };
      detach();
      if (!input.pageId || !input.bounds || !entry || !window || window.isDestroyed()) return;
      const old = entry.view.getBounds();
      if (old.width !== input.bounds.width || old.height !== input.bounds.height)
        entry.controller.invalidate();
      entry.view.setBounds(input.bounds);
      entry.view.setVisible(true);
      window.contentView.addChildView(entry.view);
      display = { pageId: input.pageId, window };
      updateShield();
    },
    hide: detach,
    async dispose() {
      clearInterval(idleTimer);
      detach();
      await Promise.all([...pages.values()].map(close));
      if (shield && !shield.webContents.isDestroyed())
        shield.webContents.close({ waitForBeforeUnload: false });
      profiles.clear();
    },
  };
}
