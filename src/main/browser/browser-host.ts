import {
  session,
  WebContentsView,
  type BrowserWindow,
  type Session,
  type WebContents,
} from 'electron';
import { BrowserPageController } from './browser-page';
import type { createBrowserWebviewHost } from './browser-webview-host';
import { randomUUID } from 'node:crypto';
import {
  BrowserError,
  browserOrigin,
  type BrowserHostRequest,
  type BrowserHostReply,
  type BrowserPage,
  type BrowserMount,
  type BrowserPageState,
  type BrowserPopupRequest,
  type BrowserDisplayHint,
} from '../../shared/contracts/browser';

interface LivePage {
  page: BrowserPage;
  view: WebContentsView | undefined;
  controller: BrowserPageController;
  origins: Set<string>;
  full: boolean;
  manual?: boolean;
  blocked?: string | undefined;
  touched: number;
  authorizationRunId?: string | undefined;
  authorizationVersion: number;
  navigationUrl?: string | undefined;
  navigationVersion: number;
  error?: BrowserPageState['error'];
  popupRequested?: string | undefined;
}
export function createBrowserHost(options: {
  window: () => BrowserWindow | undefined;
  webview?: ReturnType<typeof createBrowserWebviewHost>;
  changed: (page: BrowserPage) => void;
  popup?: (input: BrowserPopupRequest) => Promise<void>;
}) {
  const pages = new Map<string, LivePage>();
  const profiles = new Map<string, Session>();
  const creating = new Map<string, { sessionId: string; task: Promise<BrowserHostReply> }>();
  const pendingControl = new Map<string, { runId: string; entry: LivePage }>();
  const unlockWebview = (entry: LivePage) => {
    void options.webview?.setInputBlocked(entry.page.pageId, false).catch(() => {});
  };
  const selected = new Map<string, { runId: string; pageId: string }>();
  const displayHints = new Map<string, BrowserDisplayHint>();
  let displayRevision = 0;
  const suggestDisplay = (entry: LivePage) => {
    displayHints.set(entry.page.sessionId, {
      pageId: entry.page.pageId,
      revision: ++displayRevision,
    });
  };
  const popups = new Map<
    string,
    { source: LivePage; version: number; generation: number; url: string; foreground: boolean }
  >();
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
    if (!entry?.controller.owner || !entry.view) return;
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
    if (entry.controller.contents.isFocused()) shield.webContents.focus();
  };
  const snapshot = (entry: LivePage): BrowserPage => ({
    ...entry.page,
    url: entry.navigationUrl ?? (entry.controller.contents.getURL() || entry.page.url),
    title: entry.controller.contents.getTitle().slice(0, 512),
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
      if (entry && !display.window.isDestroyed()) entry.view?.setVisible(false);
      options.webview?.show(null);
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
    if (entry.view && window && !window.isDestroyed())
      window.contentView.removeChildView(entry.view);
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    if (selected.get(entry.page.sessionId)?.pageId === entry.page.pageId)
      selected.delete(entry.page.sessionId);
    await closed;
    options.changed({ ...entry.page, status: 'suspended' });
  };
  const startNavigation = (entry: LivePage, url: string) => {
    entry.controller.invalidate();
    entry.navigationUrl = url;
    entry.error = undefined;
    const version = ++entry.navigationVersion;
    // Manual navigation acknowledges dispatch, not page load. Chromium's events
    // own loading/error state; a slow server never locks the surrounding UI.
    void entry.controller.contents.loadURL(url).catch((error: unknown) => {
      if (pages.get(entry.page.pageId) !== entry || version !== entry.navigationVersion) return;
      if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED'))
        entry.error = 'load-failed';
      publish(entry);
    });
    publish(entry);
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
        (p) => p.controller.contents.id === details.webContentsId,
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
  async function createPage(
    input: Extract<BrowserHostRequest, { action: 'create' }>,
  ): Promise<BrowserHostReply> {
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
    const owner = options.window();
    if (!owner || owner.isDestroyed()) throw new BrowserError('browser-window-unavailable');
    const browserSession = profile(input.page.profileId);
    let view: WebContentsView | undefined;
    let contents: WebContents;
    if (options.webview) {
      const generation = networkGeneration;
      contents = await options.webview.attach({
        pageId: input.page.pageId,
        sessionId: input.page.sessionId,
        ...(input.runId ? { runId: input.runId } : {}),
        partition: `persist:limea-browser-${input.page.profileId}`,
        session: browserSession,
      });
      if (
        generation !== networkGeneration ||
        clearing ||
        owner.isDestroyed() ||
        options.window() !== owner ||
        contents.isDestroyed() ||
        (input.runId && revokedRuns.has(input.runId))
      ) {
        const closed = destruction(contents);
        if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
        await closed;
        throw new BrowserError('browser-page-unavailable');
      }
    } else {
      view = new WebContentsView({
        webPreferences: {
          session: browserSession,
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
          webSecurity: true,
          safeDialogs: true,
          navigateOnDragDrop: false,
          zoomMode: 'isolated',
        },
      });
      view.setBounds({ x: 0, y: 0, width: 1200, height: 800 });
      view.setVisible(false);
      owner.contentView.addChildView(view);
      contents = view.webContents;
    }
    let controller: BrowserPageController;
    try {
      controller = new BrowserPageController(contents);
    } catch (error) {
      const closed = destruction(contents);
      if (view && !owner.isDestroyed()) owner.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      await closed;
      throw error;
    }
    const entry: LivePage = {
      page: input.page,
      view,
      controller,
      origins: new Set(),
      full: false,
      touched: Date.now(),
      authorizationRunId: input.runId,
      authorizationVersion: 0,
      navigationVersion: 0,
    };
    pages.set(input.page.pageId, entry);
    contents.setWindowOpenHandler(({ url, postBody, disposition }) => {
      let allowed = false;
      try {
        const origin = browserOrigin(url);
        allowed =
          origin !== 'about:blank' &&
          !postBody &&
          Boolean(options.popup) &&
          !clearing &&
          (entry.full || (entry.manual && !entry.controller.owner) || entry.origins.has(origin));
      } catch {
        /* unsupported URL */
      }
      if (!allowed || popups.size >= 12) {
        entry.blocked = url.slice(0, 8192);
        entry.error = 'popup-blocked';
        return { action: 'deny' };
      }
      const token = randomUUID();
      popups.set(token, {
        source: entry,
        version: entry.authorizationVersion,
        generation: networkGeneration,
        url,
        foreground: disposition !== 'background-tab',
      });
      entry.popupRequested = url.slice(0, 8192);
      entry.error = undefined;
      // Never create an unmanaged BrowserWindow. The backend persists the new
      // page before the host consumes this ticket and starts the request.
      void options.popup!({
        sessionId: entry.page.sessionId,
        sourcePageId: entry.page.pageId,
        token,
        url,
      })
        .catch(() => {
          if (pages.get(entry.page.pageId) === entry) entry.error = 'popup-failed';
        })
        .finally(() => popups.delete(token));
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
    contents.on('will-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('page-title-updated', () => publish(entry));
    contents.on('did-start-navigation', (_event, url, _inPlace, isMainFrame) => {
      if (!isMainFrame) return;
      entry.navigationUrl = url;
      entry.error = undefined;
      publish(entry);
    });
    contents.on('did-navigate', () => {
      entry.navigationUrl = undefined;
      publish(entry);
    });
    contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      entry.error = 'load-failed';
      publish(entry);
    });
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (!isMainFrame) return;
      entry.navigationUrl = undefined;
      publish(entry);
    });
    contents.on('destroyed', () => {
      if (pages.get(input.page.pageId) !== entry) return;
      if (display?.pageId === input.page.pageId) detach();
      pages.delete(input.page.pageId);
      if (selected.get(input.page.sessionId)?.pageId === input.page.pageId)
        selected.delete(input.page.sessionId);
      options.changed({ ...entry.page, status: 'suspended' });
    });
    try {
      const creatingRun = input.runId ?? `create:${input.page.pageId}`;
      controller.acquire(creatingRun);
      await controller.execute(creatingRun, async (_send, check) => {
        await contents.loadURL('about:blank');
        check();
        await controller.initialize();
        check();
      });
      if (!displayHints.has(input.page.sessionId)) suggestDisplay(entry);
      return { page: snapshot(entry) };
    } catch (error) {
      await close(entry);
      throw error;
    } finally {
      controller.revoke();
    }
  }

  async function request(input: BrowserHostRequest): Promise<BrowserHostReply> {
    if (input.action === 'control-state') {
      if (revokedRuns.has(input.runId)) return { control: { state: 'revoked' } };
      if (clearing) return { control: { state: 'unavailable' } };
      const binding = selected.get(input.sessionId);
      const entry = binding && pages.get(binding.pageId);
      if (!binding || !entry || entry.controller.contents.isDestroyed() || !entry.controller.owner)
        return { control: { state: 'not-acquired' } };
      if (binding.runId !== input.runId || entry.controller.owner !== input.runId)
        return { control: { state: 'busy' } };
      return { control: { state: 'owned', pageId: binding.pageId } };
    }
    if (input.action === 'state')
      return {
        ...(displayHints.has(input.sessionId)
          ? { display: displayHints.get(input.sessionId)! }
          : {}),
        states: [...pages.values()]
          .filter(
            (entry) =>
              entry.page.sessionId === input.sessionId && !entry.controller.contents.isDestroyed(),
          )
          .map((entry) => ({
            pageId: entry.page.pageId,
            controlled: Boolean(entry.controller.owner),
            loading: entry.controller.contents.isLoadingMainFrame(),
            zoomPercent: Math.round(entry.controller.contents.getZoomFactor() * 100),
            ...(entry.error ? { error: entry.error } : {}),
          })),
      };
    if (input.action === 'origins') {
      const pageId = 'pageId' in input.input ? input.input.pageId : undefined;
      if (!pageId) return { origins: [] };
      return { origins: required(input.sessionId, pageId).controller.actionOrigins(input.input) };
    }
    if (input.action === 'assist') {
      const entry = required(input.sessionId, input.pageId);
      if (entry.controller.owner !== input.runId || entry.controller.executing)
        throw new BrowserError('browser-control-required');
      entry.controller.revoke();
      entry.authorizationVersion++;
      entry.full = false;
      entry.origins.clear();
      entry.authorizationRunId = undefined;
      entry.manual = true;
      unlockWebview(entry);
      selected.delete(input.sessionId);
      suggestDisplay(entry);
      updateShield();
      return {};
    }
    if (input.action === 'revoke') {
      if (input.ifControllingPageId) {
        const target = pages.get(input.ifControllingPageId);
        if (!target || target.page.sessionId !== input.sessionId) return {};
        const lock = pendingControl.get(input.sessionId);
        // 用户新页初始化时也会暂时占用控制器，但没有助手运行身份。
        const runId =
          lock?.entry === target
            ? lock.runId
            : target.controller.owner && target.authorizationRunId;
        if (!runId) return {};
        return request({ action: 'revoke', sessionId: input.sessionId, runId, manual: true });
      }
      const fences: Promise<void>[] = [];
      if (input.permanent && input.runId)
        revokedRuns.set(input.runId, input.finished ? Date.now() + 60_000 : Infinity);
      if (options.webview) {
        fences.push(
          options.webview.cancelPending({
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            ...(input.runId ? { runId: input.runId } : {}),
          }),
        );
        for (const [sessionId, lock] of pendingControl)
          if (
            (!input.sessionId || input.sessionId === sessionId) &&
            (!input.runId || input.runId === lock.runId)
          ) {
            pendingControl.delete(sessionId);
            if (input.manual) revokedRuns.set(lock.runId, Infinity);
            unlockWebview(lock.entry);
          }
      }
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
          unlockWebview(entry);
          entry.authorizationVersion++;
          entry.full = false;
          entry.origins.clear();
          entry.authorizationRunId = undefined;
          entry.manual = input.manual ?? false;
          entry.touched = Date.now();
          if (selected.get(entry.page.sessionId)?.pageId === entry.page.pageId)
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
      popups.clear();
      try {
        await Promise.all([
          ...[...pages.values()].map(close),
          ...(options.webview ? [options.webview.cancelPending()] : []),
        ]);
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
    if (input.action === 'popup') {
      const ticket = popups.get(input.token);
      popups.delete(input.token);
      const valid = () =>
        ticket &&
        !clearing &&
        ticket.generation === networkGeneration &&
        pages.get(ticket.source.page.pageId) === ticket.source &&
        ticket.source.authorizationVersion === ticket.version &&
        ticket.source.page.sessionId === input.page.sessionId &&
        ticket.source.page.profileId === input.page.profileId &&
        ticket.url === input.page.url &&
        (!ticket.source.authorizationRunId || !revokedRuns.has(ticket.source.authorizationRunId));
      if (!ticket || !valid()) throw new BrowserError('browser-popup-expired');
      const source = ticket.source;
      const runId = source.authorizationRunId;
      await request({ action: 'create', page: input.page, ...(runId ? { runId } : {}) });
      const entry = required(input.page.sessionId, input.page.pageId);
      if (!valid()) {
        await close(entry);
        throw new BrowserError('browser-popup-expired');
      }
      entry.origins = new Set(source.origins);
      entry.full = source.full;
      entry.manual = source.manual ?? false;
      entry.authorizationRunId = runId;
      startNavigation(entry, ticket.url);
      if (ticket.foreground) suggestDisplay(entry);
      return { page: snapshot(entry) };
    }
    if (input.action === 'create') {
      if (!options.webview) return createPage(input);
      const pending = creating.get(input.page.pageId);
      if (pending) {
        if (pending.sessionId !== input.page.sessionId)
          throw new BrowserError('browser-owner-mismatch');
        return pending.task;
      }
      const task = createPage(input);
      creating.set(input.page.pageId, { sessionId: input.page.sessionId, task });
      try {
        return await task;
      } finally {
        creating.delete(input.page.pageId);
      }
    }
    if (input.action === 'close') {
      await options.webview?.cancelPending({ pageId: input.pageId, sessionId: input.sessionId });
      if (pages.has(input.pageId)) await close(required(input.sessionId, input.pageId));
      return {};
    }
    if (input.action === 'zoom') {
      const entry = required(input.sessionId, input.pageId);
      if (entry.controller.owner) throw new BrowserError('browser-control-busy');
      entry.controller.contents.setZoomFactor(input.zoomPercent / 100);
      entry.controller.invalidate();
      return request({ action: 'state', sessionId: input.sessionId });
    }
    if (input.action === 'stop') {
      if (!pages.has(input.pageId)) return {};
      const entry = required(input.sessionId, input.pageId);
      entry.navigationVersion++;
      entry.controller.contents.stop();
      entry.navigationUrl = undefined;
      entry.error = undefined;
      entry.controller.invalidate();
      publish(entry);
      return { page: snapshot(entry) };
    }
    if (input.action === 'open') {
      if (input.runId && revokedRuns.has(input.runId))
        throw new BrowserError('browser-control-revoked');
      const entry = required(input.sessionId, input.pageId);
      if (
        input.manual &&
        (entry.controller.owner || pendingControl.get(input.sessionId)?.entry === entry)
      )
        throw new BrowserError('browser-control-busy');
      const origin = browserOrigin(input.url);
      if (origin !== 'about:blank' && !input.full && !input.origins.includes(origin))
        throw new BrowserError('browser-origin-approval-required');
      entry.origins = new Set(input.origins);
      entry.full = input.full;
      entry.manual = input.manual ?? false;
      entry.authorizationRunId = input.runId;
      entry.authorizationVersion++;
      if (input.manual) {
        startNavigation(entry, input.url);
        return { page: snapshot(entry) };
      }
      const temporaryRun = input.runId ?? `open:${input.pageId}`;
      entry.controller.acquire(temporaryRun);
      try {
        await entry.controller.execute(temporaryRun, async (_send, check) => {
          await entry.controller.contents.loadURL(input.url);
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
      if (options.webview && entry.controller.owner !== runId) {
        const checkOrigin = () => {
          const origin = browserOrigin(entry.controller.contents.getURL() || 'about:blank');
          if (origin !== 'about:blank' && !input.full && !input.origins.includes(origin))
            throw new BrowserError('browser-origin-approval-required');
        };
        checkOrigin();
        if (entry.controller.owner || pendingControl.has(sessionId))
          throw new BrowserError('browser-control-busy');
        // A lease can start only after the trusted preload has fenced human input.
        const lock = { runId, entry };
        pendingControl.set(sessionId, lock);
        try {
          await options.webview.setInputBlocked(pageId, true);
          if (
            pendingControl.get(sessionId) !== lock ||
            clearing ||
            revokedRuns.has(runId) ||
            pages.get(pageId) !== entry ||
            entry.controller.contents.isDestroyed()
          )
            throw new BrowserError('browser-control-revoked');
          checkOrigin();
          entry.controller.acquire(runId);
        } catch (error) {
          if (pendingControl.get(sessionId) === lock) unlockWebview(entry);
          throw error;
        } finally {
          if (pendingControl.get(sessionId) === lock) pendingControl.delete(sessionId);
        }
      } else {
        entry.controller.acquire(runId);
      }
      if (binding && binding.pageId !== pageId) {
        const previous = pages.get(binding.pageId);
        previous?.controller.revoke();
        if (previous) unlockWebview(previous);
      }
      selected.set(sessionId, { runId, pageId });
      suggestDisplay(entry);
      updateShield();
    } else if (binding?.runId !== runId || binding.pageId !== pageId)
      throw new BrowserError('browser-control-required');
    entry.full = input.full;
    entry.authorizationRunId = runId;
    entry.origins = new Set(input.origins);
    entry.blocked = undefined;
    entry.controller.authorize(input.origins, input.full);
    entry.popupRequested = undefined;
    entry.manual = false;
    const origin = browserOrigin(entry.controller.contents.getURL() || 'about:blank');
    if (origin !== 'about:blank' && !input.full && !entry.origins.has(origin))
      throw new BrowserError('browser-origin-approval-required');
    if (controls)
      return {
        result: {
          type: 'browser',
          action: 'control',
          pageId,
          content: 'Control acquired. The sidebar can follow this page while open.',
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
          await entry.controller.contents.loadURL(args.url);
        } else if (args.action === 'reload') entry.controller.contents.reload();
        else if (args.action === 'back' && entry.controller.contents.navigationHistory.canGoBack())
          entry.controller.contents.navigationHistory.goBack();
        else if (
          args.action === 'forward' &&
          entry.controller.contents.navigationHistory.canGoForward()
        )
          entry.controller.contents.navigationHistory.goForward();
        else throw new BrowserError('browser-navigation-unavailable');
        check();
      });
    } else if (tool === 'BrowserRead')
      return {
        result: { ...(await entry.controller.read(runId, args)), pageId },
        page: snapshot(entry),
      };
    else if (tool === 'BrowserInspect')
      return { result: { ...(await entry.controller.inspect(runId, args)), pageId } };
    else if (tool === 'BrowserAct') {
      if (!input.interactive) throw new BrowserError('browser-interaction-approval-required');
      // Sensitive actions follow browser settings, independently of approval mode.
      // Never accept these switches from a model argument or a previous page grant.
      await entry.controller.act(runId, args, input.sensitiveActions);
    } else if (tool === 'BrowserScreenshot')
      return { png: await entry.controller.screenshot(runId), page: snapshot(entry) };
    else if (tool === 'BrowserWait' && 'condition' in args) {
      const deadline = Date.now() + args.timeoutMs;
      while (true) {
        const value = entry.controller.contents.getURL();
        const ready =
          args.condition === 'loaded'
            ? !entry.controller.contents.isLoadingMainFrame()
            : args.condition === 'text'
              ? args.value && (await entry.controller.containsText(runId, args.value))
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
          : entry.popupRequested
            ? `New tab requested: ${entry.popupRequested}. Use BrowserTabs list, then BrowserControl select to operate it.`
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
        input.pageId && (input.bounds || options.webview)
          ? required(input.sessionId, input.pageId)
          : undefined;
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
      if (!input.pageId || !entry || !window || window.isDestroyed()) return;
      if (options.webview) {
        options.webview.show(input.pageId);
        display = { pageId: input.pageId, window };
        return;
      }
      if (!entry.view || !input.bounds) return;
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
      await Promise.all([
        ...[...pages.values()].map(close),
        ...(options.webview ? [options.webview.dispose()] : []),
      ]);
      if (shield && !shield.webContents.isDestroyed())
        shield.webContents.close({ waitForBeforeUnload: false });
      profiles.clear();
    },
  };
}
