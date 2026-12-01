import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';

const electronExecutable: string = electronPath as unknown as string;

// 场景：Linux 受限档位的命令声明需要访问的域名。界面出域名批准卡；批准后命令经本次执行的
// 代理访问该域名，未批准的域名仍不可达；拒绝后不执行命令。需要外网与系统 socat。
const linux = process.platform === 'linux' && process.arch === 'x64';
const ALLOWED = 'example.com';
const OTHER = 'example.org';
test(
  'Linux 受限命令声明域名：批准后经代理联网，未批准域名不可达，拒绝后不执行',
  { timeout: 120000, skip: !linux },
  async () => {
    const cache = resolve('node_modules/.cache');
    await mkdir(cache, { recursive: true });
    const area = await mkdtemp(join(cache, 'limea-domain-ui-'));
    const root = join(area, 'workspace');
    await mkdir(root);
    const curl = (host: string) =>
      `curl -s -o /dev/null -w '${host}=%{http_code}' --max-time 20 https://${host}/; echo " rc=$?"`;
    const toolResults: string[] = [];
    let requests = 0;
    let fixtureFailure: unknown;
    let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
    const diagnostics: string[] = [];
    const server = createServer(async (request, response) => {
      try {
        let text = '';
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        requests++;
        const lastTool = body.messages.findLast((item) => item.role === 'tool')?.content ?? '';
        if (requests > 1) toolResults.push(lastTool);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const shell = (command: string, domains: string[], callId: string) =>
          response.end(
            readProtocolStream(
              'chat-completions',
              { command, foreground_wait_ms: 0, access: { domains } },
              { name: 'shell', callId },
            ),
          );
        if (requests === 1) shell(`${curl(ALLOWED)}; ${curl(OTHER)}`, [ALLOWED], 'granted');
        else if (requests === 2) {
          assert.match(lastTool, new RegExp(`${ALLOWED}=200 rc=0`));
          assert.doesNotMatch(lastTool, new RegExp(`${OTHER}=200`));
          response.end(protocolStream('chat-completions', { chunks: ['域名批准验证完成'] }));
        } else if (requests === 3) shell(curl(OTHER), [OTHER], 'denied');
        else {
          assert.doesNotMatch(lastTool, new RegExp(`${OTHER}=200`));
          response.end(protocolStream('chat-completions', { chunks: ['域名拒绝验证完成'] }));
        }
      } catch (error) {
        fixtureFailure = error;
        response.end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(area, 'user-data'),
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    delete env.LIMEA_DISABLE_SANDBOX_SETUP;
    try {
      application = await electron.launch({
        executablePath: electronExecutable,
        args: [resolve('.')],
        env,
      });
      application.process().stderr?.on('data', (chunk) => diagnostics.push(chunk.toString()));
      const page = await application.firstWindow();
      page.setDefaultTimeout(30000);
      await page.waitForSelector('.cy-composer textarea');
      let ready = false;
      for (let attempt = 0; attempt < 300; attempt++) {
        const state = await page.evaluate(() => window.limea.getSandboxState()).catch(() => null);
        if (state?.status === 'ready') {
          ready = true;
          break;
        }
        if (state?.status === 'unavailable') throw new Error('沙箱未就绪: ' + state.errorCode);
        await new Promise((accept) => setTimeout(accept, 100));
      }
      assert.ok(ready, '真实沙箱准备未完成');
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((item) => item.providerId === 'minimax-cn')!;
          const model = channel.models.find((item) => item.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'Domain approval test',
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
      await page.locator('.cy-composer textarea').waitFor();
      await application.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, root);
      await page.getByRole('button', { name: /^选择目录:/ }).click();
      await createProjectFromOpenMenu(page);

      // 批准路径：出域名卡，批准前不执行命令；批准后已批准域名可达，同一命令里的其他域名不可达。
      await page.locator('.cy-composer textarea').fill('访问已批准的域名');
      await page.locator('.cy-composer textarea').press('Enter');
      const prompt = page.locator('.tool-approval-prompt');
      await prompt.filter({ hasText: ALLOWED }).waitFor();
      assert.equal(await prompt.getByRole('group', { name: '请求访问网络' }).count(), 1);
      const sessionId = (await page.evaluate(() => window.limea.listSessions())).items[0].sessionId;
      assert.equal(
        (await page.evaluate((id) => window.limea.listCommands(id), sessionId)).length,
        0,
        '批准前不执行命令',
      );
      await mkdir(resolve('artifacts'), { recursive: true });
      await prompt.screenshot({ path: resolve('artifacts/command-domain-approval.png') });
      await prompt.getByRole('button', { name: '允许本次运行', exact: true }).click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.chat-assistant-content')].some((item) =>
          item.textContent?.includes('域名批准验证完成'),
        ),
      );
      if (fixtureFailure) throw fixtureFailure;
      const records = await page.evaluate((id) => window.limea.listCommands(id), sessionId);
      assert.equal(records.length, 1);
      assert.equal(records[0].exitCode, 0);
      assert.equal(records[0].cleanupState, 'verified');
      assert.match(records[0].policyVersion, /^bwrap:/);

      // 拒绝路径：拒绝域名后不执行命令。
      await page.locator('.cy-composer textarea').fill('访问未批准的域名');
      await page.locator('.cy-composer textarea').press('Enter');
      const denyCard = prompt.getByRole('group', { name: '请求访问网络' });
      await prompt.filter({ hasText: OTHER }).waitFor();
      await denyCard.getByRole('button', { name: '拒绝', exact: true }).click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.chat-assistant-content')].some((item) =>
          item.textContent?.includes('域名拒绝验证完成'),
        ),
      );
      if (fixtureFailure) throw fixtureFailure;
      assert.equal(
        (await page.evaluate((id) => window.limea.listCommands(id), sessionId)).length,
        1,
        '拒绝后不执行命令',
      );
      console.log(
        JSON.stringify({ toolResults: toolResults.map((r) => r.slice(0, 600)) }, null, 2),
      );
    } catch (error) {
      throw new Error(
        [String(error), String(fixtureFailure ?? ''), ...toolResults, diagnostics.join('')].join(
          '\n',
        ),
        { cause: error },
      );
    } finally {
      await application?.close();
      server.closeAllConnections();
      server.close();
      await rm(area, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
