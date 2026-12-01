import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { createRepositories } from '../src/infrastructure/database/repositories.ts';
import { pluginToolName } from '../src/plugins/backend/tool-registry.ts';

declare const window: Window & { limea: DesktopApi };

test('真实连接桥的未知写入必须通过原生用户确认后才能解除', { timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-review-electron-'));
  const plugin = join(root, 'plugin');
  const profile = join(root, 'profile');
  await mkdir(plugin);
  await writeFile(
    join(plugin, 'limea.plugin.json'),
    JSON.stringify({
      id: 'connectors.notion',
      name: 'Review fixture',
      version: '1.0.0',
      apiVersion: 10,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
      page: { entry: 'page.mjs', description: 'Review fixture' },
      connections: [{ provider: 'notion', permissionSet: 'notion-read' }],
    }),
  );
  await writeFile(join(plugin, 'backend.mjs'), 'export function apply() {}');
  await writeFile(
    join(plugin, 'page.mjs'),
    `export function mount(root, ctx) {
    root.textContent='Review fixture ready';
    ctx.connections.request({action:'resolve-unknown',executionId:'unknown-execution'})
      .then(()=>document.documentElement.dataset.fixtureBypass='accepted')
      .catch(()=>document.documentElement.dataset.fixtureBypass='denied');
  }`,
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
    env,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    await page.waitForFunction(async () => {
      try {
        await window.limea.getPluginSettings();
        return true;
      } catch {
        return false;
      }
    });
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, plugin);
    await page.evaluate(async () => {
      await window.limea.importPlugin();
      await window.limea.setPluginEnabled({ pluginId: 'connectors.notion', enabled: true });
    });

    const payload = JSON.stringify({
      method: 'POST',
      path: '/v1/pages',
      body: {
        parent: { page_id: 'fixture-page' },
        properties: {
          title:
            '需要核对的真实内容<script>window.fixtureUnsafe=true</script>' +
            'x'.repeat(23500) +
            '末尾确认',
        },
      },
    });
    const databasePath = join(profile, 'storage', 'limea.sqlite');
    const seed = new DatabaseSync(databasePath);
    try {
      seed.exec('PRAGMA foreign_keys=ON');
      const store = createRepositories(seed);
      store.createSession({ sessionId: 'review-session', title: 'Review fixture' });
      store.beginRun({
        sessionId: 'review-session',
        runId: 'review-run',
        requestKey: 'review-request',
        inputMessageId: 'review-input',
        outputMessageId: 'review-output',
        content: 'fixture',
      });
      seed
        .prepare(
          "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at) VALUES('review-step','review-run',0,'streaming',1)",
        )
        .run();
      seed
        .prepare(
          "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES('unknown-execution','review-run','review-step','review-call','review-output','review-part',0,?,'running',?,1,1)",
        )
        .run(pluginToolName('connectors.notion', 'request_write'), payload);
      seed
        .prepare(
          "INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at) VALUES('unknown-execution','review-run','fixture-connection',1,?,'unknown',1)",
        )
        .run('a'.repeat(64));
      seed
        .prepare("UPDATE runs SET status='interrupted',finished_at=2 WHERE run_id='review-run'")
        .run();
    } finally {
      seed.close();
    }

    await page.locator('.workspace-root:visible .sidebar-settings').click();
    await page
      .locator('.settings-navigation:visible')
      .getByRole('button', { name: '插件', exact: true })
      .click();
    await page
      .getByRole('article', { name: 'Review fixture', exact: true })
      .getByRole('button', { name: '打开插件', exact: true })
      .click();
    const panel = page.locator('.plugin-detail-page:visible');
    await panel.getByText('Review fixture ready').waitFor();
    await page.waitForFunction(() => document.documentElement.dataset.fixtureBypass === 'denied');
    const request = panel.getByLabel('需要核对的完整写入请求');
    await request.waitFor();
    assert.equal(await request.innerText(), payload);
    const resolveButton = panel.getByRole('button', { name: '已核对，允许重新审批' });
    let nextWindow = app.waitForEvent('window');
    await resolveButton.click();
    let review = await nextWindow;
    await review.locator('#request').waitFor();
    assert.ok((await review.locator('#request').innerText()).includes(payload));
    assert.equal(await review.locator('#request script').count(), 0);
    assert.equal(await review.locator('#acknowledge').isDisabled(), true);
    assert.equal(await review.locator('#confirm').isDisabled(), true);
    // Even a forged navigation cannot bypass the scroll and acknowledgement checks.
    let closed = review.waitForEvent('close');
    await review.evaluate(() => {
      location.href = 'https://review.limea.invalid/confirm';
    });
    await closed;
    await page.waitForFunction(() =>
      document.querySelector('.plugin-detail-review-entry button:not(:disabled)'),
    );
    const readStatus = () => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return db
          .prepare(
            "SELECT status,resolved_at FROM connection_writes WHERE execution_id='unknown-execution'",
          )
          .get();
      } finally {
        db.close();
      }
    };
    assert.equal(readStatus()?.['status'], 'unknown');
    nextWindow = app.waitForEvent('window');
    await resolveButton.click();
    review = await nextWindow;
    await review.locator('#request').waitFor();
    closed = review.waitForEvent('close');
    await review.locator('#cancel').click();
    await closed;
    assert.equal(readStatus()?.['status'], 'unknown');
    await page.waitForFunction(() =>
      document.querySelector('.plugin-detail-review-entry button:not(:disabled)'),
    );
    nextWindow = app.waitForEvent('window');
    await resolveButton.click();
    review = await nextWindow;
    const full = review.locator('#request');
    await full.waitFor();
    assert.ok((await full.innerText()).includes('末尾确认'));
    await full.hover();
    await review.mouse.wheel(0, 100000);
    await review.waitForFunction(
      () => !(document.querySelector('#acknowledge') as HTMLInputElement).disabled,
    );
    assert.equal(await review.locator('#confirm').isDisabled(), true);
    await review.locator('#acknowledge').check();
    await review.locator('#confirm').click();
    await panel.getByRole('heading', { name: '等待核对的写入' }).waitFor({ state: 'detached' });
    const resolved = readStatus();
    assert.equal(resolved?.['status'], 'resolved');
    assert.equal(typeof resolved?.['resolved_at'], 'number');
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
