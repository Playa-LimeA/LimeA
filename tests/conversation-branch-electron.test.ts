import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

const electronPath: string = createRequire(import.meta.url)('electron');
declare const window: Window & { limea: DesktopApi };

/** 三轮已完成的历史；第二轮回答是分支点。 */
function seedConversation(directory: string): void {
  const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'));
  try {
    db.exec('BEGIN');
    const time = Date.now();
    db.prepare(
      'INSERT INTO sessions(session_id,title,created_at,updated_at,next_sequence) VALUES (?,?,?,?,?)',
    ).run('source', '方案讨论', time, time, 7);
    const insertRun = db.prepare(
      "INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at) VALUES (?,'source',?,?,?,'completed',?,?)",
    );
    const insertMessage = db.prepare(
      "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,revision,content,created_at,updated_at) VALUES (?,'source',?,?,?,'complete',1,?,?,?)",
    );
    const insertPart = db.prepare(
      "INSERT INTO message_parts(message_id,part_id,ordinal,kind,content,state,started_at,ended_at) VALUES (?,?,0,'text',?,'complete',?,?)",
    );
    const turns = [
      ['给我三个方案', '甲、乙、丙三个方案'],
      ['乙为什么更贵', '乙方案需要额外的服务器'],
      ['再补充一个', '丁方案最便宜'],
    ];
    turns.forEach(([question, answer], index) => {
      const runId = `run-${index + 1}`;
      insertRun.run(runId, runId, `user-${index + 1}`, `assistant-${index + 1}`, time, time);
      insertMessage.run(`user-${index + 1}`, runId, index * 2 + 1, 'user', question, time, time);
      insertMessage.run(
        `assistant-${index + 1}`,
        runId,
        index * 2 + 2,
        'assistant',
        answer,
        time,
        time,
      );
      insertPart.run(`assistant-${index + 1}`, 'text', answer, time, time);
    });
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
}

test(
  '从助手消息分支：新会话持有分叉前历史，可回到来源，重启后保留',
  { timeout: 90_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-branch-'));
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | null = null;
    const errors: string[] = [];
    const launch = async (): Promise<Page> => {
      app = await electron.launch({
        executablePath: electronPath,
        args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
        env: environment,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(15_000);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await page.waitForSelector('.cy-composer textarea');
      return page;
    };
    const rows = (page: Page) => page.locator('.chat-message-row[data-message-id]');
    try {
      await launch();
      await app!.close();
      app = null;
      seedConversation(directory);
      let page = await launch();
      await page.locator('.sidebar-session').filter({ hasText: '方案讨论' }).click();
      await page.locator('.chat-message-row[data-message-id="assistant-3"]').waitFor();
      assert.equal(await page.locator('.conversation-branch-notice').count(), 0);

      const anchor = page.locator('.chat-message-row[data-message-id="assistant-2"]');
      await anchor.hover();
      await anchor.getByRole('button', { name: '从这里分支', exact: true }).click();
      await page.locator('.conversation-branch-notice').filter({ hasText: '方案讨论' }).waitFor();
      await page.locator('.sidebar-session').filter({ hasText: '方案讨论（分支）' }).waitFor();
      assert.equal(await rows(page).count(), 4, '分支只持有分叉点及之前的消息');
      await page.getByText('乙方案需要额外的服务器', { exact: true }).waitFor();
      assert.equal(await page.getByText('丁方案最便宜', { exact: true }).count(), 0);
      // 用户消息与未完成消息不提供分支入口。
      assert.equal(
        await page
          .locator('.chat-message-row[data-role="user"]')
          .getByRole('button', { name: '从这里分支' })
          .count(),
        0,
      );

      // 来源提示可回到原会话，原会话历史不变。
      await page.locator('.conversation-branch-notice button').click();
      await page.locator('.chat-message-row[data-message-id="assistant-3"]').waitFor();
      assert.equal(await rows(page).count(), 6);
      assert.equal(await page.locator('.conversation-branch-notice').count(), 0);

      await app!.close();
      app = null;
      page = await launch();
      await page.locator('.sidebar-session').filter({ hasText: '方案讨论（分支）' }).click();
      await page.locator('.conversation-branch-notice').filter({ hasText: '方案讨论' }).waitFor();
      await page.getByText('乙方案需要额外的服务器', { exact: true }).waitFor();
      assert.equal(await rows(page).count(), 4, '重启后分支历史保留');
      assert.deepEqual(errors, []);
    } finally {
      await (app as ElectronApplication | null)?.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
