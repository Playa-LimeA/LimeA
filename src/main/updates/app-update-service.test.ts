import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import { createAppUpdateService } from './app-update-service.ts';
import { createInstallAttemptStore } from './install-attempt.ts';
import type { VerifiedUpdate, WindowsUpdaterPort } from './windows-updater.ts';

function release(source: CharacterMarketSource): VerifiedUpdate {
  return {
    schemaVersion: 1,
    source,
    channel: 'stable',
    version: '0.2.0',
    platform: 'win32',
    arch: 'x64',
    artifactUrl: 'https://example.invalid/setup.exe',
    size: 100,
    sha512: '',
    releaseDate: '2026-12-01T12:00:00Z',
    notes: 'Test release',
  };
}

async function fixture(
  t: TestContext,
  overrides: Partial<WindowsUpdaterPort> = {},
  beforeReconcile?: Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-update-service-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const attempts = createInstallAttemptStore(join(directory, 'attempt.json'));
  let source: CharacterMarketSource = 'github';
  let admitted = true;
  let afterCleanup: (() => Promise<void>) | undefined;
  const services = createAppUpdateService({
    currentVersion: '0.1.0',
    updater: {
      check: async (selected) => release(selected),
      download: async () => 'cached-setup.exe',
      verifyInstaller: async () => {},
      install: () => true,
      ...overrides,
    },
    readSource: async () => source,
    releasePage: (selected) => new URL(`https://${selected}.com/project/releases`),
    openExternal: async () => {},
    confirmInstall: async () => true,
    quitForUpdate(action) {
      if (admitted) afterCleanup = action;
      return admitted;
    },
    attempts: {
      ...attempts,
      async reconcile(version) {
        await beforeReconcile;
        return attempts.reconcile(version);
      },
    },
    publish: () => {},
    log: () => {},
    shutdownTimeoutMs: 10,
  });

  if (!beforeReconcile) await services.getState();
  return {
    services,
    attempts,
    performHandoff: () => afterCleanup?.(),
    hasHandoff: () => Boolean(afterCleanup),
    denyQuit: () => {
      admitted = false;
    },
    setSource(next: CharacterMarketSource) {
      source = next;
      services.sourceChanged(next);
    },
    request: (action: Parameters<typeof services.request>[0]) =>
      services.request(action, () => true),
  };
}

test('switching source discards a late check and immediately allows a check from the new source', async (t) => {
  const first = Promise.withResolvers<VerifiedUpdate>();
  const sources: CharacterMarketSource[] = [];
  const f = await fixture(t, {
    check(source) {
      sources.push(source);
      return source === 'github' ? first.promise : Promise.resolve(release(source));
    },
  });

  const oldCheck = f.request('check');
  await setImmediate();
  f.setSource('gitcode');
  assert.equal((await f.services.getState()).phase, 'idle');
  const newCheck = f.request('check');
  first.resolve(release('github'));
  assert.equal((await oldCheck).release, undefined);
  assert.equal((await newCheck).release?.source, 'gitcode');
  assert.deepEqual(sources, ['github', 'gitcode']);
});

test('canceling a pinned download after changing the source discards the old candidate', async (t) => {
  const entered = Promise.withResolvers<void>();
  const f = await fixture(t, {
    download(manifest, signal) {
      assert.equal(manifest.source, 'github');
      entered.resolve();
      return new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });

  await f.request('check');
  const download = f.request('download');
  await entered.promise;
  f.setSource('gitcode');
  assert.equal((await f.services.getState()).release?.source, 'github');
  assert.equal((await f.request('cancel')).phase, 'canceling');
  assert.equal((await download).phase, 'idle');
  assert.equal((await f.services.getState()).release, undefined);
  assert.equal((await f.request('check')).release?.source, 'gitcode');
});

test('reads back an explicit intent before shutdown and rejects a cache changed during cleanup', async (t) => {
  let integrityChecks = 0;
  let installs = 0;
  const f = await fixture(t, {
    async verifyInstaller() {
      integrityChecks += 1;
      if (integrityChecks === 3) throw new Error('file changed during shutdown');
    },
    install() {
      installs += 1;
      return true;
    },
  });

  await f.request('check');
  assert.equal((await f.request('download')).phase, 'ready');
  assert.equal((await f.request('install')).phase, 'installing');
  assert.equal(installs, 0);
  await f.services.dispose();
  await f.performHandoff();
  assert.equal(integrityChecks, 3);
  assert.equal(installs, 0);
  assert.deepEqual(await f.attempts.reconcile('0.1.0'), { status: 'incomplete', version: '0.2.0' });
  assert.equal(await f.attempts.reconcile('0.1.0'), undefined);
});

test('an already admitted ordinary quit leaves no pending install intent', async (t) => {
  const f = await fixture(t);
  f.denyQuit();
  await f.request('check');
  await f.request('download');
  assert.equal((await f.request('install')).phase, 'ready');
  assert.equal(await f.attempts.reconcile('0.1.0'), undefined);
  assert.equal(await f.performHandoff(), undefined);
});

test('ordinary exit waits a bounded time for cancellation and does not hand off an installer', async (t) => {
  const entered = Promise.withResolvers<AbortSignal>();
  const finish = Promise.withResolvers<string>();
  const f = await fixture(t, {
    download(_manifest, signal) {
      entered.resolve(signal);
      return finish.promise;
    },
    install() {
      assert.fail('An ordinary quit must not install an update');
    },
  });
  t.after(() => finish.resolve('unused.exe'));
  await f.request('check');
  const download = f.request('download');
  const signal = await entered.promise;
  const shutdown = f.services.dispose();
  assert.equal(signal.aborted, true);
  await assert.rejects(shutdown, /timed out/);
  finish.resolve('unused.exe');
  await download;
  assert.equal(await f.attempts.reconcile('0.1.0'), undefined);
});

test('a new install intent waits for startup reconciliation to finish', async (t) => {
  const initialRecord = Promise.withResolvers<void>();
  const f = await fixture(t, {}, initialRecord.promise);
  t.after(() => initialRecord.resolve());
  await f.request('check');
  await f.request('download');
  const install = f.request('install');
  await setImmediate();
  assert.equal(f.hasHandoff(), false);
  initialRecord.resolve();
  assert.equal((await install).phase, 'installing');
  assert.deepEqual(await f.attempts.reconcile('0.1.0'), { status: 'incomplete', version: '0.2.0' });
});
