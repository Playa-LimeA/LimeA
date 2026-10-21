import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
declare const window: Window & { limea: DesktopApi };

test('真实桌面文件树按需展开、预览与搜索，返回后重建视图', { timeout: 90_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-files-electron-'));
  let application: ElectronApplication | undefined;
  try {
    const env: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    application = await electron.launch({
      executablePath:
        process.env['LIMEA_FILE_TEST_EXECUTABLE'] ??
        (createRequire(import.meta.url)('electron') as string),
      args: process.env['LIMEA_FILE_TEST_EXECUTABLE']
        ? [`--user-data-dir=${profile}`]
        : [resolve(process.env['LIMEA_FILE_TEST_APP'] ?? '.')],
      env,
    });
    const page = await application.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => {
      errors.push(error.message);
      console.error(error.message);
    });
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    await page.evaluate(() => window.limea.getSkills());
    const root = await page.evaluate(
      async () => (await window.limea.getWorkspaces()).defaultWorkspace.root,
    );
    assert.ok(resolve(root).startsWith(resolve(profile)));
    await mkdir(join(root, 'src', 'nested'), { recursive: true });
    await mkdir(join(root, 'node_modules'), { recursive: true });
    await writeFile(
      join(root, 'src', 'data.json'),
      JSON.stringify(
        {
          message: '真实中文😀',
          workspace: { name: 'LimeA', readOnly: true, lazyLoading: true },
          preview: { encoding: 'UTF-8', maxLines: 2000, highlight: true },
          files: ['README.md', 'package.json', 'src/index.ts', 'src/components/button.tsx'],
        },
        null,
        2,
      ) + '\n',
    );
    await writeFile(join(root, 'src', 'nested', 'needle.ts'), 'export const needle = 42;\n');
    await writeFile(join(root, 'node_modules', 'needle.ts'), 'ignored');
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1, 2]));
    await writeFile(join(root, 'legacy.txt'), Buffer.from([0xff, 0xfe, 0x61, 0]));
    await writeFile(
      join(root, 'reading.txt'),
      Array.from({ length: 3000 }, (_, i) => `reading line ${i + 1}`).join('\n'),
    );
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1700, 1000),
    );
    await page.getByRole('button', { name: '文件', exact: true }).click();
    const tree = page.getByRole('tree', { name: '文件', exact: true });
    await tree.waitFor({ timeout: 8000 }).catch(async (error) => {
      await page.screenshot({ path: 'artifacts/file-browser-ui-failure.png' });
      console.error(await page.locator('body').innerText());
      throw error;
    });
    const sourceFolder = page.locator('[data-key="src"]');
    await sourceFolder.focus();
    await page.keyboard.press('ArrowRight');
    await page.locator('[data-key="src/data.json"]').waitFor();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await sourceFolder.getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('ArrowRight');
    await page.locator('[data-key="src/data.json"]').click();
    await page.locator('.file-code-line code').filter({ hasText: '真实中文😀' }).waitFor();
    await page.waitForFunction(
      () => !!document.querySelector('.file-code-line span[style*="color"]'),
    );
    await mkdir('artifacts', { recursive: true });
    await page.screenshot({ path: 'artifacts/file-browser-real-code.png' });
    assert.equal(await page.getByRole('checkbox').count(), 0);
    await page.getByRole('textbox', { name: '搜索文件', exact: true }).fill('needle');
    await page.locator('.file-search-result').filter({ hasText: 'src/nested/needle.ts' }).waitFor();
    assert.equal(await page.locator('.file-search-result').count(), 1);
    await page.locator('.file-search-result').click();
    await page.locator('.file-code-line code').filter({ hasText: 'export const needle' }).waitFor();
    await page.locator('[data-key="src/nested/needle.ts"]').waitFor();
    assert.equal(
      await page.locator('[data-key="src/nested/needle.ts"] .file-tree-guides > span').count(),
      2,
    );
    await writeFile(join(root, 'src', 'nested', 'needle.ts'), 'export const needle = 99;\n');
    await page.getByText('文件已发生变化，刷新后查看最新内容', { exact: true }).waitFor();
    await page
      .locator('.file-preview-notice')
      .getByRole('button', { name: '刷新', exact: true })
      .click();
    await page.locator('.file-code-line code').filter({ hasText: '99' }).waitFor();
    await page.locator('[data-key="binary.bin"]').click();
    await page.getByText('二进制文件无法作为文本预览', { exact: true }).waitFor();
    await page.locator('[data-key="legacy.txt"]').click();
    await page.getByText('不支持此编码，当前仅支持 UTF-8', { exact: true }).waitFor();
    await page.locator('[data-key="reading.txt"]').click();
    await page.locator('.file-code-scroll').waitFor();
    await page.locator('.file-code-scroll').evaluate((element) => {
      element.scrollTop = 2400;
    });
    await page.waitForFunction(
      () => (document.querySelector('.file-code-scroll')?.scrollTop ?? 0) >= 2390,
    );
    await page.getByRole('tab', { name: 'data.json', exact: true }).click();
    await page.getByRole('tab', { name: 'reading.txt', exact: true }).click();
    await page.waitForFunction(
      () => (document.querySelector('.file-code-scroll')?.scrollTop ?? 0) >= 2390,
    );
    await page.getByRole('button', { name: '下一片段', exact: true }).click();
    await page
      .locator('.file-code-number')
      .filter({ hasText: /^2001$/ })
      .waitFor();
    await page.getByRole('tab', { name: 'legacy.txt', exact: true }).click();
    await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await tree.waitFor();
    await page.getByText('不支持此编码，当前仅支持 UTF-8', { exact: true }).waitFor();
    await writeFile(join(root, 'created-later.txt'), 'external');
    await page.locator('[data-key="created-later.txt"]').waitFor();
    await mkdir('artifacts', { recursive: true });
    await page.screenshot({ path: 'artifacts/file-browser-real-wide.png' });
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1000, 760),
    );
    await page.locator('[data-key="src/data.json"]').click();
    await page.locator('.file-code-line code').filter({ hasText: '真实中文😀' }).waitFor();
    assert.equal(await page.getByRole('tree', { name: '文件', exact: true }).count(), 0);
    await page.screenshot({ path: 'artifacts/file-browser-real-narrow.png' });
    assert.deepEqual(errors, []);
  } finally {
    await application?.close();
    await rm(profile, { recursive: true, force: true });
  }
});
