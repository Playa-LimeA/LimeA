import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import type { App } from 'electron';
import type { WindowManager } from '../windows/window-manager.ts';
import { registerLifecycle } from './app-lifecycle.ts';
import { createStartupState } from './startup-state.ts';

class TestApp extends EventEmitter {
  attempts: boolean[] = [];
  finalQuits = 0;

  quit() {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    this.emit('before-quit', event);
    this.attempts.push(event.defaultPrevented);
    if (!event.defaultPrevented) {
      this.finalQuits += 1;
      this.emit('will-quit');
    }
  }
}

// 宿主只需要 on/removeListener/quit 三个能力，其余窗口能力在退出路径上不会被调用。
function createWindowManager(openOrFocus: () => Promise<void>): WindowManager {
  return {
    getMainWindow: () => undefined,
    getWindowState: () => ({ isMaximized: false }),
    minimize: () => {},
    toggleMaximize: () => ({ isMaximized: false }),
    close: () => {},
    onWindowStateChanged: () => () => {},
    openOrFocus,
    dispose: async () => {},
  };
}

test('退出等待异步清理，重复请求共用一次清理，最终退出不被再次拦截', async () => {
  const app = new TestApp() as TestApp & Pick<App, 'on' | 'removeListener' | 'quit'>;
  const startup = createStartupState();
  startup.setPhase('shell-ready');
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let cleanups = 0;
  let activations = 0;
  const failures: unknown[] = [];
  const { unregister } = registerLifecycle({
    app,
    startup,
    windows: createWindowManager(async () => {
      activations += 1;
    }),
    async disposeHost() {
      cleanups += 1;
      entered.resolve();
      await release.promise;
    },
    onActivationFailure: async (error) => {
      failures.push(error);
    },
    onShutdownFailure: (error) => {
      failures.push(error);
    },
  });

  try {
    app.emit('window-all-closed');
    assert.equal(startup.getSnapshot().phase, 'shell-ready');
    assert.deepEqual(app.attempts, []);

    app.quit();
    app.quit();
    assert.equal(startup.getSnapshot().phase, 'quitting');
    await entered.promise;
    app.emit('activate');
    app.emit('window-all-closed');
    app.quit();
    startup.setPhase('shell-ready');
    assert.equal(startup.getSnapshot().phase, 'quitting');
    assert.equal(activations, 0);
    assert.equal(cleanups, 1);
    assert.equal(app.finalQuits, 0);
    assert.deepEqual(app.attempts, [true, true, true]);
    assert.equal(app.listenerCount('before-quit'), 1);

    release.resolve();
    await setImmediate();
    assert.deepEqual(app.attempts, [true, true, true, false]);
    assert.equal(app.finalQuits, 1);
    assert.equal(cleanups, 1);
    assert.deepEqual(failures, []);
    assert.equal(app.listenerCount('before-quit'), 0);
    assert.equal(app.listenerCount('activate'), 0);
    assert.equal(app.listenerCount('will-quit'), 0);
  } finally {
    release.resolve();
    unregister();
  }
});

test('同步抛错和异步清理失败均走失败处理，不放行成功退出', async () => {
  for (const synchronous of [true, false]) {
    const app = new TestApp() as TestApp & Pick<App, 'on' | 'removeListener' | 'quit'>;
    const startup = createStartupState();
    const expected = new Error('cleanup failed');
    const failures: unknown[] = [];
    const { unregister } = registerLifecycle({
      app,
      startup,
      windows: createWindowManager(async () => {}),
      disposeHost() {
        if (synchronous) throw expected;
        return Promise.reject(expected);
      },
      onActivationFailure: async () => {},
      onShutdownFailure: (error) => {
        failures.push(error);
      },
    });
    try {
      app.quit();
      await setImmediate();
      assert.deepEqual(failures, [expected]);
      assert.equal(app.finalQuits, 0);
      assert.equal(startup.getSnapshot().phase, 'quitting');
      assert.deepEqual(app.attempts, [true]);
    } finally {
      unregister();
    }
  }
});

test('explicit update quit runs once after successful cleanup; normal quit wins a late request', async () => {
  for (const explicit of [true, false]) {
    const app = new TestApp() as TestApp & Pick<App, 'on' | 'removeListener' | 'quit'>;
    const startup = createStartupState();
    startup.setPhase('shell-ready');
    const cleanup = Promise.withResolvers<void>();
    const steps: string[] = [];
    const lifecycle = registerLifecycle({
      app,
      startup,
      windows: createWindowManager(async () => {}),
      async disposeHost() {
        steps.push('cleanup');
        await cleanup.promise;
      },
      onActivationFailure: async (error) => assert.fail(String(error)),
      onShutdownFailure: (error) => assert.fail(String(error)),
    });
    try {
      const handoff = async () => {
        steps.push('install');
      };
      if (explicit) assert.equal(lifecycle.quitForUpdate(handoff), true);
      else app.quit();
      assert.equal(lifecycle.quitForUpdate(handoff), false);
      await setImmediate();
      assert.deepEqual(steps, ['cleanup']);
      cleanup.resolve();
      await setImmediate();
      assert.deepEqual(steps, explicit ? ['cleanup', 'install'] : ['cleanup']);
      assert.equal(app.finalQuits, 1);
    } finally {
      cleanup.resolve();
      lifecycle.unregister();
    }
  }
});
