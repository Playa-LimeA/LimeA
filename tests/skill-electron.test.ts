import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app';
import { skillResultSchema } from '../src/shared/contracts/tools/skill.ts';
import { openFirstLaunchState } from '../src/main/settings/first-launch-state.ts';
import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { outputFence, outputViews } from './fixtures/output-views.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';

const packageDirectory = process.env.LIMEA_TEST_PACKAGE_DIR;
const electronExecutable = packageDirectory
  ? resolve(packageDirectory, 'LimeA.exe')
  : (electronPath as unknown as string);
const launchArgs = (directory: string) =>
  packageDirectory ? [`--user-data-dir=${directory}`] : [resolve('.')];

test('桌面技能目录、启停、导入与删除走真实桥接和数据库', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-skill-ui-'));
  const source = join(directory, 'incoming', 'test-skill');
  await mkdir(source, { recursive: true });
  await writeFile(
    join(source, 'SKILL.md'),
    `---
name: test-skill
description: Desktop import test fixture.
---

# Test skill

This body is imported by the desktop test.
`,
  );
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  let application;
  try {
    if (packageDirectory) await openFirstLaunchState(directory, { skipForNewInstall: true });
    application = await electron.launch({
      executablePath: electronExecutable,
      args: launchArgs(directory),
      env: environment,
    });
    const userData = await application.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(await realpath(userData), await realpath(directory));
    const page = await application.firstWindow();
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setSize(1360, 900),
    );
    page.setDefaultTimeout(10_000);
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      undefined,
      { timeout: 20_000 },
    );

    const initial = await page.evaluate(() => (window.limea as unknown as DesktopApi).getSkills());
    assert.ok(
      initial.skills.some((skill) => skill.name === 'skill-creator' && skill.source === 'official'),
      'official skill-creator should be discovered',
    );
    assert.ok(
      initial.skills.some((skill) => skill.name === 'limea-guide' && skill.source === 'official'),
      'official limea-guide should be discovered',
    );

    await page.locator('.workspace-root:visible .sidebar-settings').click();
    await page
      .locator('.settings-navigation:visible')
      .getByRole('button', { name: '技能', exact: true })
      .click();
    const skillsPage = page.locator('.skills-settings-page:visible');
    const search = skillsPage.getByRole('searchbox');
    await search.fill('skill-creator');
    await skillsPage.locator('.skill-row-open').waitFor();
    assert.equal(await skillsPage.locator('.skill-row-open').count(), 1);
    await skillsPage
      .getByRole('button', { name: '查看技能「skill-creator」详情', exact: true })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('heading', { name: 'skill-creator', exact: true })
      .waitFor();
    await page.keyboard.press('Escape');
    await skillsPage.getByRole('button', { name: '清空搜索', exact: true }).click();
    assert.equal(await skillsPage.locator('.skill-row-open').count(), initial.skills.length);

    await search.fill('missing-ui-skill');
    await skillsPage.getByRole('heading', { name: '没有匹配的技能' }).waitFor();
    await skillsPage
      .locator('.skills-settings-empty')
      .getByRole('button', { name: '清空搜索', exact: true })
      .click();
    assert.equal(await search.inputValue(), '');

    await skillsPage.getByRole('button', { name: '重新扫描', exact: true }).click();
    const rescanned = await page.evaluate(() =>
      (window.limea as unknown as DesktopApi).rescanSkills(),
    );
    assert.ok(
      rescanned.skills.some(
        (skill) => skill.name === 'skill-creator' && skill.source === 'official',
      ),
      'rescan should keep the official skill discoverable',
    );

    await skillsPage.getByRole('switch', { name: '禁用技能 skill-creator', exact: true }).click();
    await skillsPage.getByRole('switch', { name: '启用技能 skill-creator', exact: true }).waitFor();
    const disabled = await page.evaluate(() => (window.limea as unknown as DesktopApi).getSkills());
    assert.equal(disabled.skills.find((skill) => skill.name === 'skill-creator')?.enabled, false);
    await skillsPage.getByRole('switch', { name: '启用技能 skill-creator', exact: true }).click();
    await skillsPage.getByRole('switch', { name: '禁用技能 skill-creator', exact: true }).waitFor();
    const enabled = await page.evaluate(() => (window.limea as unknown as DesktopApi).getSkills());
    assert.equal(enabled.skills.find((skill) => skill.name === 'skill-creator')?.enabled, true);

    await application.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, source);
    await skillsPage.getByRole('button', { name: '导入技能', exact: true }).click();
    await skillsPage.locator('.skill-row-name').getByText('test-skill', { exact: true }).waitFor();
    const imported = await page.evaluate(() => (window.limea as unknown as DesktopApi).getSkills());
    assert.ok(imported);
    assert.ok(
      imported.skills.some(
        (skill) => skill.name === 'test-skill' && skill.source === 'user' && skill.enabled,
      ),
    );

    await search.fill('test-skill');
    assert.equal(await skillsPage.getByRole('heading', { name: /官方技能/ }).count(), 0);
    await skillsPage.getByRole('button', { name: '删除技能 test-skill', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '删除技能 test-skill', exact: true })
      .click();
    await skillsPage.getByRole('heading', { name: '没有匹配的技能' }).waitFor();
    const removed = await page.evaluate(() => (window.limea as unknown as DesktopApi).getSkills());
    assert.equal(
      removed.skills.some((skill) => skill.name === 'test-skill'),
      false,
    );
  } finally {
    await application?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('桌面首个请求已收到点名技能正文，并可读取带前缀的参考资料', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-skill-model-'));
  const workspace = join(directory, 'workspace');
  await mkdir(workspace);
  const userPrompt = '请用时间线说明从基础到实践的学习过程';
  const skillMention = '[$limea-view](skill://limea-view)';
  const finalAnswer = `下面是学习路线。\n\n${outputFence(outputViews[1])}`;
  const referenceCall = 'skill-reference';
  const referenceStream = readProtocolStream(
    'chat-completions',
    { name: 'limea-view', reference: 'references/timeline.md' },
    { name: 'Skill', callId: referenceCall },
  );
  const finalStream = protocolStream('chat-completions', { chunks: [finalAnswer] });
  const requests: Array<Array<{ role: string; content: unknown; tool_call_id?: string }>> = [];
  let skillDefinition:
    | {
        name?: string;
        description?: string;
        parameters?: { properties?: Record<string, { description?: string }> };
      }
    | undefined;
  let serverError: unknown;
  let application;
  let server;
  try {
    if (packageDirectory) await openFirstLaunchState(directory, { skipForNewInstall: true });
    server = createServer(async (request, response) => {
      let stream = finalStream;
      try {
        let text = '';
        for await (const data of request) text += data;
        const { messages = [], tools = [] } = JSON.parse(text) as {
          messages?: (typeof requests)[number];
          tools?: Array<{ function?: NonNullable<typeof skillDefinition> }>;
        };
        const skill = tools.find((tool) => tool.function?.name === 'Skill')?.function;
        // 普通正文请求可以带文件上下文，自动标题等附属请求没有 Skill 工具。
        if (
          skill &&
          messages.some(
            (item) =>
              item.role === 'user' && JSON.stringify(item.content ?? '').includes(userPrompt),
          )
        ) {
          skillDefinition ??= skill;
          requests.push(messages);
          const callIds = messages
            .filter((item) => item.role === 'tool')
            .map((item) => item.tool_call_id);
          if (!callIds.includes(referenceCall)) stream = referenceStream;
        }
      } catch (error) {
        serverError = error;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(stream);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    application = await electron.launch({
      executablePath: electronExecutable,
      args: launchArgs(directory),
      env: environment,
    });
    const userData = await application.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(await realpath(userData), await realpath(directory));
    const page = await application.firstWindow();
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setSize(1360, 900),
    );
    page.setDefaultTimeout(10_000);
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      undefined,
      { timeout: 20_000 },
    );
    // getSkills 等待后台 ready，同时验证桌面技能目录可用。
    await page.evaluate(() => (window.limea as unknown as DesktopApi).getSkills());
    await page.evaluate(async () => {
      const api = window.limea as unknown as DesktopApi;
      await api.saveUserProfile({ ...(await api.getUserProfile()), replyLanguage: 'zh-CN' });
    });
    const profileId = await page.evaluate(async (url) => {
      const channel = (await window.limea.listModelServices())
        .flatMap((vendor) => vendor.channels)
        .find((item) => item.providerId === 'minimax-cn');
      if (!channel) throw new Error('minimax-cn channel is unavailable');
      const model = channel.models.find((item) => item.apiModelId === 'MiniMax-M3');
      if (!model) throw new Error('MiniMax-M3 is unavailable');
      const saved = await window.limea.saveModelSettings({
        name: 'Skill model',
        providerId: channel.providerId,
        protocol: 'chat-completions',
        baseURL: url,
        makeActive: true,
        apiKey: 'skill-model-test-only',
        defaultOfferingId: model.offeringId,
        models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
      });
      const profile = saved.profiles.find((item) => item.name === 'Skill model');
      if (!profile) throw new Error('saved profile is missing');
      return profile.profileId;
    }, baseURL);
    await page.evaluate((id) => window.limea.selectModelProfile(id), profileId);

    await page.reload();
    await application.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, workspace);
    await page.getByRole('button', { name: /^选择目录:/ }).click();
    await createProjectFromOpenMenu(page);
    const composer = page.locator('.cy-composer');
    await composer.locator('textarea').fill(`${userPrompt} ${skillMention}`);
    await composer.getByRole('button', { name: '发送', exact: true }).click();
    try {
      await page
        .getByRole('heading', { name: outputViews[1].title, exact: true })
        .waitFor({ timeout: 20_000 });
    } catch (error) {
      const notices = await page.locator('.chat-request-notice').allTextContents();
      const workspaceText = await page
        .locator('.workspace-main-panel')
        .last()
        .textContent({ timeout: 1000 })
        .catch(() => '');
      throw new Error(
        `未显示时间线，正文请求 ${requests.length} 次，${JSON.stringify(notices)}\n${workspaceText?.slice(-1200)}`,
        { cause: error },
      );
    }

    assert.equal(serverError, undefined);
    assert.equal(requests.length, 2, '首个请求可直接读取参考，随后生成回答');
    assert.ok(
      requests[0]!.some(
        (item) => item.role === 'user' && JSON.stringify(item.content).includes(skillMention),
      ),
    );
    assert.match(skillDefinition?.description ?? '', /skill:\/\//);
    assert.match(skillDefinition?.parameters?.properties?.['name']?.description ?? '', /完整标识/);
    assert.match(
      skillDefinition?.parameters?.properties?.['reference']?.description ?? '',
      /references\/文件名/,
    );
    const firstInstructions = requests[0]!
      .filter((item) => item.role === 'system')
      .map((item) => item.content)
      .join('\n');
    assert.match(firstInstructions, /^- `limea-view`:\s+\S/m);
    assert.doesNotMatch(
      firstInstructions,
      /(?:image-list|timeline|distribution)\.md\b|```limea-view|^## (?:image-list|timeline|distribution)\b/m,
    );
    const resultInRequest = (request: (typeof requests)[number], callId: string) => {
      const message = request.find((item) => item.role === 'tool' && item.tool_call_id === callId);
      assert.ok(typeof message?.content === 'string', `缺少 ${callId} 的工具结果`);
      return skillResultSchema.parse(JSON.parse(message.content));
    };
    const loadedBody = requests[0]!.find(
      (message) =>
        message.role === 'user' &&
        typeof message.content === 'string' &&
        message.content.startsWith('[LimeA runtime context: user-selected skill]'),
    )?.content;
    assert.ok(
      typeof loadedBody === 'string',
      JSON.stringify(
        requests[0]!.filter(
          ({ role, content }) =>
            role === 'user' && JSON.stringify(content).includes('skill selection status'),
        ),
      ),
    );
    const index = skillResultSchema
      .omit({ type: true })
      .parse(JSON.parse(loadedBody.split('\n').at(-1)!));
    assert.equal(index.name, 'limea-view');
    assert.deepEqual(index.references, ['distribution.md', 'image-list.md', 'timeline.md']);
    for (const filename of index.references) assert.ok(index.content.includes(filename));
    assert.doesNotMatch(index.content, /```limea-view/);
    assert.match(index.directory ?? '', /skill-runtime-resources/);
    const reference = resultInRequest(requests[1]!, referenceCall);
    assert.equal(reference.name, 'limea-view');
    assert.equal(reference.reference, 'timeline.md');
    assert.equal(reference.truncated, false);
    assert.match(reference.content, /```limea-view\s+\{/);
    assert.match(reference.content, /"type":\s*"timeline"/);

    const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'), { readOnly: true });
    try {
      const succeeded = db
        .prepare(
          "SELECT call_id AS callId, input_json AS inputJson FROM tool_executions WHERE name='Skill' AND status='succeeded' ORDER BY call_id",
        )
        .all();
      assert.deepEqual(
        succeeded.map((row) => row.callId),
        [referenceCall],
      );
      const savedReference = succeeded.find((row) => row.callId === referenceCall)?.inputJson;
      assert.ok(typeof savedReference === 'string');
      assert.deepEqual(JSON.parse(savedReference), {
        name: 'limea-view',
        reference: 'references/timeline.md',
      });
    } finally {
      db.close();
    }
  } finally {
    await application?.close();
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolveClose) => server.close(resolveClose));
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
