import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { seedProcessDensity } from './fixtures/process-density.ts';

const electronExecutable: string = electronPath as unknown as string;

// 场景：模型未声明授权就去读写工作区外的文件。Windows 上外部目录在系统临时目录（通常在 C 盘，
// 工作区在仓库所在盘）；Linux 上在家目录下，同时覆盖“家目录内容被临时目录覆盖、按授权逐项开放”。
// 命令先在真实沙箱里运行并被拦截，程序据命令文本推断目录出批准卡；批准后由模型重新执行。
const windows = process.platform === 'win32' && process.arch === 'x64';
const linux = process.platform === 'linux' && process.arch === 'x64';
test(
  '受限命令被真实沙箱拦截后出目录批准卡，批准后模型重跑成功，拒绝后不得绕开',
  { timeout: 90000, skip: !windows && !linux },
  async () => {
    const cache = resolve('node_modules/.cache');
    await mkdir(cache, { recursive: true });
    const area = await mkdtemp(join(cache, 'limea-blocked-ui-'));
    await seedProcessDensity(join(area, 'user-data'), 'compact');
    const root = join(area, 'workspace');
    await mkdir(root);
    const outside = await mkdtemp(join(linux ? homedir() : tmpdir(), '.limea-blocked-outside-'));
    const secret = join(outside, 'secret.txt');
    await writeFile(secret, 'OUTSIDE_SECRET');
    // Windows 受限档位按 PowerShell 7 → CMD → PowerShell 5.1 回退；`type` 与 `echo x > 路径` 两种方言都可用，
    // 未安装 PowerShell 7 时为 CMD，也覆盖 CMD 输出经控制台启动器转码后的拦截识别。Linux 为 bash。
    const readCommand = linux ? `cat "${secret}"` : `type "${secret}"`;
    const writeCommand = `echo x > "${join(outside, 'new.txt')}"`;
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
        const shell = (command: string, callId: string) =>
          response.end(
            readProtocolStream(
              'chat-completions',
              { command, foreground_wait_ms: 0 },
              { name: 'shell', callId },
            ),
          );
        if (requests === 1) shell(readCommand, 'blocked-read');
        else if (requests === 2) {
          // 首次被拦：结果保留原始报错，并说明用户已批准。模型据此重新执行。
          // 原始报错随方言不同：CMD 为“拒绝访问”，PowerShell 7 为 .NET 异常文本，
          // Linux 白名单挂载下外部路径在沙箱里不存在。
          assert.match(
            lastTool,
            /Access to the path .+ is denied|拒绝访问|Access is denied|No such file or directory/,
          );
          assert.match(lastTool, /用户已批准访问/);
          shell(readCommand, 'rerun-read');
        } else if (requests === 3) {
          assert.match(lastTool, /OUTSIDE_SECRET/);
          response.end(protocolStream('chat-completions', { chunks: ['拦截批准验证完成'] }));
        } else if (requests === 4) shell(writeCommand, 'blocked-write');
        else {
          assert.match(lastTool, /用户拒绝访问/);
          response.end(protocolStream('chat-completions', { chunks: ['拦截拒绝验证完成'] }));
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
            name: 'Blocked approval test',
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

      // 批准路径：被拦后出读目录卡，批准后模型重跑并读到内容。
      await page.locator('.cy-composer textarea').fill('读取工作区外的文件');
      await page.locator('.cy-composer textarea').press('Enter');
      const prompt = page.locator('.tool-approval-prompt');
      await prompt.filter({ hasText: outside }).waitFor();
      const waitingIcon = page
        .locator('.chat-activity')
        .filter({ hasText: '等待审批' })
        .locator('.chat-activity-icon[data-animation="grid"]');
      await waitingIcon.waitFor();
      assert.equal(
        await waitingIcon.getAttribute('data-animated'),
        null,
        '等待审批时保留图标并停止动画',
      );
      assert.equal(await prompt.getByRole('group', { name: '请求读取目录' }).count(), 1);
      assert.match(await prompt.locator('.tool-approval-origin').innerText(), /命令被沙箱拦截/);
      await prompt.locator('.tool-approval-details summary').click();
      assert.match(
        await prompt.getByLabel('被拦截的命令').innerText(),
        new RegExp(secret.replaceAll('\\', '\\\\')),
      );
      assert.equal(requests, 1, '批准前不能发起下个模型步骤');
      const sessionId = (await page.evaluate(() => window.limea.listSessions())).items[0].sessionId;
      const blocked = await page.evaluate((id) => window.limea.listCommands(id), sessionId);
      assert.equal(blocked.length, 1, '命令已先在沙箱中运行过一次');
      assert.equal(blocked[0].exitCode, 1);
      assert.match(blocked[0].policyVersion, linux ? /^bwrap:/ : /^mxc:/);
      await mkdir(resolve('artifacts'), { recursive: true });
      await prompt.screenshot({ path: resolve('artifacts/command-blocked-approval-read.png') });
      await prompt.getByRole('button', { name: '允许本次运行', exact: true }).click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.chat-assistant-content')].some((item) =>
          item.textContent?.includes('拦截批准验证完成'),
        ),
      );
      if (fixtureFailure) throw fixtureFailure;
      const afterRerun = await page.evaluate((id) => window.limea.listCommands(id), sessionId);
      assert.equal(afterRerun.length, 2, '批准后由模型重新发起一条命令');
      assert.ok(afterRerun.some((record) => record.exitCode === 0));

      // 拒绝路径：被拦后出写目录卡，拒绝后结果说明拒绝。
      await page.locator('.cy-composer textarea').fill('写入工作区外的文件');
      await page.locator('.cy-composer textarea').press('Enter');
      const writeCard = prompt.getByRole('group', { name: /请求.*目录/ });
      await writeCard.waitFor();
      await prompt.screenshot({ path: resolve('artifacts/command-blocked-approval-write.png') });
      await writeCard.getByRole('button', { name: '拒绝', exact: true }).click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.chat-assistant-content')].some((item) =>
          item.textContent?.includes('拦截拒绝验证完成'),
        ),
      );
      if (fixtureFailure) throw fixtureFailure;
      assert.equal(
        (await page.evaluate((id) => window.limea.listCommands(id), sessionId)).length,
        3,
        '拒绝后不再执行新命令',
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
      await rm(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
