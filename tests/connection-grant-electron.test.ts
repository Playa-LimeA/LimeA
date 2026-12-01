import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DEFAULT_CONNECTION_STATE } from '../src/application/ports/connection-store.ts';
import { createRepositories } from '../src/infrastructure/database/repositories.ts';
import { loadMigrations, migrateDatabase } from '../src/infrastructure/database/migrations.ts';

declare const window: Window & { limea: DesktopApi };

test(
  '插件直接请求连接授权时仍需原生用户确认，插件停用后的旧确认不能生效',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-grant-electron-'));
    const plugin = join(root, 'plugin');
    const profile = join(root, 'profile');
    const storage = join(profile, 'storage');
    await mkdir(plugin);
    await mkdir(storage, { recursive: true });
    await writeFile(
      join(plugin, 'limea.plugin.json'),
      JSON.stringify({
        id: 'connectors.notion',
        name: 'Notion grant fixture',
        version: '1.0.0',
        apiVersion: 10,
        hostVersion: '>=0.1.0',
        entry: 'backend.mjs',
        connections: [{ provider: 'notion', permissionSet: 'notion-read-write' }],
      }),
    );
    await writeFile(join(plugin, 'backend.mjs'), 'export function apply() {}');

    // A fixture connection exercises the actual service and native IPC without using real credentials.
    const seed = new DatabaseSync(join(storage, 'limea.sqlite'));
    try {
      await migrateDatabase(
        seed,
        loadMigrations(resolve('src/infrastructure/database/migrations')),
        () => {},
        async () => {},
      );
      createRepositories(seed).saveConnectionState({
        expectedRevision: 0,
        state: {
          ...DEFAULT_CONNECTION_STATE,
          revision: 1,
          current: {
            id: randomUUID(),
            generation: 1,
            credentialVersion: 1,
            status: 'connected',
            identity: { workspaceId: 'fixture-workspace', workspaceName: '示例工作区' },
            credentials: 'fixture-opaque-ciphertext',
            expiresAt: null,
            expiryKnowledge: 'unknown',
            remoteRevocation: 'not_requested',
            error: null,
            createdAt: 1,
            updatedAt: 1,
          },
        },
      });
    } finally {
      seed.close();
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      await page.waitForFunction(
        async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
      );
      await page.waitForFunction(async () => {
        try {
          await (window.limea as DesktopApi).getPluginSettings();
          return true;
        } catch {
          return false;
        }
      });
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, plugin);
      await page.evaluate(async () => {
        const api = window.limea as DesktopApi;
        await api.importPlugin();
        await api.setPluginEnabled({ pluginId: 'connectors.notion', enabled: true });
      });
      const access = await page.evaluate(async () => {
        const installed = (await (window.limea as DesktopApi).getPluginSettings()).plugins.find(
          (p) => p.id === 'connectors.notion',
        )!;
        return installed.connectionAccess!;
      });
      const owner = {
        pluginId: 'connectors.notion',
        installationId: access.installationId,
        digest: access.digest,
      };
      await app.evaluate(({ dialog }) => {
        const state: {
          response: number;
          hold: boolean;
          calls: { message: string; detail: string }[];
          release?: (value: { response: number; checkboxChecked: boolean }) => void;
        } = { response: 0, hold: false, calls: [] };
        Object.assign(globalThis, { fixtureGrant: state });
        Object.assign(dialog, {
          showMessageBox: async (
            _window: unknown,
            options: { message: string; detail: string },
          ) => {
            state.calls.push({ message: options.message, detail: options.detail });
            if (state.hold)
              return await new Promise<{ response: number; checkboxChecked: boolean }>((done) => {
                state.release = done;
              });
            return { response: state.response, checkboxChecked: false };
          },
        });
      });
      const grant = async () =>
        page.evaluate(async (input) => {
          try {
            await (window.limea as DesktopApi).connectionRequest({
              ...input,
              request: { action: 'grant', allowed: true },
            });
            return 'accepted';
          } catch {
            return 'rejected';
          }
        }, owner);
      const view = () =>
        page.evaluate(
          (input) =>
            (window.limea as DesktopApi).connectionRequest({
              ...input,
              request: { action: 'view' },
            }),
          owner,
        );
      assert.equal((await view()).plugin.allowed, false);
      assert.equal(await grant(), 'rejected');
      assert.equal((await view()).plugin.allowed, false);
      const captured = await app.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              fixtureGrant: { calls: { message: string; detail: string }[] };
            }
          ).fixtureGrant.calls,
      );
      assert.equal(captured.length, 1);
      assert.match(captured[0]!.message, /示例工作区/);
      assert.match(captured[0]!.message, /Notion grant fixture/);
      assert.match(captured[0]!.detail, /修改/);
      await app.evaluate(() => {
        (
          globalThis as typeof globalThis & { fixtureGrant: { response: number } }
        ).fixtureGrant.response = 1;
      });
      assert.equal(await grant(), 'accepted');
      assert.equal((await view()).plugin.allowed, true);
      await page.evaluate(
        (input) =>
          (window.limea as DesktopApi).connectionRequest({
            ...input,
            request: { action: 'grant', allowed: false },
          }),
        owner,
      );
      assert.equal((await view()).plugin.allowed, false);

      await app.evaluate(() => {
        (globalThis as typeof globalThis & { fixtureGrant: { hold: boolean } }).fixtureGrant.hold =
          true;
      });
      const pending = grant();
      await app.evaluate(async () => {
        const fixture = (globalThis as typeof globalThis & { fixtureGrant: { release?: unknown } })
          .fixtureGrant;
        const deadline = Date.now() + 10000;
        while (!fixture.release && Date.now() < deadline)
          await new Promise((done) => setTimeout(done, 20));
        if (!fixture.release) throw new Error('grant confirmation was not displayed');
      });
      await page.evaluate(() =>
        (window.limea as DesktopApi).setPluginEnabled({
          pluginId: 'connectors.notion',
          enabled: false,
        }),
      );
      await app.evaluate(() => {
        (
          globalThis as typeof globalThis & {
            fixtureGrant: {
              release: (value: { response: number; checkboxChecked: boolean }) => void;
            };
          }
        ).fixtureGrant.release({ response: 1, checkboxChecked: false });
      });
      assert.equal(await pending, 'rejected');
      const latest = await page.evaluate(() => (window.limea as DesktopApi).getPluginSettings());
      assert.equal(latest.plugins.find((p) => p.id === 'connectors.notion')?.status, 'disabled');
      // Re-enabling does not turn the stale approval into a valid grant.
      await page.evaluate(() =>
        (window.limea as DesktopApi).setPluginEnabled({
          pluginId: 'connectors.notion',
          enabled: true,
        }),
      );
      assert.equal((await view()).plugin.allowed, false);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
