import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { MemoryOverview, MemorySettingsInput } from '../src/shared/contracts/memory.ts';
import type { MemoryUiRequest } from '../src/shared/contracts/memory-api.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
declare const window: Window & { limea: DesktopApi };
async function launch(directory: string) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const application = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [resolve('.')],
    env: {
      ...env,
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    },
  });
  const page = await application.firstWindow();
  await page.waitForFunction(
    async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
  );
  return { application, page };
}
async function openMemory(page: Page) {
  await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
  await page.getByRole('button', { name: '记忆', exact: true }).click();
  await page.getByRole('button', { name: '添加记忆', exact: true }).waitFor();
}
test(
  'memory page edits, provenance, durable restart, native export, stale-write rejection and full purge',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-memory-electron-'));
    let application: ElectronApplication | undefined;
    try {
      let current = await launch(directory);
      application = current.application;
      let page = current.page;
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await openMemory(page);
      await page.getByRole('region', { name: '记忆设置', exact: true }).waitFor();
      assert.equal(
        (await page.evaluate(() => window.limea.memory.getOverview())).settings.enabled,
        false,
      );
      assert.equal(await page.getByRole('alert').count(), 0);
      for (const name of ['记忆设置', '记忆范围', '已保存的记忆', '整理记录', '数据管理'])
        assert.equal(await page.getByRole('region', { name, exact: true }).count(), 1);
      assert.equal(await page.getByRole('button', { name: '应用更改', exact: true }).count(), 0);
      assert.equal(
        await page.locator('.memory-range-settings').getAttribute('data-inactive'),
        'true',
      );
      assert.equal(
        await page
          .getByRole('switch', { name: '启用记忆', exact: true })
          .getAttribute('aria-checked'),
        'false',
      );
      const history = page.getByRole('region', { name: '整理记录', exact: true });
      await history.getByText('查看整理详情', { exact: true }).click();
      await history
        .getByText('每个范围累计 4 轮新的有效对话后自动整理一次。', { exact: true })
        .waitFor();
      await page.getByRole('button', { name: '添加记忆', exact: true }).click();
      assert.equal(await page.getByText('已保存', { exact: true }).count(), 0);
      await page.getByRole('textbox', { name: '内容', exact: true }).fill('请用简体中文回答');
      await page.getByRole('button', { name: '保存记忆', exact: true }).click();
      await page.getByText('请用简体中文回答', { exact: true }).waitFor();
      await page.getByRole('button', { name: '来源', exact: true }).click();
      await page.getByText(/手动修改 ·/).waitFor();
      assert.equal(await page.getByText('已保存', { exact: true }).count(), 0);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '编辑', exact: true }).click();
      await page.getByRole('textbox', { name: '内容', exact: true }).fill('请用中文，保持简洁');
      await page.getByRole('button', { name: '保存记忆', exact: true }).click();
      await page.getByText('请用中文，保持简洁', { exact: true }).waitFor();
      const before = await page.evaluate(() => window.limea.memory.getOverview());
      assert.equal(before.buckets[0]?.entries[0]?.locked, true);
      await application.close();
      application = undefined;
      current = await launch(directory);
      application = current.application;
      page = current.page;
      await openMemory(page);
      await page.getByText('请用中文，保持简洁', { exact: true }).waitFor();
      const exportPath = join(directory, 'memory-export.json');
      const dataSection = page.getByRole('region', { name: '数据管理', exact: true });
      await application.evaluate(({ dialog }) => {
        dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' });
      });
      await dataSection.getByRole('button', { name: '导出记忆', exact: true }).click();
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent?.trim() === '导出记忆',
          )?.disabled,
      );
      assert.equal(await page.getByText('记忆已导出', { exact: true }).count(), 0);
      assert.equal(await page.getByText('已保存', { exact: true }).count(), 0);
      await application.evaluate(({ dialog }) => {
        dialog.showSaveDialog = async () => {
          throw new Error('memory-test-export-failed');
        };
      });
      await dataSection.getByRole('button', { name: '导出记忆', exact: true }).click();
      await dataSection.getByRole('alert').waitFor();
      assert.equal(
        await page
          .getByRole('region', { name: '已保存的记忆', exact: true })
          .getByRole('alert')
          .count(),
        0,
      );
      await application.evaluate(({ dialog }, path) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
      }, exportPath);
      await page.getByRole('button', { name: '导出记忆', exact: true }).click();
      await dataSection.getByText('记忆已导出', { exact: true }).waitFor();
      const exported = await readFile(exportPath, 'utf8');
      assert.match(exported, /请用中文/);
      assert.doesNotMatch(exported, /请用简体中文回答|payload_json|request_json/);
      await page.getByRole('button', { name: '删除', exact: true }).click();
      await page.getByRole('button', { name: '确认', exact: true }).click();
      await page.getByText('此范围还没有记忆。', { exact: true }).waitFor();
      const emptyBucket = (await page.evaluate(() => window.limea.memory.getOverview()))
        .buckets[0]!;
      assert.deepEqual(emptyBucket.entries, []);
      await page.getByRole('button', { name: '重置此范围', exact: true }).click();
      await page.getByRole('button', { name: '确认', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      const resetBucket = (await page.evaluate(() => window.limea.memory.getOverview()))
        .buckets[0]!;
      assert.equal(resetBucket.bucketId, emptyBucket.bucketId);
      assert.equal(resetBucket.epoch, emptyBucket.epoch + 1);
      assert.equal(resetBucket.version, emptyBucket.version + 1);
      assert.deepEqual(resetBucket.entries, []);
      const rejected = await page.evaluate(async (b) => {
        try {
          await window.limea.memory.mutate({
            requestKey: 'stale',
            bucketId: b.bucketId,
            expectedVersion: b.version,
            op: 'add',
            text: 'stale',
          });
          return false;
        } catch {
          return true;
        }
      }, before.buckets[0]!);
      assert.equal(rejected, true);
      await page.getByRole('button', { name: '清除全部记忆', exact: true }).click();
      await page.getByRole('button', { name: '确认', exact: true }).click();
      await page.waitForFunction(
        async () => !(await window.limea.memory.getOverview()).buckets.length,
      );
      assert.deepEqual(errors, []);
    } finally {
      await application?.close();
      assert.ok(resolve(directory).startsWith(resolve(tmpdir())));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);

test(
  'memory configuration keeps drafts separate, applies once and reconfirms an unchanged model selection',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-memory-settings-'));
    let application: ElectronApplication | undefined;
    try {
      const current = await launch(directory);
      application = current.application;
      const page = current.page;
      await page.evaluate(() => window.limea.memory.getOverview());
      const model = await page.evaluate(async () => {
        const channel = (await window.limea.listModelServices())
          .flatMap((v) => v.channels)
          .find((c) => c.providerId === 'deepseek')!;
        const offeringId = channel.defaultOfferingId;
        const result = await window.limea.saveModelSettings({
          name: 'Memory UI test',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: {} }],
          apiKey: 'test-only',
          baseURL: 'http://127.0.0.1:1',
        });
        return {
          profileId: result.profiles.find((p) => p.name === 'Memory UI test')!.profileId,
          offeringId,
        };
      });
      const before = await page.evaluate(() => window.limea.memory.getOverview());
      await openMemory(page);
      const workspace = page.getByRole('switch', { name: '所有工作区', exact: true });
      await workspace.click();
      await page.getByRole('button', { name: '应用更改', exact: true }).waitFor();
      assert.equal(
        (await page.evaluate(() => window.limea.memory.getOverview())).settings.revision,
        before.settings.revision,
      );
      await page.getByRole('button', { name: '放弃更改', exact: true }).click();
      assert.equal(await workspace.getAttribute('aria-checked'), 'true');
      assert.equal(await page.getByRole('button', { name: '应用更改', exact: true }).count(), 0);
      await page.getByRole('switch', { name: '启用记忆', exact: true }).click();
      assert.equal(
        await page.getByRole('button', { name: '应用更改', exact: true }).isDisabled(),
        true,
      );
      assert.equal(
        (await page.evaluate(() => window.limea.memory.getOverview())).settings.enabled,
        false,
      );
      await page
        .getByText('记忆已关闭，保存的内容不会用于对话。', { exact: true })
        .first()
        .waitFor();
      await page.getByRole('combobox', { name: '整理模型', exact: true }).click();
      await page.getByRole('option').filter({ hasText: 'Memory UI test' }).click();
      await page.getByRole('button', { name: '应用更改', exact: true }).click();
      await page
        .getByRole('button', { name: '应用更改', exact: true })
        .waitFor({ state: 'hidden' });
      const applied = await page.evaluate(() => window.limea.memory.getOverview());
      assert.equal(applied.settings.revision, before.settings.revision + 1);
      assert.deepEqual(applied.settings.modelSelection, model);
      assert.equal(applied.settings.enabled, true);
      await page.evaluate(async ({ profileId, offeringId }) => {
        await window.limea.saveModelSettings({
          profileId,
          name: 'Memory UI test',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: {} }],
          apiKey: 'test-only',
          baseURL: 'http://127.0.0.1:1/changed',
        });
      }, model);
      await page.getByRole('button', { name: '重新确认连接', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '确认', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      const reconfirmed = await page.evaluate(() => window.limea.memory.getOverview());
      assert.equal(reconfirmed.settings.revision, applied.settings.revision + 1);
      assert.deepEqual(reconfirmed.settings.modelSelection, model);
      assert.notEqual(reconfirmed.settings.modelFingerprint, applied.settings.modelFingerprint);
    } finally {
      await application?.close();
      assert.ok(resolve(directory).startsWith(resolve(tmpdir())));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);

type MemoryUiProbe = {
  overview: MemoryOverview;
  calls: MemorySettingsInput[];
  failLoad: boolean;
  failSave: boolean;
  holdNext: boolean;
  release?: () => void;
};

test(
  'memory drafts survive old polling responses, external updates and recoverable failures',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-memory-state-'));
    let application: ElectronApplication | undefined;
    try {
      const current = await launch(directory);
      application = current.application;
      const page = current.page;
      const overview = await page.evaluate(() => window.limea.memory.getOverview());
      await application.evaluate(
        ({ ipcMain }, { channel, overview }) => {
          const state = globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe };
          state.memoryUiProbe = {
            overview,
            calls: [],
            failLoad: true,
            failSave: false,
            holdNext: false,
          };
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, (_event, request: MemoryUiRequest) => {
            const probe = state.memoryUiProbe;
            if (request.op === 'overview') {
              if (probe.failLoad) return { ok: false, code: 'memory-test-load-failed' };
              const value = structuredClone(probe.overview);
              if (probe.holdNext) {
                probe.holdNext = false;
                return new Promise((resolve) => {
                  probe.release = () => resolve({ ok: true, value });
                });
              }
              return { ok: true, value };
            }
            if (request.op === 'settings') {
              probe.calls.push(request.input);
              if (probe.failSave) return { ok: false, code: 'memory-test-save-failed' };
              if (request.input.expectedRevision !== probe.overview.settings.revision)
                return { ok: false, code: 'memory-version-conflict' };
              const { requestKey, expectedRevision, ...settings } = request.input;
              probe.overview.settings = {
                ...probe.overview.settings,
                ...settings,
                revision: expectedRevision + 1,
                dataRevision: probe.overview.settings.dataRevision + 1,
              };
              return { ok: true, value: { requestKey, version: expectedRevision + 1 } };
            }
            throw new Error(`unexpected memory test operation: ${request.op}`);
          });
        },
        { channel: DESKTOP_IPC.memoryRequest, overview },
      );
      await openMemory(page);
      await page
        .getByText('部分记忆设置未能加载，请重试。未应用的更改会保留。', { exact: true })
        .waitFor();
      await application.evaluate(() => {
        (
          globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe }
        ).memoryUiProbe.failLoad = false;
      });
      await page.getByRole('button', { name: '重新加载', exact: true }).click();
      const profile = page.getByRole('switch', { name: '全局偏好', exact: true });
      await profile.waitFor();
      await application.evaluate(() => {
        (
          globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe }
        ).memoryUiProbe.holdNext = true;
      });
      const deadline = Date.now() + 10000;
      while (
        !(await application.evaluate(() =>
          Boolean(
            (globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe }).memoryUiProbe
              .release,
          ),
        ))
      ) {
        assert.ok(Date.now() < deadline, 'polling overview request was not captured');
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      await profile.click();
      await page.getByRole('button', { name: '应用更改', exact: true }).click();
      await page
        .getByRole('button', { name: '应用更改', exact: true })
        .waitFor({ state: 'hidden' });
      await application.evaluate(() => {
        (
          globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe }
        ).memoryUiProbe.release?.();
      });
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      assert.equal(await profile.getAttribute('aria-checked'), 'false');
      assert.equal(await page.getByRole('button', { name: '应用更改', exact: true }).count(), 0);
      await profile.click();
      await application.evaluate(() => {
        const probe = (globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe })
          .memoryUiProbe;
        probe.overview.settings.workspaceEnabled = false;
        probe.overview.settings.revision += 1;
        probe.overview.settings.dataRevision += 1;
      });
      await page
        .getByText('配置已在其他操作中更新。请放弃当前更改，读取最新配置后重新编辑。', {
          exact: true,
        })
        .waitFor();
      assert.equal(await profile.getAttribute('aria-checked'), 'true');
      assert.equal(
        await page.getByRole('button', { name: '应用更改', exact: true }).isDisabled(),
        true,
      );
      await page.getByRole('button', { name: '放弃更改', exact: true }).click();
      assert.equal(await profile.getAttribute('aria-checked'), 'false');
      assert.equal(
        await page
          .getByRole('switch', { name: '所有工作区', exact: true })
          .getAttribute('aria-checked'),
        'false',
      );
      await application.evaluate(() => {
        (
          globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe }
        ).memoryUiProbe.failSave = true;
      });
      await page.getByRole('switch', { name: '允许记忆插件', exact: true }).click();
      await page.getByRole('button', { name: '应用更改', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '操作未完成' }).waitFor();
      assert.equal(
        await page
          .getByRole('switch', { name: '允许记忆插件', exact: true })
          .getAttribute('aria-checked'),
        'true',
      );
      assert.equal(await page.getByRole('button', { name: '放弃更改', exact: true }).count(), 1);
      await application.evaluate(() => {
        (
          globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe }
        ).memoryUiProbe.failSave = false;
      });
      await page.getByRole('button', { name: '应用更改', exact: true }).click();
      await page
        .getByRole('button', { name: '应用更改', exact: true })
        .waitFor({ state: 'hidden' });
      assert.equal(
        await application.evaluate(
          () =>
            (globalThis as typeof globalThis & { memoryUiProbe: MemoryUiProbe }).memoryUiProbe.calls
              .length,
        ),
        3,
      );
    } finally {
      await application?.close();
      assert.ok(resolve(directory).startsWith(resolve(tmpdir())));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
