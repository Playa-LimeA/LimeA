import type { BrowserWindow, WebContents } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { z } from 'zod';
import type {
  PluginWindowBinding,
  PluginWindowInvalidation,
  PluginWindowRequest,
  PluginWindowTarget,
  PluginWindowResult,
  PluginWindowInit,
} from '../../shared/contracts/plugin-windows.ts';
import { WINDOW_IPC } from '../../shared/protocol/plugin-window-ipc.ts';
import { createWindowStateStore } from './window-state-store.ts';
import {
  resolveWindowPlacement,
  type WindowBounds,
  type WindowPlacement,
} from './window-placement.ts';

type Host = { window: BrowserWindow; dispose(): void };
interface Options {
  root: string;
  isQuitting(): boolean;
  resolve(target: PluginWindowTarget): Promise<PluginWindowBinding | null>;
  areas(): { displays: WindowBounds[]; primary: WindowBounds };
  create(
    binding: PluginWindowBinding,
    placement: WindowPlacement,
    origin: string,
    live: () => boolean,
  ): Host;
  onError(error: unknown): void;
}
type Failure = Extract<PluginWindowResult, { ok: false }>['code'];
const failed = (code: Failure): PluginWindowResult => ({ ok: false, code });
const deadline = 15000;
const maxWindows = 8;

export function createPluginWindows(options: Options) {
  type Instance = ReturnType<typeof createInstance>;
  const instances = new Map<string, Instance>();
  const pending = new Set<{ activationId: string; cancel(): void }>();
  const removals = new Set<Promise<void>>();
  let disposed = false;
  const quitting = () => disposed || options.isQuitting();
  const owns = (instance: Instance) => instances.get(instance.key) === instance;

  function createInstance(
    key: string,
    binding: PluginWindowBinding,
    request: PluginWindowRequest,
    sourceLive: () => boolean,
  ) {
    const { windowId, pluginId, activationId, installationId, descriptor } = binding;
    const target = { windowId, pluginId, activationId };
    const origin = 'limea-plugin-window://' + randomUUID();
    const url = origin + '/host/index.html';
    const store = createWindowStateStore(
      join(
        options.root,
        z.uuid().parse(installationId),
        createHash('sha256').update(windowId).digest('hex') + '.json',
      ),
      options.onError,
    );
    const result = Promise.withResolvers<PluginWindowResult>();
    const closed = Promise.withResolvers<void>();
    let host: Host | undefined;
    let maximize = false;
    let closing = false,
      finishing = false,
      shown = false,
      initialized = false,
      mounted = false,
      loaded = false;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => close('load-failed'), deadline);
    const live = (): boolean => !closing && !quitting() && owns(instance);
    const area = (saved: Parameters<typeof resolveWindowPlacement>[0]) => {
      const { displays, primary } = options.areas();
      return resolveWindowPlacement(saved, displays, primary, descriptor);
    };
    function remember() {
      const win = host?.window;
      if (!shown || !win || win.isDestroyed() || win.isMinimized()) return;
      store.save({ version: 1, bounds: win.getNormalBounds(), isMaximized: win.isMaximized() });
    }
    function fit() {
      const win = host?.window;
      if (!win || !live() || win.isDestroyed() || win.isMaximized() || win.isMinimized()) return;
      const bounds = win.getNormalBounds();
      const next = area({ version: 1, bounds, isMaximized: false });
      win.setMinimumSize(next.minWidth, next.minHeight);
      win.setBounds(next.bounds);
    }
    function finish() {
      if (finishing) return;
      finishing = true;
      closing = true;
      clearTimeout(timer);
      clearTimeout(closeTimer);
      result.resolve(failed('canceled'));
      try {
        if (host && !host.window.isDestroyed()) host.window.destroy();
      } catch (error) {
        options.onError(error);
      }
      try {
        host?.dispose();
      } catch (error) {
        options.onError(error);
      }
      void store
        .dispose()
        .catch(options.onError)
        .finally(() => {
          if (owns(instance)) instances.delete(key);
          closed.resolve();
        });
    }
    function close(reason: Failure = 'canceled') {
      if (closing) return;
      closing = true;
      clearTimeout(timer);
      result.resolve(failed(reason));
      const win = host?.window;
      if (!win || win.isDestroyed()) return finish();
      try {
        remember();
        win.hide();
        if (!initialized || win.webContents.isDestroyed()) return finish();
        closeTimer = setTimeout(finish, 500);
        win.webContents.send(WINDOW_IPC.event, 'dispose');
      } catch {
        finish();
      }
    }
    function show(win: BrowserWindow) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    async function reveal() {
      if (!loaded || !mounted || !live()) return;
      try {
        const active = await options.resolve(target);
        if (!live() || !sourceLive()) return close();
        if (active?.installationId !== installationId || active.digest !== binding.digest)
          return close('unavailable');
        const win = host!.window;
        shown = true;
        clearTimeout(timer);
        if (maximize) win.maximize();
        show(win);
        remember();
        result.resolve({ ok: true, value: 'opened' });
      } catch {
        close('load-failed');
      }
    }
    async function start() {
      try {
        const saved = await store.read();
        if (!live() || !sourceLive()) return close();
        const placement = area(saved);
        maximize = placement.isMaximized;
        host = options.create(binding, placement, origin, live);
        const win = host.window;
        const visibility = () => {
          if (live() && initialized && !win.isDestroyed() && !win.webContents.isDestroyed())
            win.webContents.send(
              WINDOW_IPC.event,
              win.isVisible() && !win.isMinimized() ? 'visible' : 'hidden',
            );
        };
        win.on('show', visibility);
        win.on('hide', visibility);
        win.on('minimize', visibility);
        win.on('restore', visibility);
        win.on('restore', fit);
        win.on('unmaximize', fit);
        win.on('resize', remember);
        win.on('move', remember);
        win.on('maximize', remember);
        win.on('unmaximize', remember);
        win.on('close', (event) => {
          event.preventDefault();
          close();
        });
        win.once('closed', finish);
        win.webContents.once('render-process-gone', () => {
          close('load-failed');
          finish();
        });
        win.webContents.on('did-start-navigation', (details) => {
          if (initialized && details.isMainFrame && !details.isSameDocument) close('load-failed');
        });
        await win.loadURL(url);
        if (!live()) return;
        loaded = true;
        void reveal();
      } catch (error) {
        options.onError(error);
        close('load-failed');
      }
    }
    const instance = {
      key,
      target,
      installationId,
      url,
      live,
      fit,
      start,
      close,
      closed: closed.promise,
      get closing() {
        return closing;
      },
      get contents() {
        return host && !host.window.isDestroyed() ? host.window.webContents : undefined;
      },
      open(): Promise<PluginWindowResult> {
        if (shown && live() && host && !host.window.isDestroyed()) {
          show(host.window);
          return Promise.resolve({ ok: true, value: 'focused' });
        }
        return result.promise;
      },
      init(): PluginWindowInit {
        if (!live() || initialized) throw new Error('unavailable');
        initialized = true;
        return {
          windowId,
          language: request.language,
          theme: request.theme,
          entry: descriptor.entry,
        };
      },
      ready(success: boolean) {
        if (!live() || !initialized || mounted) return;
        if (!success) return close('load-failed');
        mounted = true;
        void reveal();
      },
      disposed() {
        if (closing) finish();
      },
    };
    return instance;
  }

  async function open(
    request: PluginWindowRequest,
    sourceLive: () => boolean,
  ): Promise<PluginWindowResult> {
    const { pluginId, windowId, activationId } = request;
    const cancellation = Promise.withResolvers<null>();
    let canceled = false;
    const attempt = {
      activationId,
      cancel() {
        canceled = true;
        cancellation.resolve(null);
      },
    };
    pending.add(attempt);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      while (!quitting() && !canceled && sourceLive()) {
        const binding = await Promise.race([
          options.resolve({ pluginId, windowId, activationId }),
          cancellation.promise,
          new Promise<null>((resolve) => {
            timeout = setTimeout(() => resolve(null), deadline);
          }),
        ]);
        clearTimeout(timeout);
        if (quitting() || canceled || !sourceLive()) return failed('canceled');
        if (!binding) return failed('unavailable');
        const key = binding.installationId + ':' + windowId;
        const existing = instances.get(key);
        if (existing) {
          if (existing.closing || existing.target.activationId !== activationId) {
            existing.close();
            await existing.closed;
            continue;
          }
          return existing.open();
        }
        if (instances.size >= maxWindows) return failed('limit-reached');
        const instance = createInstance(key, binding, request, sourceLive);
        instances.set(key, instance);
        void instance.start();
        return instance.open();
      }
      return failed('canceled');
    } catch (error) {
      options.onError(error);
      return failed('load-failed');
    } finally {
      clearTimeout(timeout);
      pending.delete(attempt);
    }
  }
  function closeAll() {
    for (const attempt of pending) attempt.cancel();
    for (const instance of instances.values()) instance.close();
  }
  function invalidate(change: PluginWindowInvalidation) {
    if (change.type === 'revoke') {
      for (const attempt of pending)
        if (attempt.activationId === change.activationId) attempt.cancel();
      for (const i of instances.values())
        if (i.target.activationId === change.activationId) i.close('unavailable');
      return;
    }
    if (!z.uuid().safeParse(change.installationId).success) return;
    const old = [...instances.values()].filter((i) => i.installationId === change.installationId);
    for (const i of old) i.close();
    const removal = Promise.all(old.map((i) => i.closed))
      .then(() => rm(join(options.root, change.installationId), { recursive: true, force: true }))
      .catch(options.onError);
    removals.add(removal);
    void removal.finally(() => removals.delete(removal));
  }
  return {
    open,
    invalidate,
    closeAll,
    fit() {
      for (const i of instances.values()) i.fit();
    },
    owner(sender: WebContents) {
      return [...instances.values()].find((i) => i.contents === sender);
    },
    async dispose() {
      disposed = true;
      closeAll();
      await Promise.all([...Array.from(instances.values(), (i) => i.closed), ...removals]);
    },
  };
}
export type PluginWindows = ReturnType<typeof createPluginWindows>;
