import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import { serializeComposerMention } from '../src/shared/composer-mention.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test('技能菜单保留目录、紧凑引用、撤销草稿、能力限制及真实发送', { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-skill-composer-'));
  for (const name of [
    'test-skill',
    'hidden-skill',
    ...Array.from({ length: 15 }, (_, i) => `extra-${i}`),
  ]) {
    const path = join(directory, 'storage/skills', name);
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, 'SKILL.md'),
      `---\nname: ${name}\ndescription: 技能候选说明 ${name}\n${name === 'test-skill' ? 'disable-model-invocation: true\n' : ''}${name === 'hidden-skill' ? 'user-invocable: false\n' : ''}---\n技能正文，不应插入草稿。`,
    );
  }
  const database = await openDatabase({
    databasePath: join(directory, 'storage/limea.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  for (const id of ['skill-source', 'skill-other']) {
    database.store.createSession({ sessionId: id, title: id, conversationMode: 'work' });
    database.store.beginRun({
      sessionId: id,
      runId: `${id}-run`,
      requestKey: id,
      inputMessageId: `${id}-input`,
      outputMessageId: `${id}-output`,
      content: '已有问题',
    });
    database.store.finishRun({
      runId: `${id}-run`,
      revision: 1,
      status: 'completed',
      content: '已有回复',
    });
  }
  database.close();
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push(body);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(protocolStream('chat-completions', { chunks: ['技能引用已收到'] }));
  });
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  let app;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
      env: environment,
    });
    const userData = await app.evaluate(({ app: desktopApp }) => desktopApp.getPath('userData'));
    assert.equal(await realpath(userData), await realpath(directory));
    const page = await app.firstWindow();
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    await page.evaluate(() => window.limea.getSkills());
    const modelProfiles = await page.evaluate(
      async (baseURL) => {
        const api = window.limea as DesktopApi;
        const channels = (await api.listModelServices()).flatMap((vendor) => vendor.channels);
        const channel = channels.find((value) => value.providerId === 'deepseek');
        if (!channel?.defaultOfferingId) throw new Error('技能测试缺少默认模型');
        const capable = await api.saveModelSettings({
          name: '技能测试',
          providerId: channel.providerId,
          protocol: 'chat-completions',
          defaultOfferingId: channel.defaultOfferingId,
          models: [{ offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } }],
          apiKey: 'local-only',
          baseURL,
          makeActive: true,
        });
        const plainChannel = channels.find(
          (candidate) =>
            candidate.runnable &&
            candidate.runnableProtocols.includes('chat-completions') &&
            candidate.models.some((model) => model.supportsToolCalling === false),
        );
        const plainModel = plainChannel?.models.find(
          (model) => model.supportsToolCalling === false,
        );
        if (!plainChannel || !plainModel) throw new Error('技能测试缺少不支持工具调用的模型');
        const plain = await api.saveModelSettings({
          name: '纯文本测试',
          providerId: plainChannel.providerId,
          protocol: 'chat-completions',
          defaultOfferingId: plainModel.offeringId,
          models: [{ offeringId: plainModel.offeringId, settings: { maxOutputTokens: 128 } }],
          apiKey: 'local-only',
          baseURL,
          makeActive: false,
        });
        await api.setSkillEnabled({ name: 'limea-guide', enabled: false });
        const capableId = capable.activeProfileId;
        const plainId = plain.profiles.find((profile) => profile.name === '纯文本测试')?.profileId;
        if (!capableId || !plainId) throw new Error('技能测试缺少模型档案');
        return {
          capable: { profileId: capableId, offeringId: channel.defaultOfferingId },
          plain: { profileId: plainId, offeringId: plainModel.offeringId },
        };
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
    await page.reload();
    const root = () => page.locator('.workspace-root:visible');
    const composer = () => root().locator('.cy-composer');
    const input = () => composer().locator('textarea, [contenteditable="true"]').first();
    const selectModel = async ({ profileId, offeringId }: typeof modelProfiles.capable) => {
      await composer().locator('.chat-composer-model-trigger').click();
      await page
        .locator(`.chat-model-menu-provider[data-profile-id="${profileId}"]:not([data-disabled])`)
        .hover();
      await page
        .locator(`.chat-model-menu-item[data-offering-id="${offeringId}"]:not([data-disabled])`)
        .click();
      await page.waitForFunction(
        async ({ profileId, offeringId }) => {
          const settings = await (window.limea as DesktopApi).getModelSettings();
          return settings.activeProfileId === profileId && settings.offeringId === offeringId;
        },
        { profileId, offeringId },
      );
      await composer().locator('.chat-composer-model-trigger:not([disabled])').waitFor();
    };
    const option = (name: string) =>
      page
        .locator('.conversation-command-option')
        .filter({ has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) });
    const open = async (query = '') => {
      await input().focus();
      await page.keyboard.press('End');
      await input().pressSequentially(`/${query}`);
      await page
        .locator('.conversation-command-menu')
        .waitFor()
        .catch(async (error) => {
          await page.screenshot({ path: resolve('artifacts/skill-composer/failure.png') });
          await writeFile(
            resolve('artifacts/skill-composer/failure.json'),
            JSON.stringify(
              {
                query,
                html: await input().evaluate((element) => element.outerHTML),
                text: await input().textContent(),
                selection: await page.evaluate(() => ({
                  anchor: window.getSelection()?.anchorOffset,
                  focus: window.getSelection()?.focusOffset,
                })),
              },
              null,
              2,
            ),
          );
          throw error;
        });
    };
    const choose = async (name: string) => {
      await open(name);
      await option(name).click();
    };
    await root().locator('[data-session-id="skill-source"]').click();
    await open();
    const catalog = await page.evaluate(() => window.limea.getSkills());
    await option('test-skill').waitFor();
    assert.equal(
      await page.locator('.conversation-command-option').count(),
      3 + catalog.skills.length,
    );
    assert.deepEqual(await page.locator('.conversation-command-menu-heading').allTextContents(), [
      '命令',
      '技能',
    ]);
    assert.equal(await option('limea-guide').getAttribute('aria-disabled'), 'true');
    assert.equal(await option('hidden-skill').getAttribute('aria-disabled'), 'true');
    assert.match(await option('test-skill').innerText(), /仅手动触发/);
    assert.ok(await option('test-skill').locator('svg.lucide-sparkle').count());
    // Arrow navigation must scroll to a selected row below the fold.
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown');
    const menu = page.locator('.conversation-command-menu');
    await mkdir(resolve('artifacts/skill-composer'), { recursive: true });
    await menu.screenshot({ path: resolve('artifacts/skill-composer/menu-preview.png') });
    assert.ok(await menu.evaluate((element) => element.scrollTop > 0));
    const bounds = await menu.boundingBox();
    const selected = await menu.locator('[aria-selected="true"]').boundingBox();
    assert.ok(
      bounds &&
        selected &&
        selected.y >= bounds.y &&
        selected.y + selected.height <= bounds.y + bounds.height,
    );
    await mkdir(resolve('artifacts/skill-composer'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/skill-composer/menu.png') });
    await page.keyboard.press('Escape');
    const original = '现有草稿\n```ts\nconst value = 1';
    await input().fill(original);
    const add = composer().getByRole('button', { name: '添加到输入框' });
    const addMenu = page.getByRole('menu', { name: '添加到输入框' });
    const skillGroup = addMenu.getByRole('menuitem', { name: '技能', exact: true });
    await add.press('ArrowDown');
    await skillGroup.press('ArrowRight');
    const skillMenu = page.getByRole('dialog', { name: '技能', exact: true });
    const search = skillMenu.getByRole('textbox', { name: '搜索技能…' });
    await page.waitForFunction(() =>
      document.activeElement?.matches('.composer-skill-search input'),
    );
    const list = skillMenu.getByRole('menu', { name: '技能', exact: true });
    const disabledSkill = skillMenu.getByRole('menuitem', { name: 'hidden-skill' });
    assert.equal(await disabledSkill.getAttribute('aria-disabled'), 'true');
    assert.ok(await list.evaluate((element) => element.scrollHeight > element.clientHeight));
    const searchBounds = await search.boundingBox();
    await list.evaluate((element) => {
      element.scrollTop = 100;
    });
    assert.ok(await list.evaluate((element) => element.scrollTop > 0));
    assert.deepEqual(await search.boundingBox(), searchBounds);
    await search.fill('技能候选说明 test-skill');
    const result = skillMenu.getByRole('menuitem', { name: 'test-skill', exact: true });
    await result.waitFor();
    assert.equal(await list.getByRole('menuitem').count(), 1);
    await search.fill('没有这个技能');
    await skillMenu.getByText('没有匹配项', { exact: true }).waitFor();
    await search.press('Enter');
    assert.ok(await skillMenu.isVisible());
    await search.fill('');
    await search.pressSequentially('TEST-SKILL');
    await result.waitFor();
    assert.equal(await list.getByRole('menuitem').count(), 1);
    await search.dispatchEvent('compositionstart');
    await search.press('Enter');
    assert.equal(await composer().locator('.skill-mention-chip').count(), 0);
    await search.dispatchEvent('compositionend');
    await search.press('ArrowDown');
    assert.ok(await result.evaluate((element) => element === document.activeElement));
    await page.keyboard.press('ArrowUp');
    assert.ok(await search.evaluate((element) => element === document.activeElement));
    await search.fill('');
    await list.getByRole('menuitem', { name: 'test-skill' }).waitFor();
    const rootBounds = await addMenu.boundingBox();
    const skillBounds = await skillMenu.boundingBox();
    assert.ok(rootBounds && skillBounds);
    const x = Math.floor(Math.min(rootBounds.x, skillBounds.x));
    const y = Math.floor(Math.min(rootBounds.y, skillBounds.y));
    await mkdir(resolve('artifacts/composer-add-menu'), { recursive: true });
    await page.screenshot({
      path: resolve('artifacts/composer-add-menu/skill-search.png'),
      clip: {
        x,
        y,
        width:
          Math.ceil(Math.max(rootBounds.x + rootBounds.width, skillBounds.x + skillBounds.width)) -
          x,
        height:
          Math.ceil(
            Math.max(rootBounds.y + rootBounds.height, skillBounds.y + skillBounds.height),
          ) - y,
      },
    });
    await search.fill('test-skill');
    await search.press('Enter');
    await composer().locator('.skill-mention-chip').waitFor();
    assert.equal(requests.length, 0);
    await page.waitForFunction(() =>
      document.activeElement?.matches('.workspace-root .cy-composer [contenteditable="true"]'),
    );
    await page.keyboard.press('Control+z');
    await composer().locator('textarea').waitFor();
    assert.equal(await input().inputValue(), original);
    await input().fill('');
    await choose('test-skill');
    const chip = () => composer().locator('.skill-mention-chip');
    await chip().waitFor();
    assert.equal(await chip().innerText(), 'test-skill');
    assert.equal(
      await composer()
        .innerText()
        .then((text) => text.includes('技能候选说明')),
      false,
    );
    assert.equal(requests.length, 0);
    await input().focus();
    await page.keyboard.press('Control+z');
    await chip().waitFor({ state: 'detached' });
    await page.keyboard.press('Control+y');
    await chip().waitFor();
    await root().locator('[data-session-id="skill-other"]').click();
    assert.equal(await chip().count(), 0);
    await root().locator('[data-session-id="skill-source"]').click();
    await chip().waitFor();
    await choose('test-skill');
    await chip().waitFor();
    assert.equal(await chip().count(), 1, '重复选择不叠加');
    await open('分支对话');
    await option('分支对话').click();
    assert.equal(
      await composer().locator('.conversation-command-chip:not(.skill-mention-chip)').innerText(),
      '分支对话',
    );
    assert.equal(await chip().count(), 1);
    await composer().getByRole('button', { name: '移除命令', exact: true }).click();
    await open('侧边对话');
    assert.equal(await option('侧边对话').getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Escape');
    await input().focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    // Whole-chip clipboard roundtrip and deleting the second of identical mentions.
    const raw = serializeComposerMention('skill', 'test-skill');
    await input().fill(`${raw} 第一段 ${raw} 第二段`);
    await page.waitForFunction(
      () => document.querySelectorAll('.cy-composer .skill-mention-chip').length === 2,
    );
    await input().focus();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('前缀 ');
    await chip().nth(1).getByRole('button').click();
    await page.waitForFunction(
      () => document.querySelectorAll('.cy-composer .skill-mention-chip').length === 1,
    );
    await input().focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+c');
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    assert.equal(copied, `前缀 ${raw} 第一段  第二段`);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(
      () => document.querySelectorAll('.cy-composer .skill-mention-chip').length === 2,
    );
    await input().fill('');
    await choose('test-skill');
    await choose('skill-creator');
    assert.equal(await chip().count(), 2);
    await input().focus();
    await page.keyboard.press('End');
    await page.keyboard.type('请按技能处理');
    const send = () => composer().getByRole('button', { name: '发送', exact: true });
    const unavailable = root().getByRole('status').filter({ hasText: '当前模型不支持技能调用' });
    await selectModel(modelProfiles.plain);
    await unavailable.waitFor();
    assert.equal(await send().isDisabled(), true);
    await input().press('Enter');
    assert.equal(requests.length, 0);
    assert.equal(await chip().count(), 2);
    assert.match((await input().textContent()) ?? '', /请按技能处理/);
    await selectModel(modelProfiles.capable);
    await unavailable.waitFor({ state: 'detached' });
    await page.screenshot({ path: resolve('artifacts/skill-composer/chips.png') });
    await composer().screenshot({ path: resolve('artifacts/skill-composer/chips-preview.png') });
    await send().click();
    await root().getByTestId('chat').getByText('技能引用已收到', { exact: true }).waitFor();
    assert.equal(requests.length, 1);
    assert.ok(requests[0]!.includes('skill://test-skill'));
    assert.ok(requests[0]!.includes('skill://skill-creator'));
    assert.ok(requests[0]!.includes('[LimeA runtime context: user-selected skill]'));
    assert.ok(requests[0]!.includes('技能正文，不应插入草稿。'));
    assert.equal(await chip().count(), 0);
    await selectModel(modelProfiles.plain);
    await input().fill(`${raw} 普通正文仍可发送`);
    await unavailable.waitFor();
    await chip().getByRole('button').click();
    await unavailable.waitFor({ state: 'detached' });
    assert.equal(await send().isEnabled(), true);
    await send().click();
    await root().getByTestId('chat').getByText('技能引用已收到', { exact: true }).nth(1).waitFor();
    assert.equal(requests.length, 2);
    const plainRequest = JSON.parse(requests[1]!) as {
      messages: { role: string; content: unknown }[];
      tools?: unknown[];
    };
    const submitted = plainRequest.messages.find(
      ({ role, content }) =>
        role === 'user' && JSON.stringify(content).includes('普通正文仍可发送'),
    );
    assert.ok(submitted);
    assert.doesNotMatch(JSON.stringify(submitted.content), /skill:\/\//);
    assert.doesNotMatch(requests[1]!, /\[LimeA runtime context: user-selected skill\]/);
    assert.equal(plainRequest.tools?.length ?? 0, 0);
    await selectModel(modelProfiles.capable);
    await open('侧边对话');
    await option('侧边对话').click();
    await composer().locator('[data-slot-key="conversation-command"]').waitFor();
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await open('test-skill');
    await option('test-skill').waitFor();
    assert.equal(await option('test-skill').getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Escape');
    await composer().getByRole('button', { name: '移除命令', exact: true }).click();
    await input().fill('');
    await page.locator('.cy-mode-switch:visible').getByText('Chat', { exact: true }).click();
    await open('test-skill');
    await option('test-skill').waitFor();
    assert.equal(await option('test-skill').getAttribute('aria-disabled'), 'true');
    assert.match(await option('test-skill').innerText(), /当前模式不支持技能调用/);
    await page.keyboard.press('Escape');
    await page.locator('.cy-mode-switch:visible').getByText('Work', { exact: true }).click();
    // A failed directory fetch offers an in-menu retry without sending or losing text.
    await app.evaluate(
      ({ ipcMain }, { channel, view }) => {
        ipcMain.removeHandler(channel);
        let attempt = 0;
        ipcMain.handle(channel, async () => {
          attempt++;
          if (attempt === 1) {
            throw new Error('skill list test failure');
          }
          return {
            ...view,
            warnings:
              attempt === 2 ? [{ code: 'skill-scan-incomplete', message: '目录扫描失败' }] : [],
          };
        });
      },
      { channel: DESKTOP_IPC.getSkills, view: catalog },
    );
    await open();
    await menu.getByRole('button', { name: '技能目录读取失败，点击重试' }).click();
    await option('test-skill').waitFor();
    assert.equal(await option('test-skill').getAttribute('aria-disabled'), 'true');
    await menu.getByRole('button', { name: '技能目录读取失败，点击重试' }).click();
    await menu
      .getByRole('button', { name: '技能目录读取失败，点击重试' })
      .waitFor({ state: 'detached' });
    assert.equal(requests.length, 2);
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((done) => server.close(() => done()));
    const child = relative(resolve(tmpdir()), resolve(directory));
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
