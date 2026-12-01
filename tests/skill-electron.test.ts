import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';

const electronExecutable: string = electronPath as unknown as string;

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
    application = await electron.launch({
      executablePath: electronExecutable,
      args: [resolve('.')],
      env: environment,
    });
    const page = await application.firstWindow();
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

test('桌面模型请求带技能目录并真实执行 Skill 工具', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-skill-model-'));
  let application;
  let server;
  try {
    server = createServer(async (request, response) => {
      let text = '';
      for await (const data of request) text += data;
      const body = JSON.parse(text);
      const hasToolResult = body.messages?.some(
        (item) =>
          item.role === 'tool' ||
          (Array.isArray(item.content) && item.content.some((part) => part.type === 'tool_result')),
      );
      if (!hasToolResult) {
        assert.ok(
          JSON.stringify(body).includes('skill-creator'),
          'the first model request should contain the skill catalog',
        );
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(
          readProtocolStream(
            'chat-completions',
            { name: 'skill-creator' },
            { name: 'Skill', callId: 'skill-call' },
          ),
        );
        return;
      }
      const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'), { readOnly: true });
      try {
        const execution = db
          .prepare(
            'SELECT name,status,result_json AS resultJson FROM tool_executions ORDER BY created_at DESC LIMIT 1',
          )
          .get();
        assert.equal(execution.name, 'Skill');
        assert.equal(execution.status, 'succeeded');
        assert.match(String(execution.resultJson), /skill-creator|Skill creator/);
      } finally {
        db.close();
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(protocolStream('chat-completions', { chunks: ['技能加载完成😀'] }));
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
      args: [resolve('.')],
      env: environment,
    });
    const page = await application.firstWindow();
    page.setDefaultTimeout(10_000);
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      undefined,
      { timeout: 20_000 },
    );
    // getSkills 等待后台 ready，同时验证桌面技能目录可用。
    await page.evaluate(() => (window.limea as unknown as DesktopApi).getSkills());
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

    const started = await page.evaluate(() =>
      (window.limea as unknown as DesktopApi).startRun({
        sessionId: null,
        requestKey: 'skill-model-run',
        content: '请加载 skill-creator 并告诉我结果',
      }),
    );
    const sessionId = started.session.sessionId;
    await page.waitForFunction(
      async (id) => {
        const page = await (window.limea as unknown as DesktopApi).listMessages({
          sessionId: id,
        });
        const assistant = page.items.filter((item) => item.role === 'assistant').at(-1);
        return assistant?.status === 'complete' && assistant.content.includes('技能加载完成😀');
      },
      sessionId,
      { timeout: 20_000 },
    );
  } finally {
    await application?.close();
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolveClose) => server.close(resolveClose));
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
