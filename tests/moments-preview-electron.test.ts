import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import electronPath from 'electron';
import { _electron as electron, type Locator } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

async function openMembers(settings: Locator) {
  await settings.getByRole('button', { name: '添加角色', exact: true }).click();
  await settings.getByRole('heading', { name: '管理入圈角色' }).waitFor();
}

async function backToOverview(settings: Locator) {
  await settings.getByRole('button', { name: '返回朋友圈设置' }).click();
  await settings.getByRole('button', { name: '添加角色', exact: true }).waitFor();
}

async function pasteText(editor: Locator, text: string) {
  await editor.evaluate((field, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', value);
    field.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  }, text);
}

test('朋友圈：后台设置、点名、点赞、回复、跨模式、持久化与分页', { timeout: 90_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-moments-test-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_RENDERER_URL'];
  const launch = () =>
    electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env: Object.fromEntries(
        Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
      ),
    });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.locator('.workspace-sidebar').first().waitFor();
    await page.evaluate(async () => {
      const api = (window as unknown as { limea: DesktopApi }).limea;
      await api.characterLibrary({ type: 'create', name: '春芽' });
      await api.characterLibrary({ type: 'create', name: '海盐' });
      localStorage.setItem('limea.language', 'zh-CN');
      localStorage.setItem(
        'limea:moments-preview:v1',
        JSON.stringify({ enabled: true, pace: 'lively', seeded: true, members: {}, posts: [] }),
      );
    });
    await page.reload();
    const root = page.locator('main.workspace-root:visible');
    const entry = () => root.getByRole('button', { name: '朋友圈', exact: true });
    const settings = page.locator('.moments-settings:visible');
    const feed = page.locator('.mom-feed:visible');
    const chatDraft = root.locator('.cy-composer textarea:visible');
    await chatDraft.fill('回来继续写');
    await entry().click();
    const enabled = settings.getByRole('switch', { name: '启用朋友圈' });
    await enabled.waitFor();
    assert.equal(await enabled.isChecked(), false);
    await settings.getByText('已入圈 0 位', { exact: true }).waitFor();
    assert.equal(await settings.getByText('春芽', { exact: true }).count(), 0);
    assert.equal(await settings.getByRole('combobox').count(), 0);
    await enabled.click();
    await settings.getByRole('switch', { name: '启用朋友圈', checked: true }).waitFor();
    await openMembers(settings);
    const springLikes = settings.getByRole('combobox', { name: '春芽的点赞活跃度' });
    assert.equal(await springLikes.count(), 0);
    await settings.getByRole('button', { name: '将春芽加入朋友圈' }).click();
    await settings.getByRole('button', { name: '将海盐加入朋友圈' }).click();
    const options = page.getByRole('listbox');
    await springLikes.click();
    await options.waitFor();
    assert.deepEqual(await options.getByRole('option').allTextContents(), ['关', '低', '中', '高']);
    await options.getByRole('option', { name: '关', exact: true }).click();
    await settings.getByRole('combobox', { name: '海盐的发圈活跃度' }).click();
    await options.getByRole('option', { name: '关', exact: true }).click();
    const springPosts = settings.getByRole('combobox', { name: '春芽的发圈活跃度' });
    await springPosts.click();
    await options.getByRole('option', { name: '高', exact: true }).click();
    await backToOverview(settings);
    await settings.getByText('已入圈 2 位', { exact: true }).waitFor();
    const roster = settings.getByRole('list', { name: '入圈角色' });
    await roster.getByText('春芽', { exact: true }).waitFor();
    await roster.getByText('海盐', { exact: true }).waitFor();
    assert.equal(await roster.getByRole('listitem').count(), 2);
    assert.equal(await settings.getByRole('combobox').count(), 0);
    const modes = settings.getByRole('group', { name: '互动方式' });
    assert.deepEqual(await modes.getByRole('button').allTextContents(), [
      '只回应我',
      '安静',
      '适中',
      '热闹',
    ]);
    // Automatic paces ask once before characters may react to each other.
    await settings.getByRole('button', { name: '查看朋友圈' }).click();
    const consent = page.getByRole('dialog', { name: '允许角色互相点赞与评论' });
    await consent.getByText(/每天最多调用模型 30 次/).waitFor();
    await consent.getByRole('button', { name: '暂不开启' }).click();
    await consent.waitFor({ state: 'hidden' });
    await feed.getByRole('button', { name: '管理成员' }).click();
    await backToOverview(settings);
    await modes.getByRole('button', { name: '只回应我' }).click();
    await modes.getByRole('button', { name: '只回应我', pressed: true }).waitFor();
    // Respond-only never produces character interaction, so the feed opens without asking.
    await settings.getByRole('button', { name: '查看朋友圈' }).click();
    await feed.getByRole('heading', { name: '这里还没有动态' }).waitFor();
    assert.equal(await consent.count(), 0);
    await feed.getByRole('button', { name: '管理成员' }).click();
    await settings.getByRole('heading', { name: '管理入圈角色' }).waitFor();
    assert.equal(await springPosts.isDisabled(), true);
    assert.equal(await springPosts.innerText(), '关');
    await settings.getByRole('combobox', { name: '春芽的点赞活跃度', disabled: false }).waitFor();
    await settings.getByRole('combobox', { name: '海盐的评论活跃度' }).click();
    await options.getByRole('option', { name: '高', exact: true }).click();
    await backToOverview(settings);
    await settings.getByRole('button', { name: '查看朋友圈' }).click();
    await feed.getByRole('heading', { name: '这里还没有动态' }).waitFor();
    assert.equal(await feed.locator('article').count(), 0);
    const editor = feed.locator('.mom-composer textarea');
    const publish = feed.getByRole('button', { name: '发布', exact: true });
    // Programmatic changes from the mention component also obey the length limit.
    const oversized = '长'.repeat(2001);
    await editor.evaluate((node: HTMLTextAreaElement) => {
      node.maxLength = 2001;
    });
    await editor.fill(oversized);
    assert.equal((await editor.inputValue()).length, 2000);
    assert.equal(await feed.locator('article').count(), 0);
    await editor.fill('');
    await editor.evaluate((node: HTMLTextAreaElement) => {
      node.maxLength = 2000;
    });
    await feed.getByRole('button', { name: '点名角色' }).click();
    await feed.locator('.mom-composer textarea').press('End');
    await page.keyboard.insertText('春');
    await page.getByRole('option', { name: '春芽' }).click();
    assert.match(await editor.inputValue(), /@春芽/);
    await editor.press('End');
    await editor.pressSequentially(' hello');
    await page.keyboard.insertText('长'.repeat(2000 - (await editor.inputValue()).length));
    const fullPost = await editor.inputValue();
    assert.equal(fullPost.length, 2000);
    await publish.click();
    const post = feed
      .locator('article')
      .filter({ has: page.locator('.mom-post-text').filter({ hasText: 'hello' }) });
    await post.waitFor();
    const submitted = await page.evaluate(async () => {
      const { posts } = await (window as unknown as { limea: DesktopApi }).limea.momentsRequest({
        op: 'read',
      });
      return posts[0]!;
    });
    assert.equal(submitted.mentions[0]?.name, '春芽');
    assert.equal(submitted.text, fullPost.trim());
    assert.equal(submitted.replies.length, 0);
    assert.equal(submitted.likes.length, 0);
    assert.equal(await editor.inputValue(), '');
    const like = post.getByRole('button', { name: '赞', exact: true });
    await like.click();
    await post.getByRole('button', { name: '取消赞' }).waitFor();
    await post.getByRole('button', { name: '写评论' }).click();
    const replyEditor = post.getByRole('combobox', { name: '写下你的评论…' });
    await pasteText(replyEditor, '保留末尾 @');
    assert.equal(await replyEditor.inputValue(), '保留末尾 @');
    await replyEditor.fill('');
    await pasteText(replyEditor, '@' + '长'.repeat(505));
    assert.equal(await replyEditor.inputValue(), '@' + '长'.repeat(499));
    // Replacing a selection uses the freed capacity and preserves the suffix.
    await replyEditor.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(1, 4));
    await pasteText(replyEditor, '替换末尾 @');
    assert.equal(await replyEditor.inputValue(), '@替换末' + '长'.repeat(496));
    await replyEditor.fill('长'.repeat(498) + ' @');
    await replyEditor.press('End');
    await page.getByRole('option', { name: '海盐' }).click();
    assert.equal((await replyEditor.inputValue()).length, 500);
    // A full input must stay bounded even when its controlled value does not change.
    await pasteText(replyEditor, '再加 @');
    assert.equal((await replyEditor.inputValue()).length, 500);
    await replyEditor.fill('先说一声');
    await post.getByRole('button', { name: '发送评论' }).click();
    await post.locator('.mom-comment button').first().press('Enter');
    assert.deepEqual(
      await replyEditor.evaluate((field) => ({
        focused: field.matches(':focus-visible'),
        outline: getComputedStyle(field).outlineStyle,
      })),
      { focused: true, outline: 'none' },
    );
    await page.keyboard.insertText('晚点再聊');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await post.getByText('晚点再聊', { exact: false }).waitFor();
    const persisted = await page.evaluate(
      async () =>
        (await (window as unknown as { limea: DesktopApi }).limea.momentsRequest({ op: 'read' }))
          .posts[0]!,
    );
    assert.equal(persisted.replies[1]?.replyTo, persisted.replies[0]?.id);
    assert.deepEqual(
      persisted.likes.map((like) => like.id),
      ['$user'],
    );
    await post.getByRole('button', { name: '写评论' }).click();
    await replyEditor.pressSequentially('@');
    await page.keyboard.insertText('海');
    await page.getByRole('option', { name: '海盐' }).click();
    await post.getByRole('button', { name: '发送评论' }).click();
    const failedReply = post.locator('.mom-reply-notice').filter({ hasText: '海盐' });
    await failedReply.getByText(/未配置可用模型，海盐/).waitFor();
    await failedReply.getByRole('button', { name: '重试', exact: true }).click();
    await failedReply.getByText(/未配置可用模型，海盐/).waitFor();
    await feed.getByRole('button', { name: '返回聊天' }).click();
    assert.equal(await chatDraft.inputValue(), '回来继续写');
    await entry().click();
    await root.locator('label[for="conversation-mode-work-chat"]').click();
    await entry().click();
    await post.waitFor();
    await page.reload();
    await entry().click();
    await post.waitFor();
    await page.evaluate(async () => {
      const api = (window as unknown as { limea: DesktopApi }).limea;
      for (let n = 0; n < 21; n++) {
        await api.momentsRequest({
          op: 'post',
          id: crypto.randomUUID(),
          text: '分页动态 ' + n,
          mentions: [],
        });
      }
    });
    await app.close();
    app = await launch();
    const restored = await app.firstWindow();
    restored.setDefaultTimeout(6000);
    restored.on('pageerror', (error) => errors.push(error.message));
    const restoredRoot = restored.locator('main.workspace-root:visible');
    const restoredEntry = restoredRoot.getByRole('button', { name: '朋友圈', exact: true });
    await restoredEntry.click();
    const restoredFeed = restoredRoot.locator('.mom-feed:visible');
    await restoredFeed.getByRole('button', { name: '查看更早的动态' }).click();
    const oldPost = restoredFeed.locator('article').filter({ hasText: 'hello' });
    await oldPost.getByText('晚点再聊', { exact: false }).waitFor();
    assert.equal(await restoredFeed.locator('article').count(), 22);
    await oldPost.getByRole('button', { name: '取消赞' }).click();
    await oldPost.getByRole('button', { name: '赞', exact: true }).waitFor();
    await restoredFeed.getByRole('button', { name: '朋友圈设置' }).click();
    const restoredSettings = restoredRoot.locator('.moments-settings:visible');
    await restoredSettings.getByRole('button', { name: '只回应我', pressed: true }).waitFor();
    const interaction = restoredSettings.getByRole('switch', { name: '允许角色互相点赞与评论' });
    assert.equal(await interaction.isChecked(), false);
    // Respond-only cannot turn on character interaction.
    assert.equal(await interaction.isDisabled(), true);
    await restoredSettings.getByText('已入圈 2 位', { exact: true }).waitFor();
    await restoredSettings.getByRole('button', { name: '查看朋友圈' }).click();
    await restoredFeed.getByRole('button', { name: '2 位圈内角色' }).click();
    await restoredSettings.getByRole('heading', { name: '管理入圈角色' }).waitFor();
    const restoredSpringPosts = restoredSettings.getByRole('combobox', {
      name: '春芽的发圈活跃度',
    });
    assert.equal(await restoredSpringPosts.isDisabled(), true);
    assert.equal(await restoredSpringPosts.innerText(), '关');
    await backToOverview(restoredSettings);
    await restoredSettings.getByRole('button', { name: '安静' }).click();
    await restoredSettings.getByRole('button', { name: '安静', pressed: true }).waitFor();
    await interaction.click();
    await restoredSettings
      .getByRole('switch', { name: '允许角色互相点赞与评论', checked: true })
      .waitFor();
    await openMembers(restoredSettings);
    await restoredSettings
      .getByRole('combobox', { name: '春芽的发圈活跃度', disabled: false })
      .waitFor();
    assert.equal(await restoredSpringPosts.innerText(), '高');
    const saltPosts = restoredSettings.getByRole('combobox', { name: '海盐的发圈活跃度' });
    assert.equal(await saltPosts.innerText(), '关');
    assert.equal(
      await restoredSettings.getByRole('combobox', { name: '海盐的评论活跃度' }).innerText(),
      '高',
    );
    assert.equal(
      await restoredSettings.getByRole('combobox', { name: '春芽的点赞活跃度' }).innerText(),
      '关',
    );
    await restoredSettings.getByRole('button', { name: '将海盐移出朋友圈' }).click();
    await restoredSettings
      .getByRole('button', { name: '将海盐加入朋友圈', pressed: false })
      .waitFor();
    assert.equal(await saltPosts.count(), 0);
    await backToOverview(restoredSettings);
    await restoredSettings.getByText('已入圈 1 位', { exact: true }).waitFor();
    const restoredRoster = restoredSettings.getByRole('list', { name: '入圈角色' });
    await restoredRoster.getByText('春芽', { exact: true }).waitFor();
    assert.equal(await restoredSettings.getByText('海盐', { exact: true }).count(), 0);
    await restoredSettings.getByRole('switch', { name: '启用朋友圈', checked: true }).click();
    await restoredSettings.getByRole('switch', { name: '启用朋友圈', checked: false }).waitFor();
    await restoredRoot.locator('.settings-sidebar button').first().click();
    await restoredEntry.click();
    const restoredEnabled = restoredSettings.getByRole('switch', { name: '启用朋友圈' });
    await restoredEnabled.waitFor();
    assert.equal(await restoredEnabled.isChecked(), false);
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
