import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { writeCharacterArchive } from '../src/infrastructure/filesystem/character-card.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

test('桌面导入多文件角色卡，编辑固定提示词并按会话触发世界书', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-character-prompts-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(protocolStream('chat-completions', { chunks: ['完成'] }));
  });
  const cardPath = join(directory, 'multi.limea');
  const identityText =
    '# 固定身份\n\n**加粗标记**\n\n<script>window.__characterPreviewUnsafe = true</script>';
  const personalityDraft = '# 更新的固定性格\n\n**草稿标记**';
  const manifest = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.multi',
    version: '1.0.0',
    name: '多文件角色',
    files: [{ path: 'README.txt', role: 'readme' }],
    prompts: {
      fixed: ['prompts/identity.md', 'prompts/personality.md'],
      worldbooks: ['world/a.md', 'world/b.md', 'world/other/a.md'],
    },
  };
  await writeFile(
    cardPath,
    await writeCharacterArchive(
      new Map([
        ['character.json', Buffer.from(JSON.stringify(manifest))],
        ['prompts/identity.md', Buffer.from(identityText)],
        ['prompts/personality.md', Buffer.from('固定性格')],
        ['world/a.md', Buffer.from('## A\n- 触发词: 星穹\n- 内容: 世界 A')],
        ['world/b.md', Buffer.from('## B\n- id: b\n- 触发词: 记忆\n- 内容: 世界 B')],
        ['world/other/a.md', Buffer.from('## C\n- id: c\n- 触发词: 其他\n- 内容: 世界 C')],
        ['README.txt', Buffer.from('仅普通文本')],
      ]),
    ),
  );
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(() => Boolean(window.limea));
    await page.evaluate(async () => {
      const ready = Promise.withResolvers<void>();
      const accept = (state: { phase: string }) => {
        if (state.phase === 'shell-ready') ready.resolve();
        if (state.phase === 'failed') ready.reject(new Error('startup failed'));
      };
      const unsubscribe = window.limea.onStartupStateChanged(accept);
      try {
        accept(await window.limea.getStartupState());
        await ready.promise;
      } finally {
        unsubscribe();
      }
    });
    await page.evaluate(
      async (baseURL) => {
        const api = window.limea as unknown as DesktopApi;
        const channel = (await api.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((item) => item.providerId === 'deepseek')!;
        const model = channel.models[0]!;
        await api.saveModelSettings({
          providerId: channel.providerId,
          name: '多文件测试',
          protocol: 'chat-completions',
          baseURL,
          apiKey: 'test-only',
          makeActive: true,
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    );
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, cardPath);
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '角色管理', exact: true }).click();
    await page.getByRole('button', { name: '导入角色卡', exact: true }).click();
    await page.getByRole('heading', { name: '多文件角色', exact: true }).waitFor();
    await page.getByRole('tab', { name: '设定', exact: true }).click();
    const file = (path: string) => page.locator(`[data-character-file="${path}"]`);
    const editor = page.getByLabel('角色卡文件内容', { exact: true });
    const toggle = page.getByRole('radiogroup', { name: '角色管理 · Markdown 显示方式' });
    const code = toggle.getByRole('radio', { name: '代码' });
    const preview = toggle.getByRole('radio', { name: '预览' });
    assert.equal(await code.getAttribute('aria-checked'), 'true');
    await preview.focus();
    await preview.press('Space');
    const rendered = page.getByRole('region', { name: '预览', exact: true });
    await rendered.getByRole('heading', { name: '固定身份' }).waitFor();
    assert.equal(await rendered.locator('[data-streamdown="strong"]').innerText(), '加粗标记');
    assert.equal(await editor.isHidden(), true);
    assert.equal(await page.evaluate(() => '__characterPreviewUnsafe' in window), false);
    await preview.focus();
    await preview.press('ArrowRight');
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('role') === 'radio' &&
        document.activeElement?.textContent?.trim() === '代码',
    );
    await code.press('Space');
    await editor.evaluate((element) => (element as HTMLTextAreaElement).setSelectionRange(2, 5));
    await preview.click();
    await code.click();
    assert.deepEqual(
      await editor.evaluate((element) => [
        (element as HTMLTextAreaElement).selectionStart,
        (element as HTMLTextAreaElement).selectionEnd,
      ]),
      [2, 5],
    );
    assert.equal(await page.locator('.character-file-item').count(), 6);
    assert.equal(await file('world/a.md').innerText(), 'a.md (1)');
    assert.equal(await file('world/other/a.md').innerText(), 'a.md (2)');
    assert.equal(await page.locator('.character-current-file').innerText(), 'identity.md');
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/character-file-select.png') });
    await file('prompts/personality.md').click();
    await editor.fill(personalityDraft);
    await preview.click();
    await rendered.getByRole('heading', { name: '更新的固定性格' }).waitFor();
    assert.equal(await rendered.locator('[data-streamdown="strong"]').innerText(), '草稿标记');
    assert.equal(
      await page.getByRole('button', { name: '保存新修订', exact: true }).isEnabled(),
      true,
    );
    await page.locator('.character-file-select').scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve('artifacts/character-markdown-preview.png') });
    await file('prompts/identity.md').click();
    await rendered.getByRole('heading', { name: '固定身份' }).waitFor();
    await file('README.txt').click();
    assert.equal(await toggle.count(), 0);
    assert.equal(await editor.inputValue(), '仅普通文本');
    await file('prompts/personality.md').click();
    await rendered.getByRole('heading', { name: '更新的固定性格' }).waitFor();
    await code.click();
    assert.equal(await editor.inputValue(), personalityDraft);
    await page.screenshot({ path: resolve('artifacts/character-markdown-code.png') });
    await file('world/a.md').click();
    await page.getByRole('button', { name: '编辑条目：A' }).click();
    await page.getByLabel('条目名称', { exact: true }).fill('A 改名');
    await page.getByRole('button', { name: '完成条目', exact: true }).click();
    await page.locator('.character-entry-row').filter({ hasText: 'A 改名' }).waitFor();
    const worldbooks = page.getByRole('region', { name: '世界书', exact: true });
    await worldbooks.getByRole('button', { name: '新建文件' }).click();
    await page.getByLabel('世界书文件名').fill('地点');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.getByRole('button', { name: '新建条目', exact: true }).click();
    await page.getByLabel('条目名称', { exact: true }).fill('星穹列车');
    await page.getByRole('button', { name: '完成条目', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '请填写条目名称和内容' }).waitFor();
    await page.getByLabel('触发词', { exact: true }).fill('列车');
    await page.getByLabel('内容', { exact: true }).fill('列车是旅行的家。');
    assert.equal(
      await page.getByRole('button', { name: '保存新修订', exact: true }).isDisabled(),
      true,
    );
    await page.getByRole('button', { name: '完成条目', exact: true }).click();
    await page.locator('.character-entry-row').filter({ hasText: '星穹列车' }).waitFor();
    await page.getByRole('button', { name: '新建条目', exact: true }).click();
    await page.getByLabel('条目名称', { exact: true }).fill('常驻条目');
    const permanent = page.getByRole('switch', { name: '常驻' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await permanent.getAttribute('aria-checked'), 'false');
    await permanent.focus();
    await permanent.press('Space');
    assert.equal(await permanent.getAttribute('aria-checked'), 'true');
    await permanent.scrollIntoViewIfNeeded();
    await page.locator('.character-library-page:visible').evaluate((element) => {
      element.scrollTop += 300;
    });
    await page.screenshot({ path: resolve('artifacts/character-worldbook-switch.png') });
    await page.getByLabel('内容', { exact: true }).fill('一直生效的设定。');
    await page.getByRole('button', { name: '完成条目', exact: true }).click();
    await page.locator('.character-entry-row').filter({ hasText: '常驻条目' }).waitFor();
    await page.screenshot({ path: resolve('artifacts/character-worldbook-list.png') });
    const examples = page.getByRole('region', { name: '对话示例', exact: true });
    await examples.getByRole('button', { name: '新建文件' }).click();
    await page.getByLabel('对话示例文件名').fill('语录');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.getByRole('button', { name: '新建示例', exact: true }).click();
    await page.getByLabel('描述', { exact: true }).fill('审美 / 粉色的爱');
    await page.getByLabel('原话', { exact: true }).fill('「没有人能拒绝粉色！」');
    await page.getByRole('button', { name: '完成示例', exact: true }).click();
    await page.locator('.character-entry-row').filter({ hasText: '审美 / 粉色的爱' }).waitFor();
    await page.getByRole('button', { name: '新建示例', exact: true }).click();
    await page.getByLabel('描述', { exact: true }).fill('临时示例');
    await page.getByLabel('原话', { exact: true }).fill('稍后删除');
    await page.getByRole('button', { name: '完成示例', exact: true }).click();
    await page.getByRole('button', { name: '删除示例：临时示例' }).click();
    await page.getByRole('button', { name: '确认删除', exact: true }).click();
    assert.equal(
      await page.locator('.character-entry-row').filter({ hasText: '临时示例' }).count(),
      0,
    );
    await page.screenshot({ path: resolve('artifacts/character-dialogue-list.png') });
    await page.getByRole('button', { name: '保存新修订', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '已保存新修订' }).waitFor();
    const character = await page.evaluate(async () =>
      (await (window.limea as unknown as DesktopApi).characterLibrary({ type: 'list' })).find(
        (item) => item.name === '多文件角色',
      )!,
    );
    const savedDocument = await page.evaluate(
      async (characterId) =>
        (window.limea as unknown as DesktopApi).characterLibrary({ type: 'get', characterId }),
      character.characterId,
    );
    assert.deepEqual(savedDocument.manifest.extensions['limea.dialogueExamples'], [
      'prompts/语录.md',
    ]);
    assert.match(savedDocument.texts['worldbook/地点.md']!, /列车是旅行的家/);
    assert.match(savedDocument.texts['prompts/语录.md']!, /审美 \/ 粉色的爱/);
    await page.locator('.character-document-back').click();
    await page
      .locator('.character-library-grid .character-tile')
      .filter({ hasText: '多文件角色' })
      .click();
    await page.getByRole('tab', { name: '设定', exact: true }).click();
    await file('prompts/语录.md').click();
    await page.locator('.character-entry-row').filter({ hasText: '审美 / 粉色的爱' }).waitFor();
    await file('worldbook/地点.md').click();
    await page.locator('.character-entry-row').filter({ hasText: '星穹列车' }).waitFor();
    await page.getByRole('button', { name: '编辑条目：常驻条目' }).click();
    assert.equal(await permanent.getAttribute('aria-checked'), 'true');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    const send = async (sessionId: string | null, content: string) => {
      const result = await page.evaluate(
        async (input) =>
          (window.limea as unknown as DesktopApi).startRun({
            ...input,
            requestKey: crypto.randomUUID(),
          }),
        { sessionId, content, characterId: character.characterId },
      );
      const deadline = Date.now() + 15_000;
      let succeeded = false;
      while (Date.now() < deadline) {
        const attempts = await page.evaluate(
          async (input) => (window.limea as unknown as DesktopApi).listModelAttempts(input),
          { sessionId: result.session.sessionId, runId: result.run.runId },
        );
        if (attempts.some((attempt) => attempt.status === 'succeeded')) {
          succeeded = true;
          break;
        }
        await delay(30);
      }
      assert.equal(succeeded, true, '模型请求应成功完成');
      await page.waitForFunction(
        async ({ sessionId }) => {
          const api = window.limea as unknown as DesktopApi;
          const subscriptionId = crypto.randomUUID();
          const view = await api.openConversation({ sessionId, subscriptionId });
          await api.closeConversation(subscriptionId);
          return !view.activeRun;
        },
        { sessionId: result.session.sessionId },
      );
      return result.session.sessionId;
    };
    const sessionId = await send(null, '星穹和列车');
    const first = requests[0]!.messages
      .filter((item) => item.role === 'system')
      .map((item) => item.content)
      .join('\n');
    assert.ok(first.indexOf('固定身份') < first.indexOf('更新的固定性格'));
    assert.match(first, /固定身份[\s\S]*更新的固定性格/);
    assert.match(first, /世界 A/);
    assert.match(first, /列车是旅行的家/);
    assert.match(first, /一直生效的设定/);
    assert.match(first, /审美 \/ 粉色的爱[\s\S]*没有人能拒绝粉色/);
    assert.doesNotMatch(first, /世界 B/);
    assert.doesNotMatch(first, /仅普通文本/);
    await send(sessionId, '记忆');
    const second = requests[1]!.messages
      .filter((item) => item.role === 'system')
      .map((item) => item.content)
      .join('\n');
    assert.match(second, /固定身份[\s\S]*更新的固定性格/);
    assert.match(second, /世界 A/);
    assert.match(second, /世界 B/);
    const binding = await page.evaluate(
      async (sessionId) =>
        (window.limea as unknown as DesktopApi).characterLibrary({ type: 'binding', sessionId }),
      sessionId,
    );
    assert.equal(binding.activatedEntryIds.length, 4);
    const legacyId = createHash('sha256').update('world/a.md\0A').digest('hex').slice(0, 32);
    assert.deepEqual(binding.activatedEntryIds.slice(0, 2), [legacyId, 'b']);
  } finally {
    await app?.close().catch(() => {});
    await new Promise<void>((done) => server.close(() => done()));
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-character-prompts-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
