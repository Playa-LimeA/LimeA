import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import { selectCarouselCharacter } from './fixtures/select-carousel-character.ts';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import sharp from 'sharp';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import {
  writeCharacterArchive,
  readCharacterArchive,
} from '../src/infrastructure/filesystem/character-card.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

test(
  '角色卡：原生导入、首轮绑定、记住实际使用的角色、重启、手动升级与删除回退',
  { timeout: 120_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-character-ui-'));
    const env = {
      ...process.env,
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env['ELECTRON_RUN_AS_NODE'];
    delete env['ELECTRON_RENDERER_URL'];
    let app: ElectronApplication | undefined;
    const errors: string[] = [];
    const logs: string[] = [];
    const requests: { messages: { role: string; content: string }[] }[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(protocolStream('chat-completions'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const image = await sharp({
      create: { width: 300, height: 500, channels: 3, background: '#c4d7cc' },
    })
      .jpeg()
      .toBuffer();
    const manifest = {
      format: 'limea-character',
      formatVersion: 1,
      id: 'test.cyrene',
      version: '1.0.0',
      name: '昔涟',
      description: '世界书测试角色',
      files: [
        { path: 'system.md', role: 'system' },
        { path: 'soul.md', role: 'soul' },
        { path: 'world.md', role: 'worldbook' },
        { path: 'avatar.jpg', role: 'avatar' },
        { path: 'cover.jpg', role: 'cover' },
      ],
    };
    const cardPath = join(directory, 'cyrene.limea');
    await writeFile(
      cardPath,
      await writeCharacterArchive(
        new Map([
          ['character.json', Buffer.from(JSON.stringify(manifest))],
          ['system.md', Buffer.from('角色工作约定标记')],
          ['soul.md', Buffer.from('你是昔涟，人设标记 V1')],
          [
            'world.md',
            Buffer.from(
              '## A\n- id: a\n- 触发词: 星穹\n- 内容: 世界书唯一正文 A\n\n## B\n- id: b\n- 触发词: 记忆\n- 内容: 世界书唯一正文 B',
            ),
          ],
          ['avatar.jpg', image],
          ['cover.jpg', image],
        ]),
      ),
    );
    async function poll(predicate: () => Promise<boolean>) {
      const deadline = Date.now() + 30_000;
      while (!(await predicate())) {
        if (Date.now() > deadline) throw new Error('character-test-condition-timeout');
        await delay(30);
      }
    }
    async function launch() {
      app = await electron.launch({
        executablePath: electronPath as unknown as string,
        args: [resolve('.')],
        env: Object.fromEntries(
          Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
        ),
      });
      app.process().stderr?.on('data', (data) => logs.push(String(data)));
      app.process().stdout?.on('data', (data) => logs.push(String(data)));
      const page = await app.firstWindow();
      page.on('pageerror', (error) => errors.push(error.message));
      await poll(() =>
        page.evaluate(
          async () =>
            (await (window as unknown as { limea: DesktopApi }).limea?.getStartupState())?.phase ===
            'shell-ready',
        ),
      );
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 960 }),
      );
      await page.evaluate(async () => {
        await (window as unknown as { limea: DesktopApi }).limea.characterLibrary({ type: 'list' });
      });
      return page;
    }
    async function openLibrary(page: Page) {
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '角色管理', exact: true }).click();
      const back = page.locator('.character-library-page:visible .character-document-back');
      if (await back.isVisible()) await back.click();
      await page.getByRole('heading', { name: '角色卡', exact: true }).waitFor();
    }
    async function waitIdle(page: Page) {
      await poll(() =>
        page.evaluate(async () => {
          const api = (window as unknown as { limea: DesktopApi }).limea;
          const sessions = await api.listSessions({ limit: 100 });
          for (const s of sessions.items) {
            const subscriptionId = crypto.randomUUID();
            const view = await api.openConversation({ sessionId: s.sessionId, subscriptionId });
            await api.closeConversation(subscriptionId);
            if (view.activeRun) return false;
          }
          return true;
        }),
      );
    }
    async function send(
      page: Page,
      input: { sessionId: string | null; characterId?: string; content: string },
    ) {
      const count = requests.length;
      const result = await page.evaluate(
        async (input) =>
          (window as unknown as { limea: DesktopApi }).limea.startRun({
            ...input,
            requestKey: crypto.randomUUID(),
          }),
        input,
      );
      await poll(() =>
        page.evaluate(
          async (id) => {
            const api = (window as unknown as { limea: DesktopApi }).limea;
            return (await api.listModelAttempts(id)).some((a) => a.status === 'succeeded');
          },
          { sessionId: result.session.sessionId, runId: result.run.runId },
        ),
      );
      await waitIdle(page);
      assert.equal(requests.length, count + 1);
      return {
        result,
        system: requests
          .at(-1)!
          .messages.filter((m) => m.role === 'system')
          .map((m) => m.content)
          .join('\n'),
      };
    }
    async function expectAvatar(page: Page, id: string, src?: string, count = 1) {
      await page.waitForFunction(
        ({ id, src, count }) => {
          const rows = Array.from(
            document.querySelectorAll(`.sidebar-session[data-session-id="${id}"]`),
          );
          return (
            rows.length === count &&
            rows.every((row) => {
              const img = row.querySelector<HTMLImageElement>('.sidebar-session-avatar img');
              return !!img && img.complete && img.naturalWidth > 0 && (!src || img.src === src);
            })
          );
        },
        { id, src, count },
      );
    }
    async function expectSelectedCharacter(page: Page, name: string) {
      await page.waitForFunction((name) => {
        const selected = document.querySelector('.character-carousel [aria-pressed="true"]');
        const viewport = document.querySelector('.character-carousel-viewport');
        if (!selected || !viewport) return false;
        const card = selected.getBoundingClientRect();
        const frame = viewport.getBoundingClientRect();
        return (
          selected.querySelector('.character-tile-name')?.textContent === name &&
          document.querySelector('.character-carousel-name')?.textContent === name &&
          Math.abs(card.left + card.width / 2 - frame.left - frame.width / 2) < 1
        );
      }, name);
    }
    try {
      let page = await launch();
      const initialCharacters = await page.evaluate(() =>
        (window as unknown as { limea: DesktopApi }).limea.characterLibrary({ type: 'list' }),
      );
      assert.deepEqual(
        initialCharacters.map((character) => character.characterId),
        ['builtin:blank'],
      );
      assert.equal(initialCharacters[0]?.avatar, null);

      await page.evaluate(async (baseURL) => {
        const api = (window as unknown as { limea: DesktopApi }).limea;
        const channel = (await api.listModelServices())
          .flatMap((v) => v.channels)
          .find((c) => c.providerId === 'deepseek')!;
        const model = channel.models.find((m) => m.apiModelId === 'deepseek-v4-pro')!;
        await api.saveModelSettings({
          name: 'Character test',
          makeActive: true,
          providerId: channel.providerId,
          protocol: 'chat-completions',
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          apiKey: 'character-test-only',
          baseURL,
        });
      }, endpoint);
      await page.reload();
      await page.locator('.cy-composer textarea:not([disabled])').waitFor();
      await openLibrary(page);
      await app!.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, cardPath);
      await page.getByRole('button', { name: '导入角色卡', exact: true }).click();
      await page.getByRole('heading', { name: '昔涟', exact: true }).waitFor();
      await page.locator('.character-document-back').click();
      const role = await page.evaluate(async () =>
        (
          await (window as unknown as { limea: DesktopApi }).limea.characterLibrary({
            type: 'list',
          })
        ).find((c) => c.name === '昔涟')!,
      );
      assert.equal(role.avatar?.kind, 'image');
      const roleAvatar = role.avatar?.kind === 'image' ? role.avatar.dataUrl : '';
      const dimensions = await page
        .locator('.settings-page:visible .character-tile')
        .filter({ hasText: '昔涟' })
        .locator('.character-tile-art')
        .evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight }));
      assert.ok(Math.abs(dimensions.width / dimensions.height - 3 / 4) < 0.02);
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/character-library.png') });
      await page.locator('.settings-back').click();
      await page.locator('.conversation-character-picker').waitFor();
      const fits = await page.locator('.conversation-character-picker').evaluate((el) => {
        const box = el.getBoundingClientRect();
        const pane = el.closest('.workspace-chat')!.getBoundingClientRect();
        return (
          box.left >= pane.left && box.right <= pane.right + 1 && el.scrollWidth <= el.clientWidth
        );
      });
      assert.ok(fits, 'expanded role picker must remain inside the chat pane');
      await selectCarouselCharacter(page, '昔涟');
      await page.locator('.character-carousel-details').filter({ hasText: '昔涟' }).waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector('.character-carousel [aria-pressed="true"] .character-tile-name')
            ?.textContent === '昔涟',
      );
      // 只浏览角色卡不改变下一次新建的默认角色。
      await page.locator('.sidebar-action-primary').click();
      await expectSelectedCharacter(page, '空白助手');
      await page.getByRole('button', { name: '选择角色：昔涟', exact: true }).click();
      await expectSelectedCharacter(page, '昔涟');
      const projectRoot = join(directory, 'avatar-project');
      await mkdir(projectRoot);
      await app!.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, projectRoot);
      await page.locator('.chat-workspace-button').click();
      await createProjectFromOpenMenu(page);
      await page.waitForFunction(() =>
        document.querySelector('.chat-workspace-button')?.textContent?.includes('avatar-project'),
      );
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
      );
      const composer = page.locator('.cy-composer textarea');
      await composer.fill('星穹 星穹 星穹');
      await composer.press('Enter');
      await page.locator('.conversation-greeting').waitFor({ state: 'detached' });
      await waitIdle(page);
      assert.equal(await page.locator('.conversation-greeting').count(), 0);
      assert.equal(await page.getByText('此会话已绑定角色', { exact: true }).count(), 0);
      assert.equal(await page.getByText('昔涟 · 修订 1', { exact: true }).count(), 0);
      const sessions = await page.evaluate(async () =>
        (window as unknown as { limea: DesktopApi }).limea.listSessions({ limit: 100 }),
      );
      const sessionId = sessions.items[0]!.sessionId;
      assert.equal(sessions.items[0]?.characterId, role.characterId);
      assert.equal(sessions.items[0]?.characterRevision, 1);
      const favorites = await page.evaluate(async () => {
        const api = (window as unknown as { limea: DesktopApi }).limea;
        return (await api.getUsageStats({ range: 'all', includeFavoriteCharacters: true }))
          .favoriteCharacters;
      });
      assert.equal(favorites?.length, 1);
      assert.equal(favorites[0]?.characterId, role.characterId);
      assert.equal(favorites[0]?.name, '昔涟');
      assert.equal(favorites[0]?.totalTokens, 13);
      await expectAvatar(page, sessionId, roleAvatar, 2);
      await page.screenshot({ path: resolve('artifacts/session-role-avatars.png') });
      assert.equal(requests.length, 1);
      const firstSystem = requests[0]!.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n');
      assert.match(firstSystem, /角色工作约定标记/);
      assert.match(firstSystem, /人设标记 V1/);
      assert.equal(firstSystem.split('世界书唯一正文 A').length - 1, 1);
      // 实际发送后，新建恢复已使用的角色；临时浏览空白助手不会覆盖它。
      await page.locator('.sidebar-action-primary').click();
      await expectSelectedCharacter(page, '昔涟');
      await page.getByRole('button', { name: '选择角色：空白助手', exact: true }).click();
      await expectSelectedCharacter(page, '空白助手');
      await page.locator('.sidebar-action-primary').click();
      await expectSelectedCharacter(page, '昔涟');
      const follow = await send(page, { sessionId, content: '你好' });
      assert.equal(follow.system.split('世界书唯一正文 A').length - 1, 1);
      const independent = await send(page, {
        sessionId: null,
        characterId: role.characterId,
        content: '你好',
      });
      assert.doesNotMatch(independent.system, /世界书唯一正文 A/);
      const blank = await send(page, { sessionId: null, content: '星穹' });
      assert.doesNotMatch(blank.system, /人设标记|角色工作约定标记|世界书唯一正文/);
      const blankId = blank.result.session.sessionId;
      // 接口直接创建的后台会话没有本页面订阅；重新载入持久列表后检查其图标。
      await page.reload();
      await page.locator('.cy-composer textarea:not([disabled])').waitFor();
      await page.waitForFunction((id) => {
        const rows = Array.from(
          document.querySelectorAll(`.sidebar-session[data-session-id="${id}"]`),
        );
        return (
          rows.length > 0 &&
          rows.every(
            (row) => !row.querySelector('img') && row.querySelector('svg.lucide-message-circle'),
          )
        );
      }, blankId);
      await expectAvatar(page, sessionId, roleAvatar, 2);
      await expectAvatar(page, independent.result.session.sessionId, roleAvatar);
      // 查看另一个角色的历史会话本身不改变最近使用偏好。
      await page.locator(`.sidebar-session[data-session-id="${blankId}"]`).first().click();
      await page.locator('.conversation-greeting').waitFor({ state: 'detached' });
      await page.locator('.sidebar-action-primary').click();
      await expectSelectedCharacter(page, '昔涟');
      await page.screenshot({ path: resolve('artifacts/session-role-avatars.png') });
      // 图片解码失败时，同一行使用会话图标，不留下破图标记。
      const firstAvatar = page
        .locator(`.sidebar-session[data-session-id="${sessionId}"] .sidebar-session-avatar`)
        .first();
      await firstAvatar.locator('img').evaluate((img) => img.dispatchEvent(new Event('error')));
      await firstAvatar.locator('svg.lucide-message-circle').waitFor();
      await app!.close();
      app = undefined;
      page = await launch();
      await expectSelectedCharacter(page, '昔涟');
      await expectAvatar(page, sessionId, roleAvatar, 2);
      const binding = await page.evaluate(
        async (id) =>
          (window as unknown as { limea: DesktopApi }).limea.characterLibrary({
            type: 'binding',
            sessionId: id,
          }),
        sessionId,
      );
      assert.deepEqual(binding.activatedEntryIds, ['a']);
      const resumed = await send(page, { sessionId, content: '重启后你好' });
      assert.match(resumed.system, /世界书唯一正文 A/);
      await openLibrary(page);
      await page
        .locator('.character-library-grid .character-tile')
        .filter({ hasText: '昔涟' })
        .click();
      await page.getByRole('tab', { name: '设定', exact: true }).click();
      await page.locator('.character-file-item').filter({ hasText: 'soul.md' }).click();
      await page.getByLabel('角色卡文件内容', { exact: true }).fill('你是昔涟，人设标记 V2');
      await page.getByRole('button', { name: '保存新修订', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '已保存新修订' }).waitFor();
      const pinned = await send(page, { sessionId, content: '星穹' });
      assert.match(pinned.system, /人设标记 V1/);
      assert.doesNotMatch(pinned.system, /人设标记 V2/);
      await page.locator('.settings-back').click();
      // 清空渲染缓存后，仍须读取绑定的旧修订头像，不能依赖角色库的最新版。
      await page.reload();
      await page.locator('.cy-composer textarea:not([disabled])').waitFor();
      await expectAvatar(page, sessionId, roleAvatar, 2);
      await page.locator('.sidebar-session').filter({ hasText: '星穹 星穹 星穹' }).first().click();
      const upgrade = page.getByRole('button', { name: '升级至修订 2', exact: true });
      await upgrade.click();
      await upgrade.waitFor({ state: 'hidden' });
      const currentBinding = await page.evaluate(
        (id) =>
          (window as unknown as { limea: DesktopApi }).limea.characterLibrary({
            type: 'binding',
            sessionId: id,
          }),
        sessionId,
      );
      assert.equal(currentBinding.character.revision, 2);
      const upgraded = await send(page, { sessionId, content: '记忆' });
      assert.match(upgraded.system, /人设标记 V2/);
      assert.equal(upgraded.system.split('世界书唯一正文 A').length - 1, 1);
      assert.match(upgraded.system, /世界书唯一正文 B/);
      await assert.rejects(
        page.evaluate(
          async (sessionId) =>
            (window as unknown as { limea: DesktopApi }).limea.startRun({
              sessionId,
              characterId: 'builtin:blank',
              requestKey: crypto.randomUUID(),
              content: '换角色',
            }),
          sessionId,
        ),
        /character-bound|不能中途切换/,
      );
      await openLibrary(page);
      await page
        .locator('.character-library-grid .character-tile')
        .filter({ hasText: '昔涟' })
        .click();
      const exportPath = join(directory, 'exported.limea');
      await app!.evaluate(({ dialog }, path) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
      }, exportPath);
      assert.equal(
        await page.evaluate(
          async (id) => (window as unknown as { limea: DesktopApi }).limea.exportCharacterCard(id),
          role.characterId,
        ),
        true,
      );
      assert.deepEqual(
        (await readCharacterArchive(await readFile(exportPath))).get('cover.jpg'),
        image,
      );
      await page.getByRole('button', { name: '更多操作', exact: true }).click();
      await page.getByRole('menuitem', { name: '删除', exact: true }).click();
      await page.getByRole('button', { name: '确认删除', exact: true }).click();
      await page.getByRole('heading', { name: '昔涟', exact: true }).waitFor({ state: 'detached' });
      const afterDelete = await send(page, { sessionId, content: '星穹' });
      assert.doesNotMatch(afterDelete.system, /人设标记|角色工作约定标记|世界书唯一正文/);
      const fallback = await page.evaluate(
        async (id) =>
          (window as unknown as { limea: DesktopApi }).limea.characterLibrary({
            type: 'binding',
            sessionId: id,
          }),
        sessionId,
      );
      assert.equal(fallback.character.characterId, 'builtin:blank');
      const history = await page.evaluate(
        async (id) =>
          (window as unknown as { limea: DesktopApi }).limea.listMessages({
            sessionId: id,
            limit: 100,
          }),
        sessionId,
      );
      assert.ok(history.items.length >= 12);
      await page.locator('.settings-back').click();
      await page.waitForFunction((id) => {
        const rows = Array.from(
          document.querySelectorAll(`.sidebar-session[data-session-id="${id}"]`),
        );
        return (
          rows.length === 2 &&
          rows.every(
            (row) => !row.querySelector('img') && row.querySelector('svg.lucide-message-circle'),
          )
        );
      }, sessionId);
      await page.locator('.sidebar-action-primary').click();
      await expectSelectedCharacter(page, '空白助手');
      await page.reload();
      await expectSelectedCharacter(page, '空白助手');
      assert.deepEqual(errors, []);
    } catch (cause) {
      if (app) {
        const state = await app
          .firstWindow()
          .then((page) =>
            page.evaluate(async () => ({
              rows: Array.from(document.querySelectorAll('.sidebar-session')).map((row) => ({
                id: row.getAttribute('data-session-id'),
                icons: Array.from(row.querySelectorAll('svg'), (icon) =>
                  icon.getAttribute('class'),
                ),
                image: !!row.querySelector('img'),
              })),
              sessions: (
                await (window as unknown as { limea: DesktopApi }).limea.listSessions({
                  limit: 100,
                })
              ).items.map((session) => ({
                id: session.sessionId,
                characterId: session.characterId,
                revision: session.characterRevision,
              })),
            })),
          )
          .catch(() => null);
        console.error('sidebar avatar diagnostics', JSON.stringify(state));
      }
      console.error(logs.join('').slice(-8000));
      throw cause;
    } finally {
      await app?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
