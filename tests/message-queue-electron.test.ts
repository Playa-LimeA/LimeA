import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, realpath, rename, rm, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
declare const window: Window & { limea: DesktopApi };

test(
  '工作模式新会话在重启后记住项目，尊重显式选择并跳过失效项目',
  { timeout: 60000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-last-work-project-'));
    const firstProject = 'workspace-one';
    const secondProject = 'workspace-two';
    const learnProject = 'learn-project';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(directory, 'profile'),
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const launch = () =>
      electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
    let app: ElectronApplication | undefined;
    try {
      app = await launch();
      let page = await app.firstWindow();
      const visible = () => page.locator('.workspace-root:visible');
      await visible().waitFor();
      if (await page.evaluate(() => document.documentElement.lang !== 'zh-CN')) {
        await page.evaluate(() => localStorage.setItem('limea.language', 'zh-CN'));
        await page.reload();
      }
      const projectSelector = () => visible().getByRole('button', { name: /^选择目录:/ });
      const expectProject = (name: string) =>
        visible()
          .getByRole('button', { name: `选择目录: ${name}`, exact: true })
          .and(page.locator(':enabled'))
          .waitFor({ timeout: 15000 });
      const chooseProject = async (name: string) => {
        await projectSelector().click();
        await page.getByRole('menuitem', { name, exact: true }).click();
      };
      const newSession = async (shortcut = false) => {
        const composer = visible().locator('.cy-composer textarea');
        await composer.fill('新建会话应清空当前草稿');
        if (shortcut) await composer.press('ControlOrMeta+n');
        else
          await visible()
            .getByRole('button', { name: /^新建会话/ })
            .click();
        await t.waitFor(async () => assert.equal(await composer.inputValue(), ''));
        await visible().locator('.chat-header[data-welcome="true"]').waitFor({ state: 'attached' });
      };
      const chooseDirectory = async (project: string) => {
        const path = join(directory, project);
        await mkdir(path);
        await app!.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
        }, path);
      };
      const projectRow = (name: string) =>
        visible().locator('.sidebar-project-row').filter({ hasText: name });
      const switchTo = async (mode: 'Work' | 'Learn') => {
        await visible().locator('.cy-mode-switch').getByText(mode, { exact: true }).click();
        await visible()
          .and(page.locator(`[data-conversation-mode="${mode.toLowerCase()}"]`))
          .waitFor();
      };

      await expectProject('打开项目');
      await chooseDirectory(firstProject);
      await projectSelector().click();
      await createProjectFromOpenMenu(page);
      await expectProject(firstProject);
      await newSession();
      await expectProject(firstProject);
      await newSession(true);
      await expectProject(firstProject);

      await chooseDirectory(secondProject);
      await page.evaluate(() => window.limea.chooseWorkspace(crypto.randomUUID(), 'work'));
      await newSession();
      await expectProject(firstProject);
      const secondProjectRow = projectRow(secondProject);
      await secondProjectRow
        .locator('.sidebar-project-folder-toggle[aria-expanded="true"]')
        .click();
      await secondProjectRow.locator('.sidebar-project-open').click();
      await expectProject(secondProject);

      await chooseDirectory(learnProject);
      await page.evaluate(() => window.limea.chooseWorkspace(crypto.randomUUID(), 'learn'));
      await switchTo('Learn');
      await expectProject('打开项目');
      await chooseProject(learnProject);
      await expectProject(learnProject);
      await switchTo('Work');
      await newSession();
      await expectProject(secondProject);

      await app.close();
      app = undefined;
      app = await launch();
      page = await app.firstWindow();
      await expectProject(secondProject);

      await chooseProject('不在项目中工作');
      await expectProject('打开项目');
      await newSession();
      await expectProject('打开项目');

      await chooseProject(secondProject);
      await expectProject(secondProject);
      await projectRow(secondProject)
        .getByRole('button', { name: '项目操作', exact: true })
        .click();
      await page.getByRole('menuitem', { name: '归档项目', exact: true }).click();
      await projectRow(secondProject).waitFor({ state: 'hidden' });
      await newSession();
      await expectProject('打开项目');

      await chooseProject(firstProject);
      await expectProject(firstProject);
      await app.close();
      app = undefined;
      await rename(join(directory, firstProject), join(directory, 'moved-workspace'));
      app = await launch();
      page = await app.firstWindow();
      await expectProject('打开项目');
      await newSession();
      await expectProject('打开项目');
    } finally {
      await app?.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);

test(
  '输入框组字不误发，运行中入队和引导，编辑队首阻止派发，停止保留草稿并显式继续',
  { timeout: 120000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-message-queue-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    const received: string[] = [];
    const gates: PromiseWithResolvers<void>[] = [];
    const gate = () => {
      const value = Promise.withResolvers<void>();
      gates.push(value);
      return value;
    };
    const first = gate();
    const steerStep = gate();
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      received.push(body);
      const index = received.length;
      // 按最后一条真人消息回答（跳过每步追加的运行时提示）；第 1 次请求等待测试放行。
      const messages = (JSON.parse(body) as { messages: { role: string; content: unknown }[] })
        .messages;
      const last =
        messages
          .filter((m) => m.role === 'user')
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
          .filter(
            (text) => !text.startsWith('Runtime notice') && !text.startsWith('[LimeA runtime'),
          )
          .at(-1) ?? '';
      if (index === 1) await first.promise;
      if (last.includes('顺便检查')) await steerStep.promise;
      if (last.includes('长任务')) await gates.at(-1)!.promise;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        protocolStream('chat-completions', {
          chunks: [
            index === 1
              ? '看似最终的回复'
              : last.includes('之后再做')
                ? '继续后的回复'
                : last.includes('排队二')
                  ? '第三轮完成'
                  : last.includes('排队一')
                    ? '第二轮完成'
                    : last.includes('顺便检查')
                      ? '已按调整完成'
                      : '好的',
          ],
        }),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(directory, 'profile'),
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      const waitFor = async (predicate: (arg: string) => unknown, arg = '') => {
        for (let i = 0; i < 200; i++) {
          if (await page.evaluate(predicate, arg)) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('Timed out: ' + predicate.toString());
      };
      const until = async (check: () => boolean) => {
        for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 100));
        assert.ok(check());
      };
      const composer = page.getByPlaceholder(
        /配置模型后即可开始对话|向 LimeA 提问|模型运行中，消息会排队/,
      );
      await composer.waitFor();
      await waitFor(async () => {
        try {
          return (await window.limea.listModelServices()).length > 0;
        } catch {
          return false;
        }
      });
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'minimax-cn')!;
          const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'Queue fixture',
            providerId: channel.providerId,
            protocol: 'chat-completions',
            baseURL,
            apiKey: 'fixture-only',
            makeActive: true,
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      await composer.waitFor();
      const chooseDirectory = async () => {
        await page.getByRole('button', { name: /^选择目录:/ }).click();
        await createProjectFromOpenMenu(page);
      };
      await t.test('无效目录提示紧贴输入框，可关闭并保留草稿', async () => {
        const missing = join(directory, 'missing');
        await mkdir(missing);
        await app!.evaluate(({ dialog }, missing) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [missing] });
        }, missing);
        const existing = await page.evaluate(() =>
          window.limea.chooseWorkspace(crypto.randomUUID(), 'work'),
        );
        assert.ok(existing);
        await rename(missing, join(directory, 'old-missing'));
        const chooseUnavailable = async () => {
          await page.getByRole('button', { name: /^选择目录:/ }).click();
          await page.getByRole('menuitem', { name: 'missing', exact: true }).click();
        };
        await composer.fill('错误出现时保留的草稿');
        await chooseUnavailable();
        const notice = page
          .getByRole('alert')
          .filter({ hasText: '所选工作区不可用，请重新选择目录' });
        await notice.waitFor();
        const noticeBox = await notice.boundingBox();
        const inputBox = await page.locator('.cy-composer-shell:visible').boundingBox();
        const itemSlot = await notice.getAttribute('data-slot');
        await notice.getByRole('button', { name: '关闭错误提示', exact: true }).click();
        await notice.waitFor({ state: 'hidden' });
        assert.equal(await composer.inputValue(), '错误出现时保留的草稿');
        assert.equal(itemSlot, 'item');
        assert.ok(noticeBox && inputBox);
        const gap = inputBox.y - (noticeBox.y + noticeBox.height);
        assert.ok(gap >= -1 && gap <= 24, `提示与输入框的间距为 ${gap}px`);
        await chooseUnavailable();
        await notice.waitFor();
        await notice.getByRole('button', { name: '关闭错误提示', exact: true }).press('Enter');
        await notice.waitFor({ state: 'hidden' });
        await page.evaluate((id) => window.limea.removeWorkspace(id, 'work'), existing.workspaceId);
      });
      await t.test('项目菜单按文件夹名搜索，仅露出四行且底部操作可用', async () => {
        const names = ['Atlas', '中文项目', 'Cedar', 'Delta', 'Ember', 'Fjord'];
        for (const name of names) {
          const project = join(directory, name);
          await mkdir(project);
          await app!.evaluate(({ dialog }, path) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
          }, project);
          await page.evaluate(() => window.limea.chooseWorkspace(crypto.randomUUID(), 'work'));
        }

        const selector = page.getByRole('button', { name: /^选择目录:/ });
        await selector.click();
        const menu = page.getByRole('menu', { name: '项目列表', exact: true });
        const search = page.getByRole('textbox', { name: '搜索项目', exact: true });
        const noProject = menu.getByRole('menuitem', { name: '不在项目中工作', exact: true });
        const add = menu.getByRole('menuitem', { name: '创建项目', exact: true });
        const projects = menu.locator('.workspace-choice-projects');
        const rows = projects.locator('[data-project]');
        await rows.nth(names.length - 1).waitFor({ state: 'attached' });
        assert.equal(await rows.count(), names.length);
        await search.and(page.locator(':focus')).waitFor();
        const footerStyles = await menu
          .locator('.workspace-choice-actions [role="menuitem"]')
          .evaluateAll((items) =>
            items.map((item) => {
              const icon = item.querySelector('svg')!.getBoundingClientRect();
              const label = item.querySelector('span')!.getBoundingClientRect();
              return {
                color: getComputedStyle(item).color,
                iconWidth: icon.width,
                labelLeft: label.left,
              };
            }),
          );
        assert.deepEqual(footerStyles[0], footerStyles[1]);
        const dimensions = await projects.evaluate((list) => ({
          visibleHeight: list.clientHeight,
          scrollHeight: list.scrollHeight,
          rowHeight: list.firstElementChild!.getBoundingClientRect().height,
        }));
        assert.equal(dimensions.visibleHeight, 4 * dimensions.rowHeight);
        assert.ok(dimensions.scrollHeight > dimensions.visibleHeight);
        await projects.hover();
        const footerOffset = () =>
          add.evaluate(
            (item) =>
              item.getBoundingClientRect().top -
              item.closest('[role="dialog"]')!.getBoundingClientRect().top,
          );
        const footerBeforeScroll = await footerOffset();
        await page.mouse.wheel(0, 240);
        await page.waitForFunction(
          () => (document.querySelector('.workspace-choice-projects')?.scrollTop ?? 0) > 0,
        );
        assert.equal(await footerOffset(), footerBeforeScroll);

        await search.fill('cEd');
        const cedar = projects.getByRole('menuitem', { name: 'Cedar', exact: true });
        await cedar.waitFor();
        assert.deepEqual(await rows.allTextContents(), ['Cedar']);
        await search.dispatchEvent('compositionstart');
        await search.dispatchEvent('keydown', { key: 'Enter', code: 'Enter' });
        assert.equal(await menu.isVisible(), true);
        await search.dispatchEvent('compositionend');
        await search.press('Enter');
        await menu.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: '选择目录: Cedar', exact: true }).click();
        assert.equal(await search.inputValue(), '');
        assert.equal(await cedar.getAttribute('aria-current'), 'true');

        await search.fill('没有这个项目');
        await menu.getByText('没有匹配的项目', { exact: true }).waitFor();
        await search.press('Enter');
        assert.equal(await menu.isVisible(), true);
        await search.press('ArrowDown');
        await noProject.and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Shift+Tab');
        await search.and(page.locator(':focus')).waitFor();
        await search.press('Tab');
        await noProject.and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Enter');
        await menu.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: '选择目录: 打开项目', exact: true }).waitFor();
      });
      await t.test('创建多文件夹项目，悬停编辑后按新的主要目录显示分支', async () => {
        const paths = [join(directory, 'frontend'), join(directory, 'backend')] as const;
        for (const [index, path] of paths.entries()) {
          await mkdir(path);
          execFileSync('git', ['init', '-b', index === 0 ? 'frontend-main' : 'backend-dev', path]);
          execFileSync('git', [
            '-C',
            path,
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.invalid',
            '-c',
            'commit.gpgSign=false',
            'commit',
            '--allow-empty',
            '-m',
            'Fixture',
          ]);
        }
        await app!.evaluate(({ dialog }, filePaths) => {
          dialog.showOpenDialog = async (_parent, options?) => {
            if (!options?.properties?.includes('multiSelections'))
              throw new Error('expected native multi-selection');
            return { canceled: false, filePaths: [...filePaths] };
          };
        }, paths);
        const trigger = page.getByRole('button', { name: /^选择目录:/ });
        await trigger.click();
        await page.getByRole('menuitem', { name: '创建项目', exact: true }).click();
        const editor = page.getByRole('dialog', { name: '创建本地项目', exact: true });
        const create = editor.getByRole('button', { name: '创建项目', exact: true });
        const addFolders = editor.getByRole('button', { name: '添加文件夹', exact: true });
        assert.equal(await create.isDisabled(), true);
        await editor.getByLabel('名称', { exact: true }).fill('前后端项目');
        await addFolders.click();
        await editor.getByTitle(paths[0], { exact: true }).waitFor();
        assert.equal(
          await editor
            .locator('li')
            .filter({ has: page.getByTitle(paths[0], { exact: true }) })
            .getByText('主要', { exact: true })
            .count(),
          1,
        );
        const folderRow = editor.getByRole('listitem').last();
        const [rowBounds, addBounds, folderIcon, addIcon] = await Promise.all([
          folderRow.boundingBox(),
          addFolders.boundingBox(),
          folderRow.locator('> svg').boundingBox(),
          addFolders.locator('> svg').boundingBox(),
        ]);
        assert.ok(rowBounds && addBounds && folderIcon && addIcon);
        assert.deepEqual(
          [addBounds.x, addBounds.width, addBounds.height, addIcon.x, addIcon.width],
          [rowBounds.x, rowBounds.width, rowBounds.height, folderIcon.x, folderIcon.width],
          '添加文件夹与文件夹行等宽、等高，图标大小和位置一致',
        );
        await editor.screenshot({ path: 'artifacts/project-editor-multiple-folders.png' });
        await create.click();
        await editor.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: '选择目录: 前后端项目', exact: true }).waitFor();
        await page.locator('.chat-composer-branch').getByText('frontend-main').waitFor();
        await trigger.click();
        const project = page.getByRole('menuitem', { name: '前后端项目', exact: true });
        const edit = page.getByRole('menuitem', { name: '编辑项目 前后端项目', exact: true });
        assert.equal(await edit.evaluate((item) => getComputedStyle(item).opacity), '0');
        await project.hover();
        assert.equal(await edit.evaluate((item) => getComputedStyle(item).opacity), '1');
        await edit.click();
        const editDialog = page.getByRole('dialog', { name: '编辑项目', exact: true });
        const backend = editDialog
          .locator('li')
          .filter({ has: page.getByTitle(paths[1], { exact: true }) });
        await backend.getByRole('button', { name: '设为主要', exact: true }).click();
        await editDialog.getByRole('button', { name: '保存项目', exact: true }).click();
        await editDialog.waitFor({ state: 'hidden' });
        await page.locator('.chat-composer-branch').getByText('backend-dev').waitFor();
        const saved = await page.evaluate(async () =>
          (await window.limea.getWorkspaces('work')).recent.find(
            (item) => item.name === '前后端项目',
          ),
        );
        assert.ok(saved);
        assert.equal(saved.root, await realpath(paths[1]));
        assert.deepEqual(
          saved.folders?.map(({ path }) => path),
          await Promise.all(paths.map((path) => realpath(path))),
        );
        await page.evaluate((id) => window.limea.removeWorkspace(id, 'work'), saved.workspaceId);
        await app!.evaluate(({ dialog }, primary) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [primary] });
        }, paths[1]);
        await chooseDirectory();
        const restored = await page.evaluate(async () =>
          (await window.limea.getWorkspaces('work')).recent.find(
            (item) => item.name === '前后端项目',
          ),
        );
        assert.equal(restored?.workspaceId, saved.workspaceId);
        assert.deepEqual(restored?.folders, saved.folders);
      });
      await t.test('侧栏取消保留草稿，目录确认后发生改指向时拒绝保存', async () => {
        await composer.fill('原来的草稿');
        await page.getByRole('button', { name: '添加项目', exact: true }).click();
        const editor = page.getByRole('dialog', { name: '创建本地项目', exact: true });
        await editor.getByRole('button', { name: '取消', exact: true }).click();
        await editor.waitFor({ state: 'hidden' });
        assert.equal(await composer.inputValue(), '原来的草稿');

        const selected = join(directory, 'selected');
        const redirected = join(directory, 'redirected');
        await mkdir(selected);
        await mkdir(redirected);
        await app!.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
        }, selected);
        const ids = await page.evaluate(async () => {
          const form = crypto.randomUUID();
          await window.limea.openProjectEditor(form);
          return { form, selected: (await window.limea.pickProjectFolders(form))[0]! };
        });
        await rename(selected, join(directory, 'formerly-selected'));
        await symlink(redirected, selected, process.platform === 'win32' ? 'junction' : 'dir');
        const rejected = await page.evaluate(async ({ form, selected }) => {
          try {
            await window.limea.saveProject(
              form,
              { name: '换址项目', primary: selected, folders: [selected] },
              'work',
            );
            return false;
          } catch {
            return true;
          } finally {
            await window.limea.closeProjectEditor(form);
          }
        }, ids);
        assert.equal(rejected, true);
        assert.equal(
          await page.evaluate(async () =>
            (await window.limea.getWorkspaces('work')).recent.some(
              (item) => item.name === '换址项目',
            ),
          ),
          false,
        );
      });
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, root);
      await chooseDirectory();
      const permission = page.getByRole('combobox', { name: /^权限:/ });
      await permission.click();
      await page.getByRole('option', { name: /^请求审批/ }).click();

      const composerBox = page.locator('.chat-composer-box');
      const borderColor = () =>
        composerBox.evaluate((element) => getComputedStyle(element).borderColor);
      await composer.focus();
      await composer.blur();
      const idleBorderColor = await borderColor();
      await composer.fill('第一条');
      assert.equal(await borderColor(), idleBorderColor, '输入框聚焦时保持原有边框颜色');
      await composer.press('Shift+Enter');
      await page.keyboard.insertText('下一行');
      const firstDraft = '第一条\n下一行';
      assert.equal(await composer.inputValue(), firstDraft);
      const send = page.getByRole('button', { name: '发送', exact: true });
      const add = page.getByRole('button', { name: '添加到输入框', exact: true });
      assert.equal(await send.getAttribute('title'), null);
      assert.equal(await add.getAttribute('title'), null);
      assert.equal(await send.isEnabled(), true);
      await composer.dispatchEvent('compositionstart');
      // 即使这一按键没有原生 isComposing 标记，仍在组字的编辑器也不能发送。
      await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter' });
      assert.deepEqual(
        await page.evaluate(() => window.limea.listSessions().then((r) => r.items)),
        [],
      );
      assert.equal(await composer.inputValue(), firstDraft);
      assert.equal(received.length, 0);
      assert.equal(await send.isEnabled(), true, '组字回车没有进入发送状态');
      await composer.dispatchEvent('compositionend');
      await composer.press('Enter');
      await until(() => received.length === 1);
      const session = await page.evaluate(async () => (await window.limea.listSessions()).items[0]);
      assert.ok(session?.workspaceRoot);
      assert.equal(await realpath(session.workspaceRoot), await realpath(root));
      assert.equal(session.permissionMode, 'request');
      const { sessionId } = session;
      // 运行中发送进入队列：持久入队成功才清空草稿，不影响当前运行。
      await composer.fill('排队一');
      await composer.press('Enter');
      const queue = page.getByLabel('排队消息', { exact: true });
      await queue.getByText('排队一').waitFor();
      const queueToggle = queue.getByRole('button', { name: /^排队消息/ });
      await queueToggle.click();
      assert.equal(await queueToggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await queue.getByRole('listitem').count(), 0);
      await queueToggle.click();
      await queue.getByRole('listitem').filter({ hasText: '排队一' }).waitFor();
      assert.equal(await composer.inputValue(), '');
      await composer.fill('顺便检查');
      await composer.press('Enter');
      const steerItem = queue.getByRole('listitem').filter({ hasText: '顺便检查' });
      await steerItem.waitFor();
      await steerItem.getByRole('button', { name: '引导' }).click();
      await steerItem.getByText('等待引导').waitFor();
      await steerItem.getByRole('button', { name: '撤回引导', exact: true }).click();
      await steerItem.getByText('排队', { exact: true }).waitFor();
      await steerItem.getByRole('button', { name: '引导', exact: true }).click();
      await steerItem.getByText('等待引导').waitFor();
      await page.screenshot({ path: 'artifacts/message-queue-panel.png' });

      const userMessages = () =>
        page.evaluate(
          async (sessionId) =>
            (await window.limea.listMessages({ sessionId, limit: 20 })).items
              .filter((message) => message.role === 'user')
              .map((message) => message.content),
          sessionId,
        );

      await composer.fill('排队二');
      await composer.press('Enter');
      await queue.getByText('排队二', { exact: true }).waitFor();
      await composer.fill('待删除的排队消息');
      await composer.press('Enter');
      const deletedItem = queue.getByRole('listitem').filter({ hasText: '待删除的排队消息' });
      await deletedItem.getByRole('button', { name: '删除', exact: true }).click();
      await deletedItem.waitFor({ state: 'hidden' });
      await composer.fill('独立草稿');
      const editHead = queue
        .getByRole('listitem')
        .filter({ hasText: '排队一' })
        .getByRole('button', { name: '撤回修改', exact: true });
      const queueEditor = queue.getByRole('textbox', { name: '修改排队消息', exact: true });
      await editHead.click();
      assert.equal(await queueEditor.inputValue(), '排队一');
      await queueEditor.fill('取消后应丢弃');
      await queue.getByRole('button', { name: '取消', exact: true }).click();
      await queueEditor.waitFor({ state: 'hidden' });
      await editHead.click();
      assert.equal(await queueEditor.inputValue(), '排队一');
      await queueEditor.fill('排队一（已修改）');
      assert.equal(await composer.inputValue(), '独立草稿');

      // 放行当前轮。引导仍进同一轮，编辑中的队首和后续普通消息留在队列里。
      first.resolve();
      await until(() => received.some((body) => body.includes('顺便检查')));
      // 引导已进入请求但该步仍在运行：必须立即离开输入框队列并出现在过程区，不再滞留“发送中”。
      await steerItem.waitFor({ state: 'hidden' });
      const inFlightSteer = page.locator('.chat-steer', { hasText: '顺便检查' });
      await inFlightSteer.waitFor();
      assert.equal(await inFlightSteer.getAttribute('data-steer-state'), 'requested');
      steerStep.resolve();
      await page.locator('.chat-assistant-content', { hasText: '已按调整完成' }).first().waitFor();
      await waitFor(async (sessionId) => {
        const { queue } = await window.limea.sessionInput({ action: 'snapshot', sessionId });
        return (
          queue.activeRunId === null &&
          queue.items.map((item) => item.state).join(',') === 'editing,queued'
        );
      }, sessionId);
      assert.deepEqual(await userMessages(), [firstDraft]);
      assert.equal(await queueEditor.inputValue(), '排队一（已修改）');
      await queue.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByText('第三轮完成', { exact: true }).first().waitFor();
      await waitFor(
        async (sessionId) =>
          (await window.limea.sessionInput({ action: 'snapshot', sessionId })).queue.items
            .length === 0,
        sessionId,
      );
      assert.deepEqual(
        await userMessages(),
        [firstDraft, '排队一（已修改）', '排队二'],
        '引导不新增轮次，保存后按原顺序派发队列',
      );
      assert.equal(await composer.inputValue(), '独立草稿');
      // 第一轮已完成：过程区收起，摘要注明收到的调整，最终回复留在折叠区外。
      const firstProcess = page.locator('.chat-process').first();
      assert.match(await firstProcess.innerText(), /收到 1 条调整/);
      await page.locator('.chat-assistant-content', { hasText: '已按调整完成' }).first().waitFor();
      await firstProcess.locator('.chat-process-trigger').click();
      await page.locator('.chat-steer', { hasText: '顺便检查' }).waitFor();
      await page.screenshot({ path: 'artifacts/message-queue-steer.png' });

      // 停止是会话级：暂停队列并取消运行，显式继续后才派发。
      const longTask = gate();
      await composer.fill('长任务');
      await composer.press('Enter');
      await until(() => received.some((body) => body.includes('长任务')));
      const stoppedRunId = await page.evaluate(async (sessionId) => {
        const { queue } = await window.limea.sessionInput({ action: 'snapshot', sessionId });
        return queue.activeRunId;
      }, sessionId);
      assert.ok(stoppedRunId);
      await composer.fill('之后再做');
      await composer.press('Enter');
      await queue.getByText('之后再做').waitFor();
      const stop = page.getByRole('button', { name: '停止', exact: true });
      assert.equal(await stop.getAttribute('title'), null);
      await composer.fill('停止时保留的草稿');
      assert.equal(
        await page.getByRole('button', { name: '加入队列', exact: true }).isEnabled(),
        true,
      );
      assert.equal(await page.getByRole('button', { name: '停止', exact: true }).count(), 0);
      await add.click();
      await page.getByRole('menuitem', { name: '停止', exact: true }).click();
      await queue.getByText('已停止，排队消息暂停发送').waitFor();
      assert.equal(await composer.inputValue(), '停止时保留的草稿');
      // 模型响应仍被测试夹具阻塞，暂停队列本身无法让本轮结束。
      await waitFor(async (sessionId) => {
        const { queue } = await window.limea.sessionInput({ action: 'snapshot', sessionId });
        return queue.activeRunId === null && queue.paused && queue.pauseReason === 'stopped';
      }, sessionId);
      const database = new DatabaseSync(join(directory, 'profile/storage/limea.sqlite'), {
        readOnly: true,
      });
      try {
        assert.equal(
          database.prepare('SELECT status FROM runs WHERE run_id = ?').get(stoppedRunId)?.status,
          'cancelled',
        );
      } finally {
        database.close();
      }
      longTask.resolve();
      assert.ok(!received.some((body) => body.includes('之后再做')), '暂停期间不派发');
      await page.screenshot({ path: 'artifacts/message-queue-paused.png' });
      await queue.getByRole('button', { name: '继续发送' }).click();
      await page.locator('.chat-assistant-content', { hasText: '继续后的回复' }).first().waitFor();
      await waitFor(
        async (sessionId) =>
          (await window.limea.sessionInput({ action: 'snapshot', sessionId })).queue.items
            .length === 0,
        sessionId,
      );
      assert.equal(await composer.inputValue(), '停止时保留的草稿');
    } finally {
      for (const value of gates) value.resolve();
      await app?.close();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
