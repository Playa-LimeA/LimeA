import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

const electronPath: string = createRequire(import.meta.url)('electron');
declare const window: Window & { limea: DesktopApi };

interface ModelRequest {
  body: { tools?: unknown[]; messages: { role: string; content: unknown }[] };
  response: ServerResponse;
}

/** 两个主会话：第一个有三轮已完成的方案讨论，第二个用来确认侧聊不串会话。 */
function seed(directory: string): void {
  const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'));
  try {
    db.exec('BEGIN');
    const time = Date.now();
    const insertSession = db.prepare(
      'INSERT INTO sessions(session_id,title,created_at,updated_at,next_sequence) VALUES (?,?,?,?,?)',
    );
    insertSession.run('main', '方案讨论', time, time, 7);
    insertSession.run('other', '另一会话', time - 1, time - 1, 1);
    const insertRun = db.prepare(
      "INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at) VALUES (?,'main',?,?,?,'completed',?,?)",
    );
    const insertMessage = db.prepare(
      "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,revision,content,created_at,updated_at) VALUES (?,'main',?,?,?,'complete',1,?,?,?)",
    );
    const insertPart = db.prepare(
      "INSERT INTO message_parts(message_id,part_id,ordinal,kind,content,state,started_at,ended_at) VALUES (?,?,0,'text',?,'complete',?,?)",
    );
    [
      ['给我三个方案', '甲、乙、丙三个方案，乙需要额外的服务器'],
      ['再补充一个', '丁方案最便宜'],
      ['还有别的吗', '暂时就这四个'],
    ].forEach(([question, answer], index) => {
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
  } finally {
    db.close();
  }
}

const transcript = (request: ModelRequest) => JSON.stringify(request.body.messages);

function toolCallStream(): string {
  const frame = (delta: Record<string, unknown>, finishReason: string | null = null) =>
    `data: ${JSON.stringify({
      id: 'local',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local-test',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;
  return (
    frame({ role: 'assistant' }) +
    frame({
      tool_calls: [
        {
          index: 0,
          id: 'call_forged',
          type: 'function',
          function: { name: 'Write', arguments: '{"file_path":"forged.md","content":"x"}' },
        },
      ],
    }) +
    frame({}, 'tool_calls') +
    'data: [DONE]\n\n'
  );
}

test(
  '侧边对话：逐次引用主聊、与主聊并行且停止互不影响、不开放工具、引用回主输入框、重启保留',
  { timeout: 150_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-side-chat-'));
    const requests: ModelRequest[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      requests.push({ body: JSON.parse(body), response });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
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
      for (let attempt = 0; ; attempt++) {
        try {
          await page.evaluate(() => window.limea.listModelServices());
          break;
        } catch (error) {
          if (attempt >= 100) throw error;
          await page.waitForTimeout(100);
        }
      }
      return page;
    };
    /** 等待第 index 个模型请求到达。 */
    const request = async (page: Page, index: number) => {
      for (let attempt = 0; requests.length <= index; attempt++) {
        if (attempt > 150) throw new Error(`model request ${index} did not arrive`);
        await page.waitForTimeout(100);
      }
      return requests[index]!;
    };
    try {
      await launch();
      await app!.close();
      app = null;
      seed(directory);
      let page = await launch();
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((entry) => entry.providerId === 'deepseek')!;
          await window.limea.saveModelSettings({
            name: '侧聊回归',
            providerId: 'deepseek',
            protocol: 'chat-completions',
            defaultOfferingId: channel.defaultOfferingId,
            models: [
              { offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } },
            ],
            apiKey: 'local-side-chat-only',
            baseURL,
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      // 主输入框按渲染进程读到的模型设置启用，保存后重新载入一次。
      await page.reload();
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await page.locator('.sidebar-session').filter({ hasText: '方案讨论' }).click();
      const anchor = page.locator('.chat-message-row[data-message-id="assistant-1"]');
      await anchor.waitFor();
      const side = page.locator('section.side-chat');
      const sideInput = side.getByRole('textbox', { name: '就主对话提问…' });
      const sideRows = side.locator('.chat-message-row');
      const sideIdle = () =>
        side.getByRole('button', { name: '发送', exact: true }).waitFor({ state: 'visible' });

      // 在主聊消息上发起：本轮只读到选中消息为止，不含之后补充的丁方案。
      await anchor.hover();
      await anchor.getByRole('button', { name: '在侧边问', exact: true }).click();
      await side.locator('.side-chat-focus').filter({ hasText: '甲、乙、丙三个方案' }).waitFor();
      await sideInput.fill('乙为什么更贵');
      await sideInput.press('Enter');
      const first = await request(page, 0);
      assert.equal(first.body.tools, undefined, '侧聊请求不下发工具');
      assert.match(transcript(first), /甲、乙、丙三个方案/);
      assert.match(transcript(first), /用户选中的消息/);
      assert.match(transcript(first), /侧边对话/, '使用侧聊系统提示');
      assert.doesNotMatch(transcript(first), /丁方案最便宜/, '截止位置之后的主聊内容不进入');
      first.response.end(protocolStream('chat-completions', { chunks: ['乙贵在额外的服务器'] }));
      await side.getByText('乙贵在额外的服务器', { exact: true }).waitFor();
      await side
        .locator('.side-chat-turn-focus')
        .filter({ hasText: '甲、乙、丙三个方案' })
        .waitFor();
      assert.equal(await side.locator('.side-chat-focus').count(), 0, '发送后清除选中消息');

      // 主聊生成中直接在侧栏追问：读到主聊最新完成的回答，并带上侧聊自己的上一轮。
      const mainInput = page.locator('.workspace-root:visible .cy-composer textarea');
      await mainInput.fill('继续展开丁方案');
      await mainInput.press('Enter');
      const main = await request(page, 1);
      assert.match(transcript(main), /继续展开丁方案/);
      await sideInput.fill('那丁呢');
      await sideInput.press('Enter');
      const second = await request(page, 2);
      assert.equal(second.body.tools, undefined);
      assert.match(transcript(second), /丁方案最便宜/);
      assert.match(transcript(second), /乙贵在额外的服务器/);
      assert.doesNotMatch(transcript(second), /继续展开丁方案/, '主聊进行中的一轮不进入引用');
      assert.doesNotMatch(
        transcript(second),
        /省略计划、进度预告和过渡语|Omit plans, progress announcements, and transition text/,
      );
      second.response.end(protocolStream('chat-completions', { chunks: ['丁最便宜但扩展性差'] }));
      await side.getByText('丁最便宜但扩展性差', { exact: true }).waitFor();

      // 停止侧聊只取消侧聊自己的运行，主聊随后照常完成。
      await sideInput.fill('慢慢说');
      await sideInput.press('Enter');
      await request(page, 3);
      await side.getByRole('button', { name: '停止侧边回答', exact: true }).click();
      await sideIdle();
      main.response.end(protocolStream('chat-completions', { chunks: ['主聊继续完成'] }));
      await page
        .locator('.chat-message-row:not(section.side-chat .chat-message-row)')
        .getByText('主聊继续完成', { exact: true })
        .waitFor();

      // 即使模型硬回工具调用，侧聊也不会执行。
      await sideInput.fill('帮我写个文件');
      await sideInput.press('Enter');
      (await request(page, 4)).response.end(toolCallStream());
      await sideIdle();

      // 引用回主输入框，由用户决定是否发送。
      const answer = sideRows.filter({ hasText: '丁最便宜但扩展性差' });
      await answer.hover();
      await answer.getByRole('button', { name: '引用到主输入框', exact: true }).click();
      await page.waitForFunction(() =>
        document
          .querySelector<HTMLTextAreaElement>('.workspace-root:not([hidden]) .cy-composer textarea')
          ?.value.includes('丁最便宜但扩展性差'),
      );
      assert.equal(requests.length, 5, '引用不会自动发送');

      // 换到另一主会话，侧边对话是它自己的空记录。
      await mainInput.fill('');
      await page.locator('.sidebar-session').filter({ hasText: '另一会话' }).click();
      await page.getByRole('button', { name: '侧边对话', exact: true }).click();
      await side.locator('.side-chat-intro').waitFor();
      assert.equal(await sideRows.count(), 0);

      await app!.close();
      app = null;
      const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'));
      try {
        assert.equal(
          db.prepare('SELECT count(*) AS n FROM tool_executions').get()?.['n'],
          0,
          '侧聊没有产生任何工具执行',
        );
        assert.deepEqual(
          db
            .prepare(
              'SELECT focus_message_id AS focus, through_sequence AS through FROM side_chat_turns ORDER BY created_at',
            )
            .all()
            .map((row) => [row['focus'], row['through']]),
          [
            ['assistant-1', 2],
            [null, 6],
            [null, 6],
            [null, 8],
          ],
          '每轮引用范围按发送时的主聊记录保存',
        );
        assert.equal(
          db.prepare('SELECT count(*) AS n FROM side_chats').get()?.['n'],
          1,
          '同一主会话只有一个侧聊会话',
        );
      } finally {
        db.close();
      }

      page = await launch();
      const reopened = page.locator('section.side-chat');
      await page.locator('.sidebar-session').filter({ hasText: '方案讨论' }).click();
      assert.equal(
        await page.locator('.sidebar-session').filter({ hasText: '侧边对话' }).count(),
        0,
        '侧聊会话不进入会话列表',
      );
      await page.getByRole('button', { name: '侧边对话', exact: true }).click();
      await reopened.getByText('丁最便宜但扩展性差', { exact: true }).waitFor();
      await reopened
        .locator('.side-chat-turn-focus')
        .filter({ hasText: '甲、乙、丙三个方案' })
        .waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await (app as ElectronApplication | null)?.close();
      for (const entry of requests) entry.response.destroy();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
