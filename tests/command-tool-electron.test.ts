import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { useDetailedProcess } from './fixtures/process-density.ts';

// electron 默认导出在类型上是跨进程导出对象，运行时才是可执行文件路径。
const electronExecutable: string = electronPath as unknown as string;

test(
  '自动审批真实受限执行，目录与联网审批通过界面后才生效',
  { timeout: 60000, skip: process.platform !== 'win32' || process.arch !== 'x64' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-command-sandbox-ui-'));
    await useDetailedProcess(join(directory, 'user-data'));
    const root = join(directory, 'workspace'),
      outside = join(directory, 'outside');
    await mkdir(root);
    await mkdir(outside);
    await writeFile(join(outside, 'data.txt'), 'APPROVED_FILE');
    const q = (value) => "'" + value.replaceAll("'", "''") + "'";
    const requestedCommand = [
      'Start-Sleep -Milliseconds 1500;',
      "Write-Output 'APPROVAL_CARD_EXECUTED';",
      '# ' + '检查多行命令详情😀 '.repeat(80),
      'exit 0',
    ].join('\n');
    let application,
      requests = 0,
      fixtureFailure;
    // 标注 void 让 resolve() 可以无参调用。
    const inputGate = Promise.withResolvers<void>();
    const diagnostics = [];
    const target = createServer((_request, response) => response.end('APPROVED_NETWORK'));
    target.listen(0, '127.0.0.1');
    await once(target, 'listening');
    const host = '127.0.0.1:' + (target.address() as AddressInfo).port;
    const server = createServer(async (request, response) => {
      try {
        let text = '';
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        requests++;
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        if (requests === 1)
          response.end(
            readProtocolStream(
              'chat-completions',
              {
                command: `try{[IO.File]::ReadAllText(${q(join(outside, 'data.txt'))});'UNEXPECTED_ACCESS'}catch{'FENCE_OK'};exit 0`,
                foreground_wait_ms: 0,
              },
              { name: 'shell', callId: 'fence' },
            ),
          );
        else if (requests === 2) {
          assert.match(body.messages.findLast((item) => item.role === 'tool').content, /FENCE_OK/);
          response.end(
            readProtocolStream(
              'chat-completions',
              {
                command: `[IO.File]::ReadAllText(${q(join(outside, 'data.txt'))});& ${q(join(process.env.SystemRoot, 'System32/curl.exe'))} --silent --show-error --fail --max-time 3 ${q('http://' + host)};exit $LASTEXITCODE`,
                foreground_wait_ms: 0,
                access: { directories: [{ path: outside, mode: 'read' }], domains: [host] },
              },
              { name: 'shell', callId: 'granted' },
            ),
          );
        } else if (requests === 3) {
          const result = body.messages.findLast((item) => item.role === 'tool').content;
          assert.match(result, /APPROVED_FILE/);
          assert.match(result, /APPROVED_NETWORK/);
          response.end(protocolStream('chat-completions', { chunks: ['受限审批验证完成'] }));
        } else if (requests === 4 || requests === 6) {
          const stream = readProtocolStream(
            'chat-completions',
            { command: requestedCommand, foreground_wait_ms: 0 },
            { name: 'shell', callId: 'approval-card-' + requests },
          );
          if (requests === 4) {
            const frames = stream.split('\n\n');
            response.write(frames.slice(0, 2).join('\n\n') + '\n\n');
            await inputGate.promise;
            response.end(frames.slice(2).join('\n\n'));
          } else response.end(stream);
        } else if (requests === 5) {
          assert.match(
            body.messages.findLast((item) => item.role === 'tool').content,
            /APPROVAL_CARD_EXECUTED/,
          );
          response.end(protocolStream('chat-completions', { chunks: ['紧凑命令审批验证完成'] }));
        } else {
          assert.match(
            body.messages.findLast((item) => item.role === 'tool').content,
            /read-approval-denied/,
          );
          response.end(protocolStream('chat-completions', { chunks: ['命令拒绝验证完成'] }));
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
      LIMEA_USER_DATA_DIR: join(directory, 'user-data'),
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
      application.process().stderr.on('data', (chunk) => diagnostics.push(chunk.toString()));
      const page = await application.firstWindow();
      page.setDefaultTimeout(20000);
      await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
      await page.waitForSelector('.cy-composer textarea');
      let ready = false;
      for (let attempt = 0; attempt < 200; attempt++) {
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
            .find((item) => item.providerId === 'minimax-cn');
          const model = channel.models.find((item) => item.apiModelId === 'MiniMax-M3');
          await window.limea.saveModelSettings({
            name: 'Sandbox UI test',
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
      await page.locator('.cy-composer textarea').fill('验证受限命令');
      await page.locator('.cy-composer textarea').press('Enter');
      const prompt = page.locator('.tool-approval-prompt');
      await prompt.filter({ hasText: outside }).waitFor();
      assert.equal(await prompt.getByRole('group', { name: '请求读取目录' }).count(), 1);
      assert.match(await prompt.locator('.tool-approval-scope').innerText(), /只读.*仅本次运行/);
      assert.equal(requests, 2, '目录批准前不能发起下个模型步骤');
      await prompt.getByRole('button', { name: '允许本次运行', exact: true }).click();
      await prompt.filter({ hasText: host }).waitFor();
      assert.equal(await prompt.getByRole('group', { name: '请求访问网络' }).count(), 1);
      await prompt.getByRole('button', { name: '允许本次运行', exact: true }).click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.chat-assistant-content')].some((item) =>
          item.textContent.includes('受限审批验证完成'),
        ),
      );
      if (fixtureFailure) throw fixtureFailure;
      const records = await page.evaluate(async () =>
        window.limea.listCommands((await window.limea.listSessions()).items[0].sessionId),
      );
      assert.equal(records.length, 2);
      for (const record of records) {
        assert.equal(record.permissionMode, 'auto');
        assert.equal(record.cleanupState, 'verified');
        assert.match(record.policyVersion, /^mxc:/);
        assert.ok(record.environment.path);
      }
      await page.getByRole('combobox', { name: /^权限:/ }).click();
      await page.getByRole('option', { name: /^请求审批/ }).click();
      await page.locator('.cy-composer textarea').fill('验证紧凑命令审批');
      await page.locator('.cy-composer textarea').press('Enter');
      const liveTool = page.locator('.chat-tool[data-renderer="command"]').last();
      await page.locator('.chat-tool[data-status="input-streaming"]').waitFor();
      const animation = () =>
        liveTool.locator('.chat-tool-kind').evaluate((element) => {
          const highlight = element.querySelector('.text-shimmer-highlight');
          const style = highlight ? getComputedStyle(highlight, '::after') : null;
          const label = element.querySelector('.text-shimmer-label') ?? element;
          return {
            name: style?.animationName ?? 'none',
            duration: style?.animationDuration,
            color: getComputedStyle(label).color,
          };
        });
      assert.equal(await liveTool.getAttribute('data-active'), 'true');
      assert.equal((await animation()).name, 'text-shimmer-sweep');
      assert.equal((await animation()).duration, '2.5s');
      assert.equal(
        await liveTool
          .locator('.chat-tool-icon')
          .evaluate((element) => element.getAnimations({ subtree: true }).length),
        0,
        '工具图标保持静态',
      );
      const positions = await liveTool.locator('.chat-tool-kind').evaluate((element) => {
        const highlight = element.querySelector('.text-shimmer-highlight');
        const sweep = highlight?.getAnimations({ subtree: true })[0];
        if (!highlight || !sweep) throw new Error('没有找到文字扫光动画');
        sweep.pause();
        sweep.currentTime = 0;
        const start = getComputedStyle(highlight, '::after').transform;
        sweep.currentTime = 1250;
        const middle = getComputedStyle(highlight, '::after').transform;
        sweep.play();
        return { start, middle };
      });
      assert.notEqual(positions.start, positions.middle, '扫光实际移动');
      await mkdir(resolve('artifacts'), { recursive: true });
      await liveTool.screenshot({ path: resolve('artifacts/tool-label-streaming.png') });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal((await animation()).name, 'none');
      assert.notEqual((await animation()).color, 'rgba(0, 0, 0, 0)', '减少动画时保持文字可见');
      await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
      assert.equal((await animation()).name, 'none');
      assert.notEqual((await animation()).color, 'rgba(0, 0, 0, 0)', '高对比度时保持文字可见');
      await page.emulateMedia({ forcedColors: 'none' });
      inputGate.resolve();
      const card = prompt.getByRole('group', { name: '请求执行命令' });
      await card.waitFor();
      assert.equal(await liveTool.getAttribute('data-active'), 'false');
      assert.equal((await animation()).name, 'none', '等待审批时不显示执行动画');
      const target = card.locator('.tool-approval-target');
      const expand = card.getByRole('button', { name: '展开全部', exact: true });
      assert.equal(await card.locator('details').count(), 0, '命令卡不再有详情折叠');
      assert.equal(await target.innerText(), requestedCommand, '命令只显示一次且保留原文');
      assert.ok(
        await target.evaluate((element) => element.scrollHeight > element.clientHeight),
        '长命令默认折叠为三行',
      );
      assert.equal(await expand.getAttribute('aria-expanded'), 'false');
      assert.equal(requests, 4, '批准前不能继续模型步骤');
      const sessionId = records[0].sessionId;
      assert.equal(
        (await page.evaluate((id) => window.limea.listCommands(id), sessionId)).length,
        2,
        '批准前不能创建命令进程',
      );
      await mkdir(resolve('artifacts'), { recursive: true });
      await card.screenshot({ path: resolve('artifacts/command-approval-compact.png') });
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(850, 760),
      );
      await card.screenshot({ path: resolve('artifacts/command-approval-narrow.png') });
      assert.equal(
        await card.evaluate((element) => element.scrollWidth <= element.clientWidth),
        true,
        '窄窗口审批卡不横向溢出',
      );
      await expand.focus();
      await page.keyboard.press('Enter');
      const collapse = card.getByRole('button', { name: '收起', exact: true });
      assert.equal(await collapse.getAttribute('aria-expanded'), 'true');
      await page.waitForTimeout(600);
      assert.equal(
        await collapse.getAttribute('aria-expanded'),
        'true',
        '审批轮询不重置手工展开状态',
      );
      await card.screenshot({ path: resolve('artifacts/command-approval-details.png') });
      await card.getByRole('button', { name: '允许执行', exact: true }).click();
      await page.locator('.chat-tool[data-status="running"]').waitFor();
      assert.equal(await liveTool.getAttribute('data-active'), 'true');
      assert.equal((await animation()).name, 'text-shimmer-sweep');
      await liveTool.screenshot({ path: resolve('artifacts/tool-label-running.png') });
      // 正文可能先于整轮结束到达，等本条回复的操作栏挂载后再展开过程。
      await page
        .locator('.chat-message-row[data-role="assistant"]')
        .filter({
          has: page.locator('.chat-assistant-content', { hasText: '紧凑命令审批验证完成' }),
        })
        .locator('.chat-message-actions')
        .waitFor({ state: 'attached' });
      const approved = await page.evaluate((id) => window.limea.listCommands(id), sessionId);
      assert.equal(approved.length, 3);
      // Completion observations can add another process segment; expand the segment containing the tool too.
      for (const processToggle of await page.locator('.chat-process-trigger').all())
        if ((await processToggle.getAttribute('aria-expanded')) === 'false')
          await processToggle.click();
      assert.equal(await liveTool.getAttribute('data-status'), 'succeeded');
      assert.equal(await liveTool.getAttribute('data-active'), 'false');
      assert.equal((await animation()).name, 'none', '结束后停止扫光');
      assert.equal(
        approved.find((item) => item.permissionMode === 'request').command,
        requestedCommand,
      );
      await page.locator('.cy-composer textarea').fill('验证拒绝命令');
      await page.locator('.cy-composer textarea').press('Enter');
      await card.waitFor();
      await card.getByRole('button', { name: '拒绝', exact: true }).click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.chat-assistant-content')].some((item) =>
          item.textContent.includes('命令拒绝验证完成'),
        ),
      );
      if (fixtureFailure) throw fixtureFailure;
      assert.equal(
        (await page.evaluate((id) => window.limea.listCommands(id), sessionId)).length,
        3,
        '拒绝不会启动新命令',
      );
    } catch (error) {
      throw new Error(String(error) + '\n' + diagnostics.join(''), { cause: error });
    } finally {
      inputGate.resolve();
      await application?.close();
      for (const endpoint of [server, target]) {
        endpoint.closeAllConnections();
        endpoint.close();
      }
      assert.ok(directory.startsWith(join(tmpdir(), 'limea-command-sandbox-ui-')));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);

test(
  '命令行设置重启保留，真实命令结果与按需日志经受限桥接展示',
  { timeout: 45000, skip: process.platform !== 'win32' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-command-ui-'));
    await useDetailedProcess(directory);
    const command = [
      '[Console]::WriteLine("命令界面😀");',
      '# ' + '检查 Python 安装位置😀 '.repeat(40),
      '[Console]::Error.WriteLine("诊断输出");exit 7',
    ].join('\n');
    let application,
      requests = 0;
    const server = createServer(async (request, response) => {
      let text = '';
      for await (const value of request) text += value;
      const body = JSON.parse(text);
      requests++;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (body.messages.some((message) => message.role === 'tool')) {
        const result = body.messages.findLast((message) => message.role === 'tool');
        assert.match(result.content, /命令界面/);
        response.end(protocolStream('chat-completions', { chunks: ['命令验证完成'] }));
      } else {
        response.end(
          readProtocolStream(
            'chat-completions',
            { command, foreground_wait_ms: 0 },
            { name: 'shell', callId: 'shell-call' },
          ),
        );
      }
    });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const launch = async () => {
      application = await electron.launch({
        executablePath: electronExecutable,
        args: [resolve('.')],
        env,
      });
      const page = await application.firstWindow();
      page.setDefaultTimeout(10000);
      await page.waitForSelector('.cy-composer textarea');
      let ready = false;
      for (let attempt = 0; attempt < 200; attempt++) {
        const state = await page.evaluate(() => window.limea.getStartupState());
        if (state.phase === 'shell-ready') {
          ready = true;
          break;
        }
        await new Promise((accept) => setTimeout(accept, 50));
      }
      assert.ok(ready, '桌面后台未进入就绪状态');
      return page;
    };
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      let page = await launch();
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1440, 1000),
      );
      const settings = await page.evaluate(() => window.limea.getCommandSettings());
      const powerShellOption =
        settings.installations.find(
          (item) => item.dialect === 'pwsh' && Number.parseInt(item.version, 10) >= 7,
        ) ?? settings.installations.find((item) => item.dialect === 'pwsh');
      const selected =
        settings.installations.find((item) => /\\WindowsApps\\/i.test(item.file)) ??
        powerShellOption;
      assert.ok(selected, 'Windows 验证需要真实 PowerShell');
      await page.getByRole('combobox', { name: /^权限:/ }).click();
      await page.getByRole('option', { name: /^请求审批/ }).click();
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '常规', exact: true }).click();
      await page.getByRole('combobox', { name: '集成终端Shell' }).click();
      await page.getByRole('option', { name: 'PowerShell 7', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '已保存，后续命令生效' }).waitFor();
      assert.equal(
        (await page.evaluate(() => window.limea.getCommandSettings())).selected,
        powerShellOption.id,
      );
      await page.getByRole('combobox', { name: '默认权限档位', exact: true }).click();
      await page.getByRole('option', { name: /^完全访问/ }).click();
      await page.getByRole('status').filter({ hasText: '已保存，新窗口和新会话生效' }).waitFor();
      assert.equal(
        (await page.evaluate(() => window.limea.getCommandSettings())).defaultPermissionMode,
        'full',
      );
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/command-settings.png') });
      await page.getByRole('combobox', { name: '集成终端Shell' }).click();
      const labels = await page.getByRole('option').allTextContents();
      assert.equal(new Set(labels).size, labels.length, '同一类解释器只展示一个选项');
      assert.deepEqual(
        labels,
        ['自动选择', 'Bash', 'PowerShell 7', 'CMD', 'PowerShell 5.1', 'Zsh'].filter((label) =>
          labels.includes(label),
        ),
      );
      assert.ok(
        labels.every((label) =>
          ['自动选择', 'Bash', 'Zsh', 'PowerShell 7', 'CMD', 'PowerShell 5.1'].includes(label),
        ),
      );
      assert.equal(
        labels.includes('Bash'),
        settings.installations.some((item) => item.available && item.dialect === 'bash'),
      );
      await page.screenshot({ path: resolve('artifacts/command-settings-menu.png') });
      await page.keyboard.press('Escape');
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(850, 760),
      );
      await page.screenshot({ path: resolve('artifacts/command-settings-narrow.png') });
      assert.equal(
        await page
          .locator('.settings-page:visible')
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
        true,
      );
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1440, 1000),
      );
      await page.locator('.settings-back').click();
      await page.getByRole('combobox', { name: '权限: 完全访问', exact: true }).waitFor();
      const assertFullAccessColor = async () => {
        const colors = await page
          .getByRole('combobox', { name: '权限: 完全访问', exact: true })
          .evaluate((element) => {
            const label = [...element.querySelectorAll('span')].find(
              (span) => span.textContent === '完全访问',
            );
            return {
              label: getComputedStyle(label).color,
              icon: getComputedStyle(element.querySelector('.ui-select-leading-icon')).color,
            };
          });
        assert.deepEqual(colors, { label: 'rgb(206, 114, 68)', icon: 'rgb(206, 114, 68)' });
      };
      await assertFullAccessColor();
      assert.equal((await page.evaluate(() => window.limea.listSessions())).items.length, 0);
      await page.keyboard.press('Control+n');
      await page.getByRole('combobox', { name: '权限: 完全访问', exact: true }).waitFor();
      // 实际执行优先核实商店安装；这里设置的是本测试的独立数据目录。
      await page.evaluate((id) => window.limea.saveCommandSettings(id), selected.id);
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((item) => item.providerId === 'minimax-cn');
          const model = channel.models.find((item) => item.apiModelId === 'MiniMax-M3');
          await window.limea.saveModelSettings({
            providerId: channel.providerId,
            protocol: 'chat-completions',
            name: 'Command test',
            baseURL,
            apiKey: 'local-fixture-only',
            makeActive: true,
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      await page.getByRole('combobox', { name: /^权限:/ }).click();
      await page.getByRole('option', { name: /^请求审批/ }).click();
      const requestPermission = page.getByRole('combobox', { name: '权限: 请求审批', exact: true });
      assert.notEqual(
        await requestPermission.evaluate((element) => getComputedStyle(element).color),
        'rgb(206, 114, 68)',
      );
      await requestPermission.click();
      await page.getByRole('option', { name: /^完全访问/ }).click();
      await assertFullAccessColor();
      await page.locator('.cy-composer textarea').fill('验证命令工具');
      await page.locator('.cy-composer textarea').press('Enter');
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.chat-assistant-content')].some((element) =>
          element.textContent.includes('命令验证完成'),
        ),
      );
      await page.locator('.chat-process-trigger[aria-expanded="false"]').click();
      const card = page.locator('.chat-tool[data-renderer="command"]');
      const title = await card.locator('.chat-tool-name').innerText();
      assert.ok(Array.from(title).length <= 80, '摘要最多 80 个字符，不能直接堆叠完整脚本');
      assert.ok(title.endsWith('…'));
      assert.ok(!title.includes('\n'));
      const assertCompactTitle = async () => {
        await card.scrollIntoViewIfNeeded();
        const layout = await card.evaluate((element) => {
          const trigger = element.querySelector('.chat-tool-trigger');
          const style = getComputedStyle(trigger);
          const row = trigger.getBoundingClientRect();
          const children = [...trigger.children]
            .filter((child) => getComputedStyle(child).position !== 'absolute')
            .map((child) => child.getBoundingClientRect())
            .filter((rect) => rect.width > 0 && rect.height > 0);
          return {
            compact:
              row.height <=
              Math.max(
                parseFloat(style.minHeight),
                parseFloat(style.lineHeight) +
                  parseFloat(style.paddingTop) +
                  parseFloat(style.paddingBottom),
              ) +
                1,
            noOverlap: children.every(
              (rect, index) =>
                rect.left >= row.left &&
                rect.right <= row.right + 1 &&
                (!index || rect.left >= children[index - 1].right - 1),
            ),
          };
        });
        assert.deepEqual(layout, { compact: true, noOverlap: true });
      };
      await assertCompactTitle();
      await card.screenshot({ path: resolve('artifacts/command-title-wide.png') });
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(850, 760),
      );
      await assertCompactTitle();
      await card.screenshot({ path: resolve('artifacts/command-title-narrow.png') });
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1440, 1000),
      );
      await card.locator('.chat-tool-trigger').click();
      const inputSection = card.locator('.chat-tool-section').filter({
        has: page.getByRole('heading', { name: '参数', exact: true }),
      });
      const parameters = JSON.parse(await inputSection.locator('pre').textContent());
      assert.equal(parameters.command, command, '展开后保留完整多行命令');
      assert.deepEqual(await card.locator('.chat-tool-detail-label').allTextContents(), [
        '参数',
        '结果',
      ]);
      const output = card.locator('.command-output');
      await output.waitFor();
      assert.match(await output.textContent(), /命令界面😀\r?\n诊断输出/);
      assert.match(await card.innerText(), /退出码 7/);
      assert.equal(
        await card
          .getByRole('button', { name: /^(标准输出|错误输出|从头读取|查看最新输出)$/ })
          .count(),
        0,
      );
      await card.screenshot({ path: resolve('artifacts/command-result.png') });
      const sessionId = await page.evaluate(
        async () => (await window.limea.listSessions()).items[0].sessionId,
      );
      const before = await page.evaluate((id) => window.limea.listCommands(id), sessionId);
      assert.equal(before.length, 1);
      assert.equal(before[0].cleanupState, 'verified');
      assert.equal(before[0].command, command, '标题省略不改变实际执行和保存的命令');
      assert.equal(before[0].shell.file, selected.file, '执行必须使用本测试选择的真实安装');
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '常规', exact: true }).click();
      await page.getByRole('combobox', { name: '默认权限档位', exact: true }).click();
      await page.getByRole('option', { name: /^请求审批/ }).click();
      await page.getByRole('status').filter({ hasText: '已保存，新窗口和新会话生效' }).waitFor();
      await page.locator('.settings-back').click();
      await page.getByRole('combobox', { name: '权限: 完全访问', exact: true }).waitFor();
      assert.equal(
        (await page.evaluate(() => window.limea.listSessions())).items.find(
          (item) => item.sessionId === sessionId,
        ).permissionMode,
        'full',
        '修改全局默认档位不覆盖已经开始的会话',
      );
      await application.close();
      application = null;
      page = await launch();
      await page.getByRole('combobox', { name: '权限: 请求审批', exact: true }).waitFor();
      await page.locator('.sidebar-session-list .sidebar-session').first().click();
      await page.getByRole('combobox', { name: '权限: 完全访问', exact: true }).waitFor();
      await assertFullAccessColor();
      assert.equal(
        (await page.evaluate(() => window.limea.getCommandSettings())).selected,
        selected.id,
      );
      const after = await page.evaluate((id) => window.limea.listCommands(id), sessionId);
      assert.equal(after[0].executionId, before[0].executionId);
      assert.equal(after[0].exitCode, 7);
      assert.equal(requests, 2, '重启不重放模型或命令');
    } finally {
      await application?.close();
      server.closeAllConnections();
      server.close();
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-command-ui-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
