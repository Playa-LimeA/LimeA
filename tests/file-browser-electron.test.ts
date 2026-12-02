import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
declare const window: Window & { limea: DesktopApi };

function launchFileApplication(profile: string, environment?: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...environment,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  return electron.launch({
    executablePath:
      process.env['LIMEA_FILE_TEST_EXECUTABLE'] ??
      (createRequire(import.meta.url)('electron') as string),
    args: process.env['LIMEA_FILE_TEST_EXECUTABLE']
      ? [`--user-data-dir=${profile}`]
      : [resolve(process.env['LIMEA_FILE_TEST_APP'] ?? '.')],
    env: Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
  });
}

async function assertWrappedPreview(page: Page) {
  await page.waitForFunction(
    () => {
      const viewport = document.querySelector('.file-code-scroll');
      const rows = [...document.querySelectorAll<HTMLElement>('.file-code-line')];
      return (
        viewport &&
        viewport.scrollWidth <= viewport.clientWidth + 1 &&
        rows.length === 3 &&
        rows[0]!.getBoundingClientRect().height > 24 &&
        rows[1]!.getBoundingClientRect().height > 24 &&
        rows.every(
          (row, index) =>
            index === 0 ||
            row.getBoundingClientRect().top >= rows[index - 1]!.getBoundingClientRect().bottom - 1,
        )
      );
    },
    undefined,
    { timeout: 6000 },
  );
  const contained = await page.locator('.file-code-scroll').evaluate((viewport) => {
    const bounds = viewport.getBoundingClientRect();
    return [...viewport.querySelectorAll('code')].every((code) => {
      const range = document.createRange();
      range.selectNodeContents(code);
      return [...range.getClientRects()].every(
        (rect) => rect.left >= bounds.left && rect.right <= bounds.left + viewport.clientWidth + 1,
      );
    });
  });
  assert.equal(contained, true, '长行中的中文、emoji 和无空格链接都应显示在预览宽度内');
}

async function assertReadingLine(page: Page, lineIndex: number, offset?: number) {
  await page
    .waitForFunction(
      ({ index, offset }) => {
        const viewport = document.querySelector('.file-code-scroll');
        const row = viewport?.querySelector(`[data-line="${index + 1}"]`);
        if (!viewport || !row) return false;
        const top =
          viewport.getBoundingClientRect().top + parseFloat(getComputedStyle(viewport).paddingTop);
        const bounds = row.getBoundingClientRect();
        return (
          bounds.top <= top + 1 &&
          bounds.bottom > top &&
          (offset === undefined || Math.abs(top - bounds.top - offset) <= 1)
        );
      },
      { index: lineIndex, offset },
      { timeout: 6000 },
    )
    .catch(async (error) => {
      console.error({
        expectedLine: lineIndex,
        layout: await page.locator('.file-code-scroll').evaluate((viewport) => ({
          top: viewport.scrollTop,
          width: viewport.clientWidth,
          rows: [...viewport.querySelectorAll<HTMLElement>('.file-code-line')].map((row) => ({
            index: row.dataset.index,
            top: row.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
            height: row.getBoundingClientRect().height,
          })),
        })),
      });
      await page.screenshot({ path: 'artifacts/file-preview-anchor-failure.png' });
      throw error;
    });
}

test('真实桌面文件树按需展开、预览与搜索，返回后重建视图', { timeout: 90_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-files-electron-'));
  let application: ElectronApplication | undefined;
  try {
    application = await launchFileApplication(profile);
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
    await writeFile(
      join(root, 'src', 'card.tsx'),
      [
        'interface Props { name: string; active?: boolean }',
        'export function Card({ name, active = true }: Props) {',
        '  return <section data-active={active}><h1>你好 {name} 😀</h1></section>;',
        '}',
      ].join('\n'),
    );
    await writeFile(join(root, 'node_modules', 'needle.ts'), 'ignored');
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1, 2]));
    await writeFile(join(root, 'legacy.txt'), Buffer.from([0xff, 0xfe, 0x61, 0]));
    await writeFile(
      join(root, 'README.md'),
      [
        '# 文件阅读预览',
        '',
        '这是 **Markdown** 文档，支持列表、表格和代码块。',
        '',
        '- 列表项甲',
        '- 列表项乙',
        '',
        '| 模式 | 用途 |',
        '| --- | --- |',
        '| 代码 | 查看原文 |',
        '| 预览 | 阅读文档 |',
        '',
        '```json',
        '{ "readOnly": true }',
        '```',
        '',
        '<script>window.__filePreviewScript = true</script>',
        '',
        ...Array.from(
          { length: 80 },
          (_, index) => `阅读段落 ${index + 1}：保存预览和代码各自的位置。\n`,
        ),
      ].join('\n'),
    );
    await writeFile(
      join(root, 'wrapping.ts'),
      [
        `//\t${'中文😀示例文本'.repeat(28)} WRAP_END_1`,
        `export const url = "https://example.test/${'long-path-'.repeat(60)}"; // WRAP_END_2`,
        '// FOLLOWING_ROW',
      ].join('\n'),
    );
    await writeFile(
      join(root, 'wrapped-reading.ts'),
      Array.from(
        { length: 320 },
        (_, index) => `// logical ${index + 1}: ${'中文😀用于检查换行阅读位置'.repeat(7)}`,
      ).join('\n'),
    );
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
    const paletteSwitch = await page.evaluate(() => {
      const root = document.documentElement;
      const tokens = [...document.querySelectorAll<HTMLElement>('.file-code-token')];
      const dark = tokens.map((token) => getComputedStyle(token).color);
      root.dataset.theme = 'light';
      const light = tokens.map((token) => getComputedStyle(token).color);
      root.dataset.theme = 'dark';
      return {
        dark,
        light,
        complete: tokens.every((token) => token.style.getPropertyValue('--file-token-light-color')),
      };
    });
    assert.ok(paletteSwitch.complete, '每个代码标记同时带有两套经过契约校验的配色');
    assert.notDeepEqual(
      paletteSwitch.light,
      paletteSwitch.dark,
      '已打开的文件无需重新分词即可切换高亮',
    );
    for (let index = 0; index < 3; index++) {
      await page.locator('[data-key="src/card.tsx"]').click();
      await page
        .locator('.file-code-line code')
        .filter({ hasText: 'export function Card' })
        .waitFor();
      await page.waitForFunction(
        () => !!document.querySelector('.file-code-line code span[style*="color"]'),
      );
      if (index === 0)
        await page.screenshot({ path: 'artifacts/file-browser-real-tsx-highlight.png' });
      await page.getByRole('tab', { name: 'data.json', exact: true }).click();
      await page.locator('.file-code-line code').filter({ hasText: '真实中文😀' }).waitFor();
      await page.waitForFunction(
        () => !!document.querySelector('.file-code-line code span[style*="color"]'),
      );
    }
    // 源码显示后立即切回，取消仍在初始化的组件高亮；旧结果不能覆盖新标签。
    await page.getByRole('tab', { name: 'card.tsx', exact: true }).click();
    await page
      .locator('.file-code-line code')
      .filter({ hasText: 'export function Card' })
      .waitFor();
    await page.getByRole('tab', { name: 'data.json', exact: true }).click();
    await page.locator('.file-code-line code').filter({ hasText: '真实中文😀' }).waitFor();
    await page.waitForFunction(
      () => !!document.querySelector('.file-code-line code span[style*="color"]'),
    );
    assert.equal(await page.getByRole('checkbox').count(), 0);
    const markdownView = page.getByRole('radiogroup', { name: 'Markdown 显示方式', exact: true });
    const previewMode = markdownView.getByRole('radio', { name: '预览', exact: true });
    const codeMode = markdownView.getByRole('radio', { name: '代码', exact: true });
    assert.equal(await markdownView.count(), 0);
    await page.locator('[data-key="README.md"]').click();
    await page.getByRole('heading', { name: '文件阅读预览', exact: true }).waitFor();
    assert.deepEqual(await markdownView.getByRole('radio').allTextContents(), ['预览', '代码']);
    assert.equal(await markdownView.locator('button svg[aria-hidden="true"]').count(), 2);
    assert.equal(await previewMode.getAttribute('aria-checked'), 'true');
    assert.equal(await codeMode.getAttribute('aria-checked'), 'false');
    assert.equal(
      await page.locator('.file-markdown-content [data-streamdown="strong"]').innerText(),
      'Markdown',
    );
    assert.equal(await page.locator('.file-markdown-content li').count(), 2);
    await page.locator('.file-markdown-content table').getByText('阅读文档').waitFor();
    await page.locator('.file-markdown-content pre').filter({ hasText: 'readOnly' }).waitFor();
    assert.equal(await page.evaluate(() => '__filePreviewScript' in window), false);
    await previewMode.focus();
    await previewMode.press('ArrowRight');
    assert.equal(await codeMode.evaluate((button) => button === document.activeElement), true);
    await codeMode.press('Space');
    await page.locator('.file-code-line code').filter({ hasText: '# 文件阅读预览' }).waitFor();
    assert.equal(await codeMode.getAttribute('aria-checked'), 'true');
    await codeMode.press('Space');
    assert.equal(await codeMode.getAttribute('aria-checked'), 'true');
    await page.screenshot({ path: 'artifacts/file-browser-markdown-code.png' });
    await page.locator('.file-code-scroll').evaluate((viewport) => {
      viewport.scrollTop = 48;
    });
    await assertReadingLine(page, 2, 0);
    await previewMode.click();
    await page.getByRole('heading', { name: '文件阅读预览', exact: true }).waitFor();
    await page.locator('.file-markdown-scroll').evaluate((viewport) => {
      viewport.scrollTop = 500;
    });
    await page.waitForFunction(
      () => (document.querySelector('.file-markdown-scroll')?.scrollTop ?? 0) >= 499,
    );
    await codeMode.click();
    await assertReadingLine(page, 2, 0);
    await previewMode.click();
    await page.waitForFunction(
      () => (document.querySelector('.file-markdown-scroll')?.scrollTop ?? 0) >= 499,
    );
    await page.locator('.file-markdown-scroll').evaluate((viewport) => {
      viewport.scrollTop = 0;
    });
    await page.screenshot({ path: 'artifacts/file-browser-markdown-preview.png' });
    await page.locator('[data-key="wrapping.ts"]').click();
    assert.equal(await markdownView.count(), 0);
    await assertWrappedPreview(page);
    await page.screenshot({ path: 'artifacts/file-browser-wrapped-wide.png' });
    await page.getByRole('button', { name: '隐藏文件树', exact: true }).click();
    await assertWrappedPreview(page);
    await page.getByRole('button', { name: '显示文件树', exact: true }).click();
    await assertWrappedPreview(page);
    await page.locator('[data-key="wrapped-reading.ts"]').click();
    await page.locator('.file-code-scroll').waitFor();
    for (let index = 0; index < 4; index++) {
      await page.locator('.file-code-scroll').evaluate((viewport) => {
        viewport.scrollTop += 493;
      });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    }
    const readingPosition = await page.locator('.file-code-scroll').evaluate((viewport) => {
      const top =
        viewport.getBoundingClientRect().top + parseFloat(getComputedStyle(viewport).paddingTop);
      const row = [...viewport.querySelectorAll<HTMLElement>('.file-code-line')].find(
        (element) => element.getBoundingClientRect().bottom > top,
      );
      return {
        lineIndex: Number(row?.dataset.line) - 1,
        offset: top - row!.getBoundingClientRect().top,
      };
    });
    const readingLine = readingPosition.lineIndex;
    assert.ok(readingLine > 1, '阅读位置位于多个已换行的离屏行之后');
    await page.getByRole('tab', { name: 'data.json', exact: true }).click();
    await page.getByRole('tab', { name: 'wrapped-reading.ts', exact: true }).click();
    await assertReadingLine(page, readingLine, readingPosition.offset);
    await page.getByRole('button', { name: '隐藏文件树', exact: true }).click();
    await assertReadingLine(page, readingLine);
    await page.getByRole('button', { name: '显示文件树', exact: true }).click();
    await assertReadingLine(page, readingLine);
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
    await page.waitForFunction(
      () => !!document.querySelector('.file-code-line code span[style*="color"]'),
    );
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
    const absoluteReadingLine = await page.locator('.file-code-scroll').evaluate((viewport) => {
      const top =
        viewport.getBoundingClientRect().top + parseFloat(getComputedStyle(viewport).paddingTop);
      return Number(
        [...viewport.querySelectorAll<HTMLElement>('.file-code-line')].find(
          (row) => row.getBoundingClientRect().bottom > top,
        )?.dataset.line,
      );
    });
    assert.ok(
      (await page.locator('.file-code-line').count()) < 100,
      '长文件仍只渲染可见区附近的行',
    );
    await page.getByRole('tab', { name: 'data.json', exact: true }).click();
    await page.getByRole('tab', { name: 'reading.txt', exact: true }).click();
    await assertReadingLine(page, absoluteReadingLine - 1);
    const nextWindowStart = await page
      .locator('.file-code-line')
      .first()
      .evaluate(
        (row) =>
          Number((row as HTMLElement).dataset.line) -
          Number((row as HTMLElement).dataset.index) +
          2000,
      );
    await page.getByRole('button', { name: '下一片段', exact: true }).click();
    await page
      .locator('.file-code-number')
      .filter({ hasText: new RegExp(`^${nextWindowStart}$`) })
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
    // 窄窗口会自动收起文件树；先从仍可见的树选择文件，再验证窄屏预览。
    await page.locator('[data-key="src/data.json"]').click();
    await page.locator('.file-code-line code').filter({ hasText: '真实中文😀' }).waitFor();
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1000, 760),
    );
    await page.getByRole('tree', { name: '文件', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('tree', { name: '文件', exact: true }).count(), 0);
    await page.screenshot({ path: 'artifacts/file-browser-real-narrow.png' });
    await page.getByRole('tab', { name: 'wrapping.ts', exact: true }).click();
    await assertWrappedPreview(page);
    await page.screenshot({ path: 'artifacts/file-browser-wrapped-narrow.png' });
    await page.getByRole('tab', { name: 'README.md', exact: true }).click();
    await page.getByRole('heading', { name: '文件阅读预览', exact: true }).waitFor();
    assert.equal(
      await page
        .locator('.file-markdown-scroll')
        .evaluate((viewport) => viewport.scrollWidth <= viewport.clientWidth + 1),
      true,
      '窄窗口的 Markdown 正文不应撑宽预览面板',
    );
    await page.screenshot({ path: 'artifacts/file-browser-markdown-narrow.png' });
    await page.getByRole('tab', { name: 'wrapped-reading.ts', exact: true }).click();
    await assertReadingLine(page, readingLine);
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1700, 1000),
    );
    await page.getByRole('button', { name: '显示文件树', exact: true }).click();
    await assertReadingLine(page, readingLine);
    assert.deepEqual(errors, []);
  } finally {
    await application?.close();
    await rm(profile, { recursive: true, force: true });
  }
});

type FileOpenCall =
  | ['directory' | 'reveal', string]
  | ['editor', command: string, args: string[], windowsHide: boolean];
type FileOpenProbe = { calls: FileOpenCall[]; failEditorLaunch: boolean };

async function prepareEditorExecutable(profile: string) {
  if (process.platform === 'darwin') return { executable: '/usr/bin/open' };
  const localAppData = join(profile, 'editor-data');
  const executable =
    process.platform === 'win32'
      ? join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe')
      : join(profile, 'bin', 'code');
  await mkdir(dirname(executable), { recursive: true });
  await writeFile(executable, '', { mode: 0o755 });
  return {
    executable,
    environment:
      process.platform === 'win32'
        ? { LOCALAPPDATA: localAppData }
        : { PATH: [dirname(executable), process.env.PATH].filter(Boolean).join(delimiter) },
  };
}

async function observeExternalFileCalls(application: ElectronApplication, executable: string) {
  await application.evaluate(
    ({ app, nativeImage, shell, BrowserWindow }, { executable, editorName }) => {
      const probe: FileOpenProbe = { calls: [], failEditorLaunch: false };
      Object.defineProperty(globalThis, 'fileOpenProbe', { value: probe });
      shell.openPath = async (path) => {
        probe.calls.push(['directory', path]);
        return '';
      };
      shell.showItemInFolder = (path) => {
        probe.calls.push(['reveal', path]);
      };

      const childProcess = process.getBuiltinModule('node:child_process');
      const { EventEmitter } = process.getBuiltinModule('node:events');
      const { syncBuiltinESMExports } = process.getBuiltinModule('node:module');
      const { basename } = process.getBuiltinModule('node:path');
      if (process.platform === 'win32') {
        const getFileIcon = app.getFileIcon.bind(app);
        app.getFileIcon = async (path, options) => {
          const name = basename(path).toLowerCase();
          const color =
            name === 'explorer.exe'
              ? [0, 165, 255, 255]
              : name === editorName
                ? [255, 120, 0, 255]
                : null;
          return color
            ? nativeImage.createFromBitmap(Buffer.from(color), { width: 1, height: 1 })
            : getFileIcon(path, options);
        };
      }
      const spawn = childProcess.spawn;
      childProcess.spawn = ((command: string, ...parameters: unknown[]) => {
        const argv = Array.isArray(parameters[0]) ? (parameters[0] as string[]) : [];
        const editorCommand =
          process.platform === 'darwin'
            ? command === executable && argv[0] === '-b' && argv[1] === 'com.microsoft.VSCode'
            : basename(command).toLowerCase() === editorName;
        if (!editorCommand) return Reflect.apply(spawn, childProcess, [command, ...parameters]);
        const options = parameters[1] as { windowsHide?: boolean } | undefined;
        probe.calls.push(['editor', command, argv, options?.windowsHide ?? false]);
        const child = Object.assign(new EventEmitter(), { unref() {} });
        process.nextTick(() => {
          if (probe.failEditorLaunch) {
            child.emit(
              'error',
              Object.assign(new Error('editor launch failed'), { code: 'EACCES' }),
            );
          } else {
            child.emit('spawn');
            setImmediate(() => child.emit('exit', 0, null));
          }
        });
        return child;
      }) as typeof childProcess.spawn;
      syncBuiltinESMExports();
      BrowserWindow.getAllWindows()[0]?.setSize(1700, 1000);
    },
    { executable, editorName: basename(executable).toLowerCase() },
  );
}

function waitForExternalFileCalls(application: ElectronApplication, count: number) {
  return application.evaluate(async (_, count) => {
    const probe = (globalThis as typeof globalThis & { fileOpenProbe: FileOpenProbe })
      .fileOpenProbe;
    const deadline = Date.now() + 5000;
    while (probe.calls.length < count && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    return probe.calls;
  }, count);
}

test(
  '文件区外部打开定位当前文件、反馈失败并在重启后保留应用选择',
  { timeout: 60_000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-external-file-test-'));
    const manager =
      process.platform === 'win32'
        ? '文件资源管理器'
        : process.platform === 'darwin'
          ? '访达'
          : '文件管理器';
    const filename = '预览 #100%.md';
    let application: ElectronApplication | undefined;
    try {
      const { executable, environment } = await prepareEditorExecutable(profile);
      const editorCall = (path: string): FileOpenCall => [
        'editor',
        executable,
        process.platform === 'darwin' ? ['-b', 'com.microsoft.VSCode', '--', path] : [path],
        false,
      ];
      application = await launchFileApplication(profile, environment);
      const page = await application.firstWindow();
      await observeExternalFileCalls(application, executable);
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await page.evaluate(() => window.limea.getSkills());
      const root = await page.evaluate(
        async () => (await window.limea.getWorkspaces()).defaultWorkspace.root,
      );
      const path = join(root, filename);
      await writeFile(path, '# 外部打开验证\n');
      await page.getByRole('button', { name: '文件', exact: true }).click();
      const folderAction = process.platform === 'darwin' ? '定位' : '打开';
      const folderCall = process.platform === 'darwin' ? 'reveal' : 'directory';
      await page.getByRole('button', { name: `在${manager}中${folderAction}工作区文件夹` }).click();
      assert.deepEqual(await waitForExternalFileCalls(application, 1), [[folderCall, root]]);

      await page.locator(`[data-key="${filename}"]`).click();
      await page.getByRole('heading', { name: '外部打开验证' }).waitFor();
      const reveal = page.getByRole('button', { name: `在${manager}中定位当前文件` });
      await reveal.click();
      assert.deepEqual(await waitForExternalFileCalls(application, 2), [
        [folderCall, root],
        ['reveal', path],
      ]);

      const choose = page.getByRole('button', { name: '选择当前文件的打开方式' });
      const useEditor = page.getByRole('menuitemradio', { name: 'VS Code', exact: true });
      const useManager = page.getByRole('menuitemradio', { name: manager, exact: true });
      await application.evaluate(() => {
        const probe = (globalThis as typeof globalThis & { fileOpenProbe: FileOpenProbe })
          .fileOpenProbe;
        probe.failEditorLaunch = true;
      });
      const pngIcon = 'img[src^="data:image/png;base64,"]';
      const revealIcon =
        process.platform === 'win32' ? await reveal.locator(pngIcon).getAttribute('src') : null;
      await choose.click();
      await useManager.waitFor();
      let editorIcon: string | null = null;
      if (process.platform === 'win32') {
        await useEditor.locator(pngIcon).waitFor();
        await useManager.locator(pngIcon).waitFor();
        editorIcon = await useEditor.locator(pngIcon).getAttribute('src');
        const managerIcon = await useManager.locator(pngIcon).getAttribute('src');
        assert.notEqual(editorIcon, managerIcon);
        assert.equal(revealIcon, managerIcon);
      }
      await useEditor.click();
      await page.getByRole('alert').filter({ hasText: '系统无法在外部应用中打开此项目' }).waitFor();
      assert.equal(await reveal.isVisible(), true);
      assert.deepEqual(await waitForExternalFileCalls(application, 3), [
        [folderCall, root],
        ['reveal', path],
        editorCall(path),
      ]);

      await application.evaluate(() => {
        const probe = (globalThis as typeof globalThis & { fileOpenProbe: FileOpenProbe })
          .fileOpenProbe;
        probe.failEditorLaunch = false;
      });
      await reveal.focus();
      await page.keyboard.press('Tab');
      assert.equal(
        await choose.evaluate(
          (button) =>
            button === document.activeElement && getComputedStyle(button).outlineStyle === 'solid',
        ),
        true,
      );
      await choose.press('Enter');
      await useEditor.click();
      const editorButton = page.getByRole('button', { name: '用 VS Code 打开当前文件' });
      await editorButton.waitFor();
      if (editorIcon)
        assert.equal(await editorButton.locator(pngIcon).getAttribute('src'), editorIcon);
      assert.deepEqual((await waitForExternalFileCalls(application, 4)).at(-1), editorCall(path));

      await application.close();
      application = await launchFileApplication(profile, environment);
      const reopened = await application.firstWindow();
      await observeExternalFileCalls(application, executable);
      await reopened.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await reopened.evaluate(() => window.limea.getSkills());
      assert.equal(
        await reopened.evaluate(() => localStorage.getItem('limea.files.external-open-app')),
        'vscode',
      );
      await reopened.getByRole('button', { name: '文件', exact: true }).click();
      await reopened.getByRole('button', { name: '用 VS Code 打开工作区文件夹' }).click();
      assert.deepEqual(await waitForExternalFileCalls(application, 1), [editorCall(root)]);
    } finally {
      await application?.close();
      await rm(profile, { recursive: true, force: true });
    }
  },
);
