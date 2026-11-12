import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
declare const window: Window & { limea: DesktopApi };
async function launch(directory: string) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const application = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [resolve('.')],
    env: { ...env, LIMEA_USER_DATA_DIR: directory, LIMEA_DISABLE_SANDBOX_SETUP: '1' },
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
      assert.equal(
        (await page.evaluate(() => window.limea.memory.getOverview())).settings.enabled,
        false,
      );
      await openMemory(page);
      assert.equal(
        await page
          .getByRole('switch', { name: '启用记忆', exact: true })
          .getAttribute('aria-checked'),
        'false',
      );
      await page.getByRole('button', { name: '添加记忆', exact: true }).click();
      await page.getByRole('textbox', { name: '内容', exact: true }).fill('请用简体中文回答');
      await page.getByRole('button', { name: '保存记忆', exact: true }).click();
      await page.getByText('请用简体中文回答', { exact: true }).waitFor();
      await page.getByRole('button', { name: '来源', exact: true }).click();
      await page.getByText(/手动修改 ·/).waitFor();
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
      await application.evaluate(({ dialog }, path) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
      }, exportPath);
      await page.getByRole('button', { name: '导出记忆', exact: true }).click();
      await page.getByText('已保存', { exact: true }).waitFor();
      const exported = await readFile(exportPath, 'utf8');
      assert.match(exported, /请用中文/);
      assert.doesNotMatch(exported, /请用简体中文回答|payload_json|request_json/);
      await page.getByRole('button', { name: '删除', exact: true }).click();
      await page.getByRole('button', { name: '确认', exact: true }).click();
      await page.getByText('此范围还没有记忆。', { exact: true }).waitFor();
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
