import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, lstat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { CAPABILITIES } from './dsh/capabilities.ts';
import { files } from './dsh/integrity.ts';
import { NativeClient } from './dsh/native-client.ts';
import { subprocess } from './dsh/subprocess.ts';
import { WindowsNativeRuntime } from './dsh/native-runtime.ts';
import {
  ActionResult,
  SystemInputRequest,
  CapabilitiesResult,
  AppResult,
  WindowsResult,
  StateResult,
  NativeScreenshotResult,
  Request,
} from './dsh/protocol.ts';
import { z } from 'zod';
import type { JsonValue } from '../../shared/contracts/json.ts';
export async function clearComputerCache(dir: string) {
  await mkdir(dir, { recursive: true });
  if ((await lstat(dir)).isSymbolicLink()) throw Error('组件目录不可用');
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (
      entry.isDirectory() &&
      !entry.isSymbolicLink() &&
      /^limea-computer-[a-zA-Z0-9]{6}$/.test(entry.name)
    )
      await rm(join(dir, entry.name), { recursive: true, force: true, maxRetries: 2 }).catch(
        () => {},
      );
  }
}
export async function openNative(root: string, signal: AbortSignal, dir = tmpdir()) {
  const cwd = await mkdtemp(join(dir, 'limea-computer-'));
  const owner = { subprocess };
  const runtime = new WindowsNativeRuntime(owner, 25);
  let client: NativeClient | undefined;
  async function dispose() {
    try {
      await client?.dispose();
    } finally {
      try {
        await runtime.dispose();
      } finally {
        await rm(cwd, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
      }
    }
  }
  try {
    for (const [file, hash] of Object.entries(files)) {
      signal.throwIfAborted();
      const data = await readFile(join(root, file));
      if (createHash('sha256').update(data).digest('hex') !== hash)
        throw Error('组件完整性检查失败');
      const target = join(cwd, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data, { flag: 'wx' });
    }
    const config = {
      helperPath: join(cwd, 'dsh-cua-windows.exe'),
      cwd,
      timeoutMs: 15000,
      connectTimeoutMs: 15000,
      axTimeoutMs: 10000,
      screenshotTimeoutMs: 10000,
      graceMs: 3500,
      textEventIntervalMs: 0,
      maxClickHoldMs: 5000,
      maxRequestBytes: 1048576,
      maxResponseBytes: 33554432,
      recentActivityWindowMs: 'off',
      inputGap: {
        show: 'off',
        activate: { quietForMs: 1000, maxWaitMs: 4000, events: 'keyboard' },
        useSystemInput: { quietForMs: 500, maxWaitMs: 80, events: 'all' },
      },
    } as const;
    const channel = runtime.connect(config);
    const native = (client = new NativeClient(owner, config, () => channel));
    const request = (method: string, params: Record<string, JsonValue>, abort: AbortSignal) =>
      native.request(method, params, AbortSignal.any([abort, AbortSignal.timeout(15000)]));
    async function ready(abort: AbortSignal) {
      z.object({ sessionLocked: z.literal(false) }).parse(
        await request('getCapabilities', {}, abort),
      );
    }
    await ready(signal);
    return {
      dispose,
      done: channel.done,
      ready,
      async bind(selector: string, windowId: string, abort: AbortSignal) {
        const { appHandle, running } = AppResult.parse(
          await request('getApp', { selector }, abort),
        );
        if (
          !running ||
          !WindowsResult.parse(await request('listWindows', { appHandle }, abort)).some(
            (w) => w.windowId === windowId && w.isOnScreen,
          )
        )
          throw Error('窗口不可用');
        const target = { appHandle, windowId };
        return {
          async read(signal: AbortSignal) {
            const state = StateResult.parse(
              await request(
                'getState',
                { ...target, maxElements: 800, maxDepth: 24, details: true },
                signal,
              ),
            );
            if (state.windowId !== windowId || state.appHandle !== appHandle)
              throw Error('窗口已变更');
            return state;
          },
          async screenshot(signal: AbortSignal) {
            const img = NativeScreenshotResult.parse(await request('screenshot', target, signal));
            if (img.windowId !== windowId || img.coordinateSpace !== 'window-pixels')
              throw Error('窗口已变更');
            return img;
          },
          async system(
            method: 'pressKey' | 'click' | 'mouseMove',
            args: Record<string, JsonValue>,
            signal: AbortSignal,
            check: () => void,
          ) {
            const runtime = z
              .object({
                permissions: z.object({
                  accessibility: z.literal(true),
                  screenRecording: z.literal(true),
                }),
                sessionLocked: z.literal(false),
                systemInput: z.literal(true).optional(),
              })
              .parse(await request('getCapabilities', {}, signal));
            const capabilities = CapabilitiesResult.parse({ ...CAPABILITIES, ...runtime });
            if (
              !capabilities.systemInput ||
              capabilities.sessionLocked !== false ||
              !capabilities.methods.includes(method) ||
              (method === 'pressKey' && !capabilities.keyboard.includes('window'))
            )
              throw Error('原生组件不支持此前台操作');
            const params = { ...target, ...args, useSystemInput: true };
            SystemInputRequest.parse({ method, params });
            check();
            const result = ActionResult.parse(await request(method, params, signal));
            if (!result.dispatched || result.foregroundChanged === true)
              throw Error('未能确认派发');
          },
          act(
            method: 'invoke' | 'setValue' | 'pressKey' | 'click',
            args: Record<string, JsonValue>,
            signal: AbortSignal,
          ) {
            if (!['invoke', 'setValue', 'pressKey', 'click'].includes(method))
              throw Error('不支持的操作');
            const params = { ...target, ...args };
            Request.parse({ method, params });
            return request(method, params, signal);
          },
        };
      },
    };
  } catch (error) {
    await dispose().catch(() => {});
    throw error;
  }
}
export type Native = Awaited<ReturnType<typeof openNative>>;
export type NativeWindow = Awaited<ReturnType<Native['bind']>>;
