import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { Workspace } from '../src/shared/contracts/workspaces.ts';
import {
  observeExternalFileCalls,
  prepareEditorExecutable,
  waitForExternalFileCalls,
} from './fixtures/external-file-open.ts';

declare const window: Window & { limea: DesktopApi };

const primarySession = 'reference-primary';
const secondarySession = 'reference-secondary';
const largeReference = 'src/large.ts:5000–5003';

function seedReferences(profile: string, primary: Workspace, secondary: Workspace) {
  const database = new DatabaseSync(join(profile, 'storage', 'limea.sqlite'));
  const now = Date.now();
  const reply = [
    '文件引用持久化回归。',
    '[错误的显示标签](src/large.ts#L5000-L5003)',
    '[超过文件末尾](src/large.ts#L7000)',
    '[Markdown 指定行](README.md#L3)',
    '[Markdown 整文件](README.md)',
    '[深行文档整文件](docs/deep.md)',
    '[深行文档定位](docs/deep.md#L5000)',
    '[中文文件](docs/%E4%B8%AD%E6%96%87%20%28%E7%A4%BA%E4%BE%8B%29.txt#L2)',
    '[丢失文件](missing.ts#L2)',
    '[越界链接](./src/%2e%2e/%2e%2e/escape.ts#L2)',
    '[错误行号](src/large.ts#L0)',
  ].join('\n\n');
  try {
    database.exec('BEGIN');
    database
      .prepare(
        'INSERT INTO workspaces(workspace_id,root,kind,last_selected_at,visible) VALUES (?,?,?,?,1)',
      )
      .run(secondary.workspaceId, secondary.root, secondary.kind, now);
    const session = database.prepare(
      'INSERT INTO sessions(session_id,title,preview,created_at,updated_at,next_sequence,workspace_id,workspace_root,workspace_bound_at) VALUES (?,?,?,?,?,3,?,?,?)',
    );
    const run = database.prepare(
      "INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at,workspace_id,workspace_root,permission_mode,policy_version) VALUES (?,?,?,?,?,'completed',?,?,?,?,'request',1)",
    );
    const message = database.prepare(
      "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,revision,content,created_at,updated_at) VALUES (?,?,?,?,?,'complete',1,?,?,?)",
    );
    const part = database.prepare(
      "INSERT INTO message_parts(message_id,part_id,ordinal,kind,content,state,started_at,ended_at) VALUES (?,?,0,'text',?,'complete',?,?)",
    );
    for (const [sessionId, title, workspace, content] of [
      [primarySession, '文件引用主工作区', primary, reply],
      [secondarySession, '文件引用另一工作区', secondary, '[第二工作区](src/large.ts#L12)'],
    ] as const) {
      const userId = `${sessionId}:user`;
      const assistantId = `${sessionId}:assistant`;
      const runId = `${sessionId}:run`;
      session.run(
        sessionId,
        title,
        '验证已保存的文件引用',
        now,
        now,
        workspace.workspaceId,
        workspace.root,
        now,
      );
      run.run(
        runId,
        sessionId,
        runId,
        userId,
        assistantId,
        now,
        now + 1,
        workspace.workspaceId,
        workspace.root,
      );
      message.run(userId, sessionId, runId, 1, 'user', '查看文件引用', now, now);
      message.run(assistantId, sessionId, runId, 2, 'assistant', content, now, now + 1);
      part.run(assistantId, `${assistantId}:text`, content, now, now + 1);
    }
    database.exec('COMMIT');
    assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    database.close();
  }
}

function referenceLink(page: Page, target: string, sessionId = primarySession) {
  return page
    .locator(`.chat-message-row[data-message-id="${sessionId}:assistant"]`)
    .getByRole('link', { name: `打开文件引用：${target}`, exact: true });
}

async function checkReferenceMenu(page: Page, app: ElectronApplication, root: string) {
  const link = referenceLink(page, largeReference);
  const menu = page.getByRole('menu');
  const item = (name: string) => menu.getByRole('menuitem', { name, exact: true });
  await link.click({ button: 'right' });
  await item('复制路径').waitFor();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), [
    '复制路径',
    '打开文件',
    '在文件管理器中显示',
    '用 VS Code 打开',
  ]);
  if (process.platform === 'win32') {
    const icons = await page.evaluate(() => window.limea.files.getExternalOpenIcons!());
    assert.ok(icons['file-manager'] && icons.vscode);
    assert.notEqual(icons['file-manager'], icons.vscode);
    for (const [label, expected] of [
      ['在文件管理器中显示', icons['file-manager']],
      ['用 VS Code 打开', icons.vscode],
    ] as const) {
      const icon = item(label).locator('img');
      assert.equal(await icon.getAttribute('src'), expected);
      await icon.evaluate((img: HTMLImageElement) => img.decode());
    }
  }
  await mkdir(resolve('artifacts'), { recursive: true });
  await menu.screenshot({ path: resolve('artifacts/file-reference-menu-test.png') });

  // 仅记录实际写入值，避免覆盖运行测试的用户剪贴板。
  await page.evaluate(() => {
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied = text;
        },
        readText: async () => copied,
      },
    });
  });
  await item('复制路径').click();
  await item('已复制').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'src/large.ts');
  await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'));
  await item('在文件管理器中显示').click();
  assert.deepEqual(await waitForExternalFileCalls(app, 1), [
    ['reveal', join(root, 'src', 'large.ts')],
  ]);

  await referenceLink(page, 'docs/中文 (示例).txt:2').click({ button: 'right' });
  await item('用 VS Code 打开').click();
  const editor = (await waitForExternalFileCalls(app, 2)).at(-1);
  assert.equal(editor?.[0], 'editor');
  assert.equal(editor[2].at(-1), join(root, 'docs', '中文 (示例).txt'));
  assert.equal(
    await page.evaluate(() => localStorage.getItem('limea.files.external-open-app')),
    null,
  );

  await referenceLink(page, 'missing.ts:2').click({ button: 'right' });
  await item('在文件管理器中显示').click();
  const error = page.getByRole('alert').filter({ hasText: '文件已不存在' });
  await error.getByRole('button', { name: '关闭错误提示' }).click();
  assert.equal((await waitForExternalFileCalls(app, 2)).length, 2);
  assert.equal(
    await page.getByRole('button', { name: '展开右侧栏', exact: true }).isVisible(),
    true,
  );
  await link.click({ button: 'right' });
  await item('打开文件').click();
}

async function assertSourceLine(page: Page, line: number, referenced = false) {
  await page.waitForFunction(
    ({ line, referenced }) => {
      const viewport = document.querySelector('.file-code-scroll');
      const row = viewport?.querySelector<HTMLElement>(`[data-line="${line}"]`);
      if (!viewport || !row || (referenced && row.dataset.referenced !== 'true')) return false;
      const bounds = viewport.getBoundingClientRect();
      const target = row.getBoundingClientRect();
      return target.top >= bounds.top - 1 && target.bottom <= bounds.bottom + 1;
    },
    { line, referenced },
    { timeout: 10_000 },
  );
}

async function readingAnchor(page: Page) {
  return page.locator('.file-code-scroll').evaluate((viewport) => {
    const top =
      viewport.getBoundingClientRect().top + parseFloat(getComputedStyle(viewport).paddingTop);
    const row = [...viewport.querySelectorAll<HTMLElement>('.file-code-line')].find(
      (element) => element.getBoundingClientRect().bottom > top,
    );
    if (!row) throw new Error('No visible source line');
    return { line: Number(row.dataset.line), offset: top - row.getBoundingClientRect().top };
  });
}

async function assertReadingAnchor(page: Page, anchor: { line: number; offset: number }) {
  await page
    .waitForFunction(
      ({ line, offset }) => {
        const viewport = document.querySelector('.file-code-scroll');
        const row = viewport?.querySelector(`[data-line="${line}"]`);
        if (!viewport || !row) return false;
        const top =
          viewport.getBoundingClientRect().top + parseFloat(getComputedStyle(viewport).paddingTop);
        const bounds = row.getBoundingClientRect();
        return (
          bounds.top <= top + 1 && bounds.bottom > top && Math.abs(top - bounds.top - offset) <= 2
        );
      },
      anchor,
      { timeout: 10_000 },
    )
    .catch(async (error) => {
      console.error('reading-anchor', {
        expected: anchor,
        actual: await readingAnchor(page),
        viewport: await page.locator('.file-code-scroll').evaluate((viewport) => ({
          scrollTop: viewport.scrollTop,
          padding: getComputedStyle(viewport).paddingTop,
          top: viewport.getBoundingClientRect().top,
          rows: [...viewport.querySelectorAll<HTMLElement>('.file-code-line')]
            .slice(0, 4)
            .map((row) => ({
              line: row.dataset.line,
              top: row.getBoundingClientRect().top,
              height: row.getBoundingClientRect().height,
            })),
        })),
      });
      throw error;
    });
}

test('持久文件引用打开右栏、深行定位、阅读恢复与工作区隔离', { timeout: 120_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-file-reference-electron-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let application: ElectronApplication | undefined;
  let page: Page | undefined;
  const errors: string[] = [];
  const processOutput: string[] = [];
  const launch = async () => {
    application = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve('.')],
      env,
    });
    for (const stream of [application.process().stdout, application.process().stderr])
      stream?.on('data', (chunk: Buffer) => {
        processOutput.push(chunk.toString());
        if (processOutput.length > 50) processOutput.shift();
      });
    const windowPage = await application.firstWindow();
    windowPage.on('pageerror', (error) => errors.push(error.message));
    await windowPage.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    // 壳就绪早于聊天后台；复用已有桌面文件回归的服务初始化入口。
    await windowPage.evaluate(() => window.limea.getSkills());
    await windowPage.locator('.cy-composer textarea').waitFor();
    const mainWindow = await application.browserWindow(windowPage);
    await mainWindow.evaluate((win) => win.setSize(1800, 1000));
    return windowPage;
  };
  try {
    page = await launch();
    const primary = await page.evaluate(
      async () => (await window.limea.getWorkspaces()).defaultWorkspace,
    );
    assert.ok(resolve(primary.root).startsWith(resolve(profile)));
    const secondary: Workspace = {
      workspaceId: 'reference-second-workspace',
      root: join(profile, 'second-workspace'),
      kind: 'conversation',
      lastSelectedAt: Date.now(),
      visible: true,
    };
    await mkdir(join(primary.root, 'src'), { recursive: true });
    await mkdir(join(primary.root, 'docs'), { recursive: true });
    await mkdir(join(secondary.root, 'src'), { recursive: true });
    await writeFile(
      join(primary.root, 'src', 'large.ts'),
      Array.from(
        { length: 6000 },
        (_, index) => `// FIRST_WORKSPACE logical line ${index + 1}`,
      ).join('\n') + '\n',
    );
    await writeFile(
      join(primary.root, 'README.md'),
      '# 引用预览标题\n\n第三行文档内容\n\n[文档内链接](./peer.md)\n',
    );
    await writeFile(
      join(primary.root, 'docs', 'deep.md'),
      Array.from({ length: 6000 }, (_, index) =>
        index === 0
          ? '# 深行文档标题'
          : index % 3 === 0
            ? ''
            : `深行文档段落 ${index + 1}：保留原来的渲染阅读位置`,
      ).join('\n') + '\n',
    );
    await writeFile(
      join(primary.root, 'docs', '中文 (示例).txt'),
      '第一行\n中文路径真实命中\n第三行\n',
    );
    await writeFile(
      join(secondary.root, 'src', 'large.ts'),
      Array.from({ length: 20 }, (_, index) => `// SECOND_WORKSPACE line ${index + 1}`).join('\n') +
        '\n',
    );
    await application!.close();
    application = undefined;
    seedReferences(profile, primary, secondary);
    const { executable, environment } = await prepareEditorExecutable(profile);
    Object.assign(env, environment);
    page = await launch();
    await observeExternalFileCalls(application!, executable);
    await page.locator('.sidebar-session').filter({ hasText: '文件引用主工作区' }).first().click();
    const deepLink = referenceLink(page, largeReference);
    await deepLink.waitFor();
    const collapse = page.getByRole('button', { name: '收起右侧栏', exact: true });
    if (await collapse.count()) await collapse.click();
    await page.getByRole('button', { name: '展开右侧栏', exact: true }).waitFor();
    await checkReferenceMenu(page, application!, primary.root);
    await assertSourceLine(page, 5000, true);
    await assertSourceLine(page, 5003, true);
    assert.match(
      await page.locator('.file-code-line[data-line="5000"]').innerText(),
      /FIRST_WORKSPACE/,
    );
    assert.equal(await page.locator('.file-code-line[data-referenced="true"]').count(), 4);
    assert.equal(await page.getByRole('button', { name: '收起右侧栏', exact: true }).count(), 1);
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/file-reference-deep-line.png') });

    await page.locator('.file-code-scroll').evaluate((viewport) => {
      viewport.scrollTop += 800;
    });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await deepLink.click({ button: 'middle' });
    await assertSourceLine(page, 5000, true);
    assert.equal(application!.context().pages().length, 1, '内部文件地址不打开浏览器页面');

    await page.locator('.file-code-scroll').evaluate((viewport) => {
      viewport.scrollTop += 317;
    });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    const anchor = await readingAnchor(page);
    assert.ok(anchor.line > 5000);
    await referenceLink(page, 'README.md').click();
    await page
      .locator('.file-preview-area')
      .getByRole('heading', { name: '引用预览标题', exact: true })
      .waitFor();
    await page.getByRole('tab', { name: 'large.ts', exact: true }).click();
    await assertReadingAnchor(page, anchor);
    const previousScroll = await page.locator('.file-code-scroll').elementHandle();
    // 触发现有窗口聚焦刷新入口，并等待真实新预览挂载，避免只断言刷新前的旧内容。
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction((element) => !element!.isConnected, previousScroll);
    await assertReadingAnchor(page, anchor);
    await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await assertReadingAnchor(page, anchor);

    await referenceLink(page, 'README.md:3').click();
    await assertSourceLine(page, 3, true);
    assert.equal(
      await page
        .getByRole('radiogroup', { name: 'Markdown 显示方式', exact: true })
        .getByRole('radio', { name: '代码', exact: true })
        .getAttribute('aria-checked'),
      'true',
    );
    await referenceLink(page, 'README.md').click();
    await page
      .locator('.file-preview-area')
      .getByRole('heading', { name: '引用预览标题', exact: true })
      .waitFor();
    const beforeInnerLink = await page.getByRole('tab').count();
    await page
      .locator('.file-preview-area')
      .getByRole('link', { name: '文档内链接', exact: true })
      .click();
    assert.equal(
      await page.getByRole('tab').count(),
      beforeInnerLink,
      '文件内链接不继承聊天引用上下文',
    );

    await referenceLink(page, 'docs/deep.md').click();
    await page
      .locator('.file-preview-area')
      .getByRole('heading', { name: '深行文档标题', exact: true })
      .waitFor();
    await page.locator('.file-markdown-scroll').evaluate((viewport) => {
      viewport.scrollTop = 321;
    });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    const markdownTop = await page
      .locator('.file-markdown-scroll')
      .evaluate((viewport) => viewport.scrollTop);
    assert.equal(markdownTop, 321);
    await referenceLink(page, 'docs/deep.md:5000').click();
    await assertSourceLine(page, 5000, true);
    assert.equal(await page.locator('.file-markdown-scroll').count(), 0);
    await page.getByRole('button', { name: '关闭行定位', exact: true }).click();
    await page.waitForFunction(
      (top) => {
        const viewport = document.querySelector('.file-markdown-scroll');
        const heading = viewport?.querySelector('h1');
        return heading?.textContent === '深行文档标题' && Math.abs(viewport!.scrollTop - top) <= 1;
      },
      markdownTop,
      { timeout: 10_000 },
    );
    assert.match(await page.locator('.file-markdown-content').innerText(), /深行文档段落 2：/);
    assert.equal(await page.locator('.file-code-scroll').count(), 0);

    assert.equal(await referenceLink(page, 'src/large.ts:0').count(), 0);
    assert.equal(await page.getByRole('link', { name: /越界链接/ }).count(), 0);
    await referenceLink(page, 'src/large.ts:7000').click();
    await page
      .locator('.file-preview-area')
      .getByText('无法定位第 7000 行，当前文件共 6000 行', { exact: true })
      .waitFor();
    await referenceLink(page, 'missing.ts:2').click();
    await page.locator('.file-preview-area').getByText('文件已不存在', { exact: true }).waitFor();

    const chinese = referenceLink(page, 'docs/中文 (示例).txt:2');
    await chinese.focus();
    await chinese.press('Enter');
    await assertSourceLine(page, 2, true);
    assert.match(
      await page.locator('.file-code-line[data-line="2"]').innerText(),
      /中文路径真实命中/,
    );
    const mainWindow = await application!.browserWindow(page);
    await mainWindow.evaluate((win) => win.setSize(940, 760));
    // 缩窄后文件树会自动收起；等待该状态，避免点击已改名的旧按钮。
    const narrowPreview = page.locator('.file-workspace[data-mode="preview"]:visible');
    await page.waitForFunction(
      (element) =>
        element &&
        element.clientWidth > 0 &&
        element.clientWidth <= 450 &&
        element.querySelector('.file-workspace-body')?.getAttribute('data-tree-visible') ===
          'false',
      await narrowPreview.elementHandle(),
    );
    await narrowPreview.getByRole('button', { name: '显示文件树', exact: true }).waitFor();
    await assertSourceLine(page, 2, true);
    await page.screenshot({ path: resolve('artifacts/file-reference-narrow.png') });

    await mainWindow.evaluate((win) => win.setSize(1800, 1000));
    await page
      .locator('.sidebar-session')
      .filter({ hasText: '文件引用另一工作区' })
      .first()
      .click();
    const secondLink = referenceLink(page, 'src/large.ts:12', secondarySession);
    await secondLink.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在文件管理器中显示' }).click();
    assert.deepEqual((await waitForExternalFileCalls(application!, 3)).at(-1), [
      'reveal',
      join(secondary.root, 'src', 'large.ts'),
    ]);
    await secondLink.focus();
    await secondLink.press('Enter');
    await assertSourceLine(page, 12, true);
    assert.match(
      await page.locator('.file-code-line[data-line="12"]').innerText(),
      /SECOND_WORKSPACE/,
    );
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(processOutput.join('').slice(-6000));
    if (page && !page.isClosed()) {
      await mkdir(resolve('artifacts'), { recursive: true });
      await page
        .screenshot({ path: resolve('artifacts/file-reference-failure.png') })
        .catch(() => {});
    }
    throw error;
  } finally {
    await application?.close();
    assert.ok(
      resolve(profile).startsWith(resolve(tmpdir()) + '\\') ||
        resolve(profile).startsWith(resolve(tmpdir()) + '/'),
    );
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
