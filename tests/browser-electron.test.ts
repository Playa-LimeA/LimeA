import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { ChatEvent } from '../src/shared/contracts/chat.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { openSessionBrowser, stubBrowserSearch } from './fixtures/open-session-browser.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { ConversationView } from '../src/ui/default/features/chat/message-events.ts';
declare const window: Window & { limea: DesktopApi; browserEvents: ChatEvent[] };

for (const permissionMode of ['full', 'request', 'auto'] as const)
  test(
    `${permissionMode}: two model runs use separate background browsers, signed-in approvals, settings and persisted history`,
    { timeout: 120000 },
    async () => {
      const profile = await mkdtemp(join(tmpdir(), 'limea-browser-ui-'));
      const counts = new Map<string, number>();
      const pageIds = new Map<string, string>();
      const oldRegions = new Map<
        string,
        { pageId: string | undefined; observationId: string | undefined; ref: string }
      >();
      const currentObservations = new Map<string, string>();
      const errors: string[] = [];
      const imageNotices: string[] = [];
      const timings: { name: string; ms: number }[] = [];
      const logs: string[] = [];
      const watcherReady = Promise.withResolvers<void>();
      const pageVisible = Promise.withResolvers<void>();
      const previewChecked = Promise.withResolvers<void>();
      let sparePageId: string | undefined;
      let origin = '';
      const server = createServer(async (req, res) => {
        if (req.method === 'GET') {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(
            `<html><title>${req.url}</title><body style="background:#f2f5ed"><main aria-label="Read fixture"><h1>Fixture title</h1><p>DETAIL-ONLY body ${req.url}</p><label>Search<input type="password"></label><button onclick="document.querySelector('output').textContent=document.querySelector('input').value">获取验证码</button><output>empty</output></main></body></html>`,
          );
          return;
        }
        try {
          let body = '';
          for await (const chunk of req) body += chunk;
          const input = JSON.parse(body) as {
            messages: { role: string; content: unknown }[];
            tools?: { function: { name: string } }[];
          };
          const tag = input.messages.some(
            (m) => m.role === 'user' && m.content === 'browser-assist',
          )
            ? 'Assist'
            : input.messages.some((m) => m.role === 'user' && m.content === 'browser-A')
              ? 'A'
              : 'B';
          const count = (counts.get(tag) ?? 0) + 1;
          counts.set(tag, count);
          const step = count - (permissionMode === 'full' ? 0 : 1);
          const browserNotices = input.messages.filter(
            (message) =>
              message.role === 'user' &&
              typeof message.content === 'string' &&
              message.content.startsWith('[LimeA runtime browser state;'),
          );
          assert.equal(browserNotices.length, 1);
          // Other independently owned runtime contexts may follow the browser state.
          const browserIndex = input.messages.indexOf(browserNotices[0]!);
          assert.ok(
            browserIndex > input.messages.findLastIndex((message) => message.role === 'tool'),
          );
          const browserNotice = browserNotices[0]!.content as string;
          if (tag === 'Assist' ? [1, 4, 7].includes(count) : step <= 1)
            assert.match(browserNotice, /This run has no browser control/);
          if (tag !== 'Assist' && step === 2) assert.match(browserNotice, /This run owns pageId=/);
          // 两个会话同时操作，切换预览放在点击完成、下一次读取之前。
          // 视口变化按设计会使旧元素引用失效，不能跨切换复用。
          if (permissionMode === 'full' && tag !== 'Assist') {
            if (step === 1) await watcherReady.promise;
            if (step === 3 && tag === 'A') await pageVisible.promise;
            if (step === 7) await previewChecked.promise;
          }
          assert.ok(input.tools?.some((t) => t.function.name === 'BrowserScreenshot'));
          const previous = input.messages.filter((m) => m.role === 'tool').at(-1)?.content;
          const value =
            typeof previous === 'string'
              ? (JSON.parse(previous) as {
                  pageId?: string;
                  observationId?: string;
                  content?: string;
                  outcome?: string;
                })
              : {};
          if (value.pageId) pageIds.set(tag, value.pageId);
          const pageId = pageIds.get(tag);
          const ref = (role: string, name: string) => {
            type Node = { ref: string; role: string; name: string; children?: Node[] };
            const flatten = (tree: Node[]): Node[] =>
              tree.flatMap((node) => [node, ...flatten(node.children ?? [])]);
            const nodes = flatten(JSON.parse(value.content!).tree);
            const target = nodes.find((n) => n.role === role && n.name === name);
            assert.ok(target);
            return { pageId, observationId: value.observationId, ref: target.ref };
          };
          const call = (name: string, args: object) =>
            readProtocolStream('chat-completions', args, { name, callId: `${tag}-${step}` });
          let response: string;
          if (tag === 'Assist') {
            if (count >= 5 && count <= 7) assert.equal(value.outcome, 'completed');
            if (count === 6) assert.match(value.content ?? '', /Fixture title/);
            if (count === 1) response = call('BrowserControl', { action: 'start' });
            else if (count === 2)
              response = call('BrowserNavigate', {
                action: 'goto',
                pageId,
                url: `${origin}/Assist`,
              });
            else if (count === 3)
              response = call('BrowserControl', {
                action: 'assist',
                pageId,
                reason: '请在侧边浏览器完成测试操作，然后继续原任务。',
              });
            else if (count === 4) response = call('BrowserControl', { action: 'select', pageId });
            else if (count === 5) response = call('BrowserRead', { pageId });
            else if (count === 6) response = call('BrowserControl', { action: 'release' });
            else response = protocolStream('chat-completions', { chunks: ['browser-assist-done'] });
          } else if (step === 0) response = call('WebFetch', { url: `${origin}/${tag}` });
          else if (step === 1) response = call('BrowserControl', { action: 'start' });
          else if (step === 2)
            response = call('BrowserNavigate', { pageId, action: 'goto', url: `${origin}/${tag}` });
          else if (step === 3 || step === 5) response = call('BrowserRead', { pageId });
          else if (step === 4)
            response = call('BrowserAct', {
              ...ref('textbox', 'Search'),
              action: 'fill',
              text: `value-${tag}`,
            });
          else if (step === 6)
            response = call('BrowserAct', { ...ref('button', '获取验证码'), action: 'click' });
          else if (step === 7) response = call('BrowserScreenshot', { pageId });
          else if (step === 8) {
            if (body.includes('pixels are NOT present')) imageNotices.push(tag);
            response = call('BrowserRead', { pageId });
          } else if (step === 9) {
            response = call('BrowserInspect', ref('button', '获取验证码'));
          } else if (step === 10) {
            const summary = JSON.parse(value.content!);
            assert.equal(summary.section, 'summary');
            assert.ok(summary.box.width > 0);
            assert.ok(summary.omittedComputedProperties > 0);
            assert.equal(summary.rules, undefined);
            response = call('BrowserRead', { pageId });
          } else if (step === 11) {
            response = call('BrowserInspect', {
              ...ref('button', '获取验证码'),
              section: 'computed',
              properties: ['display', '--missing'],
            });
          } else if (step === 12) {
            const computed = JSON.parse(value.content!);
            assert.equal(computed.section, 'computed');
            assert.deepEqual(
              computed.computedStyle.map((p: { name: string }) => p.name),
              ['display'],
            );
            assert.deepEqual(computed.missingProperties, ['--missing']);
            response = call('BrowserRead', { pageId });
          } else if (step === 13) {
            assert.equal(JSON.parse(value.content!).mode, 'overview');
            assert.ok(!value.content!.includes('DETAIL-ONLY'));
            oldRegions.set(tag, ref('main', 'Read fixture'));
            response = call('BrowserRead', { pageId, mode: 'text' });
          } else if (step === 14) {
            assert.equal(JSON.parse(value.content!).mode, 'text');
            assert.ok(value.content!.includes('DETAIL-ONLY'));
            currentObservations.set(tag, value.observationId!);
            response = call('BrowserRead', { ...oldRegions.get(tag)!, mode: 'region' });
          } else if (step === 15) {
            const region = JSON.parse(value.content!);
            assert.equal(region.mode, 'region');
            assert.equal(region.tree[0].role, 'main');
            assert.ok(value.content!.includes('DETAIL-ONLY'));
            assert.equal(region.observation.canAct, false);
            response = call('BrowserRead', {
              pageId,
              observationId: currentObservations.get(tag),
              roles: ['button'],
              nameContains: '验证码',
            });
          } else if (step === 16) {
            const filtered = JSON.parse(value.content!);
            assert.equal(filtered.matchedNodes, 1);
            assert.equal(filtered.observation.canAct, true);
            response = call('BrowserControl', { action: 'release' });
          } else response = protocolStream('chat-completions', { chunks: [`browser-${tag}-done`] });
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(response);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
          res.writeHead(500);
          res.end('fixture failed');
        }
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        LIMEA_USER_DATA_DIR: profile,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
        LIMEA_MODEL_HTTP_DEBUG: '0',
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      let app: ElectronApplication | undefined;
      const launch = async () => {
        app = await electron.launch({
          executablePath: createRequire(import.meta.url)('electron') as string,
          args: [resolve('.')],
          env,
        });
        app.process().stdout?.on('data', (chunk) => logs.push(String(chunk)));
        app.process().stderr?.on('data', (chunk) => logs.push(String(chunk)));
        const page = await app.firstWindow();
        page.setDefaultTimeout(15000);
        page.on('pageerror', (e) => errors.push(e.message));
        for (let attempt = 0; attempt < 150; attempt++) {
          const ready = await page.evaluate(async () => {
            try {
              return (
                (await window.limea.getStartupState()).phase === 'shell-ready' &&
                (await window.limea.listModelServices()).length > 0
              );
            } catch {
              return false;
            }
          });
          if (ready) break;
          if (attempt === 149) throw Error('backend not ready');
          await page.waitForTimeout(100);
        }
        return page;
      };
      try {
        let page = await launch();
        const readDetails = async (
          sessionId: string,
          tools: { executionId: string; result?: { type: string; content?: string } | null }[],
        ) =>
          Promise.all(
            tools.map(async (tool) => {
              // Chat projection contains a bounded preview; the public detail API
              // loads the complete persisted result, including after restart.
              const result = await page.evaluate(
                (input) => (window.limea as DesktopApi).getToolResult(input),
                {
                  sessionId,
                  executionId: tool.executionId,
                },
              );
              assert.equal(result?.type, 'browser');
              if (result?.type !== 'browser') throw Error('missing browser result');
              assert.equal(tool.result?.type, 'browser');
              assert.ok(result.content.startsWith(tool.result!.content!));
              return JSON.parse(result.content);
            }),
          );
        await page.evaluate(async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'deepseek')!;
          await window.limea.saveModelSettings({
            name: 'Browser test',
            providerId: 'deepseek',
            protocol: 'chat-completions',
            defaultOfferingId: channel.defaultOfferingId,
            models: [
              {
                offeringId: channel.defaultOfferingId,
                settings: { maxOutputTokens: 8192 },
                metadata: { input: { image: false } },
              },
            ],
            apiKey: 'local-browser-only',
            baseURL,
          });
        }, origin);
        await page.evaluate(() => {
          window.browserEvents = [];
          (window.limea as DesktopApi).onChatEvent((event) => window.browserEvents.push(event));
        });
        await page.evaluate(() =>
          window.limea.browserRequest({
            action: 'save-settings',
            settings: {
              isolateSessions: false,
              requireHumanAssistance: true,
              sensitiveActions: { passwords: true, verificationCodes: true, payments: false },
            },
          }),
        );
        const runs = await page.evaluate(
          (mode) =>
            Promise.all(
              ['A', 'B'].map((tag) =>
                window.limea.startRun({
                  sessionId: null,
                  requestKey: crypto.randomUUID(),
                  content: `browser-${tag}`,
                  conversationMode: 'work',
                  permissionMode: mode,
                }),
              ),
            ),
          permissionMode,
        );
        await page.reload();
        await page.evaluate(() => {
          window.browserEvents = [];
          (window.limea as DesktopApi).onChatEvent((event) => window.browserEvents.push(event));
        });
        const liveSnapshots = await page.evaluate(
          (ids) =>
            Promise.all(
              ids.map((sessionId) =>
                window.limea.openConversation({ sessionId, subscriptionId: crypto.randomUUID() }),
              ),
            ),
          runs.map((r) => r.session.sessionId),
        );
        if (permissionMode === 'full') {
          // Start with another visible tab, then let the model select a new one.
          await stubBrowserSearch(app!);
          // Watching the controlled page must show its live edits without takeover.
          await page.locator(`[data-session-id="${runs[0]!.session.sessionId}"]`).click();
          const spare = await page.evaluate(
            (sessionId) => window.limea.browserRequest({ action: 'create', sessionId }),
            runs[0]!.session.sessionId,
          );
          sparePageId = spare.pages![0]!.pageId;
          await openSessionBrowser(page);
          await page.locator('.browser-panel [role="tab"]').waitFor();
          watcherReady.resolve();
          await page.waitForFunction(
            () =>
              document.querySelector(
                '.workspace-root:not([hidden]) .browser-panel [role="tab"][aria-selected="true"]',
              )?.textContent === '/A',
          );
          await page
            .locator('#limea-browser-webviews > [data-limea-browser-guest-active]')
            .waitFor();
          const shown = await app!.evaluate(
            ({ webContents }, url) =>
              webContents
                .getAllWebContents()
                .some((contents) => contents.getType() === 'webview' && contents.getURL() === url),
            `${origin}/A`,
          );
          assert.equal(shown, true);
          pageVisible.resolve();
          for (let attempt = 0; attempt < 200; attempt++) {
            if (['A', 'B'].every((tag) => (counts.get(tag) ?? 0) >= 7)) break;
            if (attempt === 199) throw Error('concurrent agent interactions timed out');
            await page.waitForTimeout(50);
          }
          const liveValue = await app!.evaluate(
            async ({ webContents }, url) =>
              webContents
                .getAllWebContents()
                .find((w) => w.getURL() === url)!
                .executeJavaScript('document.querySelector("output").textContent'),
            `${origin}/A`,
          );
          assert.equal(liveValue, 'value-A');
          const state = await page.evaluate(
            (sessionId) => window.limea.browserRequest({ action: 'list', sessionId }),
            runs[0]!.session.sessionId,
          );
          assert.ok(state.states!.some((s) => s.pageId === state.display?.pageId && s.controlled));
          assert.equal(
            state.pages!.length,
            2,
            'existing tabs should not trigger another home page',
          );
          const address = page.locator('.browser-panel .browser-address input');
          assert.equal(await address.isEditable(), false);
          await assert.rejects(
            page.evaluate(
              ({ sessionId, pageId, url }) =>
                window.limea.browserRequest({ action: 'navigate', sessionId, pageId, url }),
              {
                sessionId: runs[0]!.session.sessionId,
                pageId: state.display!.pageId,
                url: `${origin}/manual`,
              },
            ),
          );
          // 新建、搜索、停止和关闭手动标签都不能中断另一页上仍在运行的助手。
          const panel = page.locator('.browser-panel');
          await panel.getByRole('button', { name: '新建网页', exact: true }).click();
          await panel.getByRole('tab', { name: 'Bing 首页', exact: true }).waitFor();
          await address.fill('今天的 AI 新闻 & C++');
          await address.press('Enter');
          const searchTab = panel.getByRole('tab', { name: 'Bing 搜索结果', exact: true });
          await searchTab.waitFor();
          await page.evaluate(async (sessionId) => {
            const { pages } = await window.limea.browserRequest({ action: 'list', sessionId });
            const pageId = pages!.find((p) =>
              p.url.startsWith('https://www.bing.com/search?'),
            )!.pageId;
            await window.limea.browserRequest({ action: 'stop', sessionId, pageId });
          }, runs[0]!.session.sessionId);
          await panel
            .locator('.browser-tab')
            .filter({ hasText: 'Bing 搜索结果' })
            .getByRole('button', { name: '关闭网页' })
            .click();
          await searchTab.waitFor({ state: 'detached' });
          // The status board tracks the controlled page even while the user views another tab.
          await page.locator('.browser-panel [role="tab"][title="about:blank"]').click();
          await page.getByRole('button', { name: '打开会话状态', exact: true }).click();
          const statusPanel = page.locator('#session-status-panel');
          await statusPanel.getByText('智能体控制中', { exact: true }).waitFor();
          const browserRow = statusPanel.getByRole('button').filter({ hasText: '/A' });
          await browserRow.waitFor();
          assert.equal(await statusPanel.getByText('LimeA 本地预览', { exact: true }).count(), 0);
          await mkdir(resolve('artifacts/browser-navigation'), { recursive: true });
          await page.screenshot({ path: resolve('artifacts/browser-navigation/status-panel.png') });
          await browserRow.click();
          await page.waitForFunction(
            () =>
              document.querySelector(
                '.workspace-root:not([hidden]) .browser-panel [role="tab"][aria-selected="true"]',
              )?.textContent === '/A',
          );
          const afterNavigation = await page.evaluate(
            (sessionId) => window.limea.browserRequest({ action: 'list', sessionId }),
            runs[0]!.session.sessionId,
          );
          assert.ok(
            afterNavigation.states?.some((s) => s.pageId === state.display?.pageId && s.controlled),
          );
          const preview = await app!.evaluate(async ({ BrowserWindow, desktopCapturer }) => {
            const target = BrowserWindow.getAllWindows()[0]!;
            const sources = await desktopCapturer.getSources({
              types: ['window'],
              thumbnailSize: { width: 2000, height: 1400 },
            });
            return sources
              .find((source) => source.id === target.getMediaSourceId())!
              .thumbnail.toPNG()
              .toString('base64');
          });
          await mkdir(resolve('artifacts/browser-navigation'), { recursive: true });
          await writeFile(
            resolve('artifacts/browser-navigation/agent-live.png'),
            Buffer.from(preview, 'base64'),
          );
          previewChecked.resolve();
        }
        // Use actual persisted approvals and the visible prompt, including the ordinary
        // WebFetch grant first. It must not authorize the later signed-in browser visit.
        const approvals: { sessionId: string; kind?: string; accessMode?: string }[] = [];
        for (let attempt = 0; attempt < 600; attempt++) {
          for (const run of runs) {
            const pending = await page.evaluate(
              (id) => (window.limea as DesktopApi).listApprovals(id),
              run.session.sessionId,
            );
            for (const approval of pending) {
              approvals.push(approval);
              assert.equal(approval.path, origin);
              await page.locator(`[data-session-id="${approval.sessionId}"]`).click();
              const title =
                approval.kind === 'domain'
                  ? '请求访问网络'
                  : approval.accessMode === 'write'
                    ? '允许网页交互'
                    : '允许使用登录态浏览器访问';
              const prompt = page.getByRole('group', { name: title, exact: true });
              await prompt.waitFor();
              if (approval.kind === 'browser' && approval.accessMode === 'read') {
                assert.match(await prompt.innerText(), /Cookie.*登录后的内容/);
                assert.match(await prompt.innerText(), /第三方资源/);
              }
              await prompt.getByRole('button', { name: '允许本次运行', exact: true }).click();
            }
          }
          const done = await page.evaluate(
            async (ids) => {
              const lists = await Promise.all(
                ids.map((sessionId) => window.limea.listMessages({ sessionId })),
              );
              return lists.every((list) =>
                list.items.some((m) => m.role === 'assistant' && m.status === 'complete'),
              );
            },
            runs.map((r) => r.session.sessionId),
          );
          if (done) break;
          if (attempt === 599) throw Error('browser runs not completed');
          await page.waitForTimeout(100);
        }
        for (const run of runs) {
          const approved = approvals.filter((a) => a.sessionId === run.session.sessionId);
          assert.deepEqual(
            approved.map((a) => [a.kind, a.accessMode]),
            permissionMode === 'full'
              ? []
              : [
                  ['domain', 'read'],
                  ['browser', 'read'],
                  ['browser', 'write'],
                  ...(permissionMode === 'request' ? [['browser', 'write']] : []),
                ],
          );
        }
        if (sparePageId)
          await page.evaluate(
            ({ sessionId, pageId }) =>
              window.limea.browserRequest({ action: 'close', sessionId, pageId }),
            { sessionId: runs[0]!.session.sessionId, pageId: sparePageId },
          );
        for (const [index, run] of runs.entries()) {
          const tag = index === 0 ? 'A' : 'B';
          const snapshot = await page.evaluate(
            (sessionId) =>
              window.limea.openConversation({ sessionId, subscriptionId: crypto.randomUUID() }),
            run.session.sessionId,
          );
          const messages = snapshot.messages;
          const tools = messages.items.flatMap((m) =>
            m.parts.flatMap((p) => (p.tool ? [p.tool] : [])),
          );
          assert.equal(
            tools.length,
            permissionMode === 'full' ? 16 : 17,
            JSON.stringify(
              tools.map((t) => ({ name: t.name, status: t.status, error: t.errorCode })),
            ),
          );
          assert.ok(
            tools.every((t) => t.status === 'succeeded'),
            JSON.stringify(
              tools.map((t) => ({ name: t.name, status: t.status, error: t.errorCode })),
            ),
          );
          for (const tool of tools) {
            assert.notEqual(tool.startedAt, null);
            assert.notEqual(tool.finishedAt, null);
            timings.push({ name: tool.name, ms: tool.finishedAt! - tool.startedAt! });
          }
          assert.equal(
            tools.find((t) => t.name === 'BrowserScreenshot')?.result?.type,
            'image-reference',
          );
          assert.equal(tools.filter((t) => t.name === 'BrowserInspect').length, 2);
          const reads = await readDetails(
            run.session.sessionId,
            tools.filter((tool) => tool.name === 'BrowserRead'),
          );
          assert.deepEqual([...new Set(reads.map((read) => read.mode))].sort(), [
            'overview',
            'region',
            'text',
          ]);
          const actual = await app!.evaluate(async ({ webContents }, url) => {
            const target = webContents.getAllWebContents().find((w) => w.getURL() === url)!;
            return target.executeJavaScript('document.querySelector("output").textContent');
          }, `${origin}/${tag}`);
          assert.equal(actual, `value-${tag}`);
        }
        const liveEvents = await page.evaluate(() => window.browserEvents);
        for (const [index, snapshot] of liveSnapshots.entries()) {
          const live = new ConversationView(snapshot);
          await live.initialize();
          for (const event of liveEvents)
            if (event.type === 'message-stream') await live.apply(event);
          const liveReads = await readDetails(
            runs[index]!.session.sessionId,
            live
              .getMessages()
              .flatMap((message) =>
                message.parts.flatMap((part) =>
                  part.tool?.name === 'BrowserRead' && part.tool.result?.type === 'browser'
                    ? [part.tool]
                    : [],
                ),
              ),
          );
          assert.deepEqual([...new Set(liveReads.map((read) => read.mode))].sort(), [
            'overview',
            'region',
            'text',
          ]);
          assert.equal(
            live
              .getMessages()
              .flatMap((m) =>
                m.parts.flatMap((p) => (p.tool?.name === 'BrowserScreenshot' ? [p.tool] : [])),
              ).length,
            1,
          );
        }
        assert.deepEqual(new Set(imageNotices), new Set(['A', 'B']));
        const ids = runs.map((r) => r.session.sessionId);
        const pages = await page.evaluate(
          async (sessionIds) =>
            Promise.all(
              sessionIds.map((sessionId) =>
                window.limea.browserRequest({ action: 'list', sessionId }),
              ),
            ),
          ids,
        );
        assert.notEqual(pages[0]!.pages![0]!.pageId, pages[1]!.pages![0]!.pageId);
        assert.equal(pages[0]!.pages![0]!.profileId, pages[1]!.pages![0]!.profileId);
        await page.locator(`[data-session-id="${ids[0]}"]`).click();
        await openSessionBrowser(page);
        await page.locator('.browser-address input').waitFor();
        const visiblePage = async (tag: string, expected: boolean) => {
          const pageId = pageIds.get(tag);
          assert.ok(pageId);
          await page
            .locator(`[data-limea-browser-guest="${pageId}"][data-limea-browser-guest-active]`)
            .waitFor({ state: expected ? 'visible' : 'detached' });
        };
        await visiblePage('A', true);
        await visiblePage('B', false);
        if (permissionMode === 'full') {
          // Both the website's iframe and an app child frame must leave the surface mounted.
          await app!.evaluate(async ({ webContents }, url) => {
            const contents = webContents.getAllWebContents().find((w) => w.getURL() === url)!;
            await contents.executeJavaScript(
              `new Promise(resolve => { const f = document.createElement('iframe'); f.onload = () => resolve(true); f.src = 'about:blank?website-child'; document.body.append(f); })`,
            );
          }, `${origin}/A`);
          await page.evaluate(
            () =>
              new Promise<void>((resolve) => {
                const frame = document.createElement('iframe');
                frame.style.display = 'none';
                frame.onload = () => {
                  frame.remove();
                  resolve();
                };
                frame.src = 'about:blank?app-child';
                document.body.append(frame);
              }),
          );
          await page.evaluate(() => {
            location.hash = 'browser-test';
          });
          await page.waitForTimeout(100);
          await visiblePage('A', true);
          const mountError = await page.evaluate(
            async ({ sessionId, pageId }) => {
              try {
                await window.limea.browserMount({
                  mountId: 'invalid-probe',
                  sequence: 1,
                  sessionId,
                  pageId,
                  bounds: { x: 29999, y: 29999, width: 20, height: 20 },
                });
                return null;
              } catch (error) {
                return error instanceof Error ? error.message : String(error);
              }
            },
            { sessionId: ids[0]!, pageId: pages[0]!.pages![0]!.pageId },
          );
          assert.ok(mountError);
          await visiblePage('A', true);
          // A transient status failure can recover without changing the selected tab.
          await app!.evaluate(({ webContents }, url) => {
            const target = webContents.getAllWebContents().find((w) => w.getURL() === url)!;
            const original = target.isLoadingMainFrame.bind(target);
            target.isLoadingMainFrame = () => {
              target.isLoadingMainFrame = original;
              throw new Error('fixture status failure');
            };
          }, `${origin}/A`);
          await page.locator('.browser-panel [role="alert"]').waitFor();
          await page.locator('.browser-panel [role="alert"]').waitFor({ state: 'hidden' });
          const address = page.locator('.browser-address input');
          await address.fill('https://draft.example.test/unfinished');
          await app!.evaluate(async ({ webContents }, url) => {
            const target = webContents.getAllWebContents().find((w) => w.getURL() === url)!;
            await target.executeJavaScript(
              "history.pushState(null, '', '?changed-during-edit');true",
            );
          }, `${origin}/A`);
          await page.waitForTimeout(1800);
          assert.equal(await address.inputValue(), 'https://draft.example.test/unfinished');
          await address.press('Escape');
          assert.equal(await address.inputValue(), `${origin}/A?changed-during-edit`);
          await app!.evaluate(async ({ webContents }, url) => {
            const target = webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))!;
            await target.executeJavaScript("history.replaceState(null, '', '/A');true");
          }, `${origin}/A`);
        }
        await page.getByRole('button', { name: '添加工作区标签', exact: true }).click();
        await page
          .locator('.workspace-tab-menu .details-launcher-entry')
          .filter({ hasText: '文件' })
          .click();
        await visiblePage('A', false);
        await page.locator(`[data-session-id="${ids[1]}"]`).click();
        await openSessionBrowser(page);
        await visiblePage('B', true);
        await visiblePage('A', false);
        await page.reload();
        await page.waitForFunction(async (sessionIds) => {
          const replies = await Promise.all(
            sessionIds.map((sessionId) =>
              window.limea.browserRequest({ action: 'list', sessionId }),
            ),
          );
          return replies.every(
            (reply) =>
              reply.pages?.length &&
              reply.pages.every((entry) => entry.status === 'suspended') &&
              reply.states?.length === 0,
          );
        }, ids);
        const remaining = await app.evaluate(
          ({ webContents }) =>
            webContents.getAllWebContents().filter((contents) => contents.getType() === 'webview')
              .length,
        );
        assert.equal(remaining, 0);
        if (permissionMode === 'full') {
          await app.evaluate(({ ipcMain }, channel) => {
            type ListHandler = (
              event: Electron.IpcMainInvokeEvent,
              input: Parameters<DesktopApi['listSessions']>[0],
            ) => ReturnType<DesktopApi['listSessions']>;
            const original = (
              Reflect.get(ipcMain, '_invokeHandlers') as Map<string, ListHandler>
            ).get(channel);
            if (!original) throw new Error('Missing session list handler');
            const started = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            Reflect.set(process, 'workAttentionListGate', {
              started: started.promise,
              release: release.resolve,
            });
            let held = false;
            ipcMain.removeHandler(channel);
            ipcMain.handle(
              channel,
              async (event, input: Parameters<DesktopApi['listSessions']>[0]) => {
                const listing = await original(event, input);
                if (!held && listing.items.some((item) => item.title === 'browser-assist')) {
                  held = true;
                  started.resolve();
                  await release.promise;
                }
                return listing;
              },
            );
          }, DESKTOP_IPC.chatListSessions);
          const assistRun = await page.evaluate(() =>
            window.limea.startRun({
              sessionId: null,
              requestKey: crypto.randomUUID(),
              content: 'browser-assist',
              conversationMode: 'work',
              permissionMode: 'full',
            }),
          );
          const sessionRow = page.locator(
            `.sidebar-session[data-session-id="${assistRun.session.sessionId}"]`,
          );
          const waitingForAssistance = sessionRow
            .locator('.sidebar-session-attention')
            .filter({ hasText: /^待协助$/ });
          try {
            await app.evaluate(async () => {
              const gate = Reflect.get(process, 'workAttentionListGate') as {
                started: Promise<void>;
              };
              await gate.started;
            });
            assert.equal(await sessionRow.count(), 0);
            // 置顶回执废弃尚未返回的首页读取，待处理的新会话仍应补读进列表。
            await page
              .locator(`.sidebar-session[data-session-id="${ids[1]}"]`)
              .click({ button: 'right' });
            await page.getByRole('menuitem', { name: '置顶会话', exact: true }).click();
            await waitingForAssistance.waitFor();
          } finally {
            await app.evaluate(() => {
              const gate = Reflect.get(process, 'workAttentionListGate') as { release: () => void };
              gate.release();
            });
          }
          assert.equal(await sessionRow.getAttribute('data-selected'), 'false');
          await sessionRow.click();
          await page.getByText('浏览器等待人工操作', { exact: true }).waitFor();
          assert.equal(counts.get('Assist'), 3);
          const state = await page.evaluate(
            (id) => window.limea.browserRequest({ action: 'list', sessionId: id }),
            assistRun.session.sessionId,
          );
          assert.equal(state.states?.[0]?.controlled, false);
          const assistPageId = state.pages?.[0]?.pageId;
          assert.ok(assistPageId);
          const questions = await page.evaluate(
            (id) => window.limea.listQuestions(id),
            assistRun.session.sessionId,
          );
          assert.equal(questions[0]?.runId, assistRun.run.runId);
          assert.equal(questions[0]?.deadlineAt, null);
          await page.reload();
          await waitingForAssistance.waitFor();
          await sessionRow.click();
          await page.getByText('浏览器等待人工操作', { exact: true }).waitFor();
          const browser = await openSessionBrowser(page);
          const address = browser.getByRole('textbox', { name: '网页地址' });
          const assistUrl = `${origin}/Assist`;
          await address.fill(assistUrl);
          await address.press('Enter');
          await page.waitForFunction(
            async ({ sessionId, pageId, url }) => {
              const reply = await window.limea.browserRequest({ action: 'list', sessionId });
              return (
                reply.pages?.some(
                  (entry) =>
                    entry.pageId === pageId && entry.url === url && entry.status === 'live',
                ) && reply.states?.some((entry) => entry.pageId === pageId && !entry.loading)
              );
            },
            { sessionId: assistRun.session.sessionId, pageId: assistPageId, url: assistUrl },
          );
          await mkdir(resolve('artifacts/browser-ui'), { recursive: true });
          await page.screenshot({ path: resolve('artifacts/browser-ui/assistance.png') });
          await page.getByRole('button', { name: '已完成，继续任务', exact: true }).click();
          await waitingForAssistance.waitFor({ state: 'hidden' });
          await page
            .getByTestId('chat')
            .getByText('browser-assist-done', { exact: true })
            .waitFor();
          assert.equal(counts.get('Assist'), 7);
        }
        await page.locator('.workspace-root:visible .sidebar-settings').click();
        await page
          .locator('.settings-navigation:visible')
          .getByRole('button', { name: '浏览器控制', exact: true })
          .click();
        await page.locator('#browser-isolate').click();
        await page.getByRole('option', { name: '每会话独立', exact: true }).click();
        await page.waitForFunction(() => {
          const select = document.querySelector('#browser-isolate');
          return select?.textContent?.includes('每会话独立') && !select.hasAttribute('disabled');
        });
        for (const key of ['passwords', 'verificationCodes', 'payments']) {
          const previous = await page
            .locator(`#browser-sensitive-${key}`)
            .getAttribute('aria-checked');
          await page.locator(`#browser-sensitive-${key}`).click();
          await page.waitForFunction(
            ({ key, previous }) => {
              const toggle = document.querySelector(`#browser-sensitive-${key}`);
              return (
                toggle &&
                toggle.getAttribute('aria-checked') !== previous &&
                !toggle.hasAttribute('disabled')
              );
            },
            { key, previous },
          );
        }
        assert.equal(
          await page.locator('#browser-sensitive-passwords').getAttribute('aria-checked'),
          'false',
        );
        assert.equal(
          await page.locator('#browser-sensitive-verificationCodes').getAttribute('aria-checked'),
          'false',
        );
        assert.equal(
          await page.locator('#browser-sensitive-payments').getAttribute('aria-checked'),
          'true',
        );
        await mkdir(resolve('artifacts/browser-runtime'), { recursive: true });
        await page.screenshot({ path: resolve('artifacts/browser-runtime/settings.png') });
        await writeFile(
          resolve('artifacts/browser-runtime/action-timings.json'),
          JSON.stringify(
            { boundary: 'persisted tool claim to persisted result', samples: timings },
            null,
            2,
          ),
        );
        await app!.close();
        app = undefined;
        page = await launch();
        assert.deepEqual(
          (await page.evaluate(() => window.limea.browserRequest({ action: 'settings' }))).settings,
          {
            isolateSessions: true,
            requireHumanAssistance: true,
            sensitiveActions: { passwords: false, verificationCodes: false, payments: true },
          },
        );
        for (const sessionId of ids) {
          const restored = await page.evaluate(
            (id) => window.limea.browserRequest({ action: 'list', sessionId: id }),
            sessionId,
          );
          assert.equal(restored.pages!.length, 1);
          assert.equal(restored.pages![0]!.status, 'suspended');
          const snapshot = await page.evaluate(
            (id) =>
              window.limea.openConversation({ sessionId: id, subscriptionId: crypto.randomUUID() }),
            sessionId,
          );
          const view = new ConversationView(snapshot);
          await view.initialize();
          const inspections = view
            .getMessages()
            .flatMap((m) =>
              m.parts.flatMap((p) => (p.tool?.name === 'BrowserInspect' ? [p.tool] : [])),
            );
          assert.equal(inspections.length, 2);
          assert.ok(inspections.every((t) => t.status === 'succeeded'));
          const reads = await readDetails(
            sessionId,
            view
              .getMessages()
              .flatMap((message) =>
                message.parts.flatMap((part) =>
                  part.tool?.name === 'BrowserRead' && part.tool.result?.type === 'browser'
                    ? [part.tool]
                    : [],
                ),
              ),
          );
          assert.deepEqual([...new Set(reads.map((read) => read.mode))].sort(), [
            'overview',
            'region',
            'text',
          ]);
          assert.ok(
            reads
              .filter((read) => read.mode !== 'overview')
              .every((read) => JSON.stringify(read.tree).includes('DETAIL-ONLY')),
          );
          assert.equal(
            view
              .getMessages()
              .flatMap((m) =>
                m.parts.flatMap((p) => (p.tool?.name === 'BrowserScreenshot' ? [p.tool] : [])),
              ).length,
            1,
          );
        }
        await page.locator('.workspace-root:visible .sidebar-settings').click();
        await page
          .locator('.settings-navigation:visible')
          .getByRole('button', { name: '浏览器控制', exact: true })
          .click();
        await page.getByRole('button', { name: '清除所有 Cookie', exact: true }).click();
        if (permissionMode === 'full') {
          await app!.evaluate(({ session }) => {
            const profile = session.fromPartition('persist:limea-browser-shared');
            const clear = profile.clearStorageData.bind(profile);
            profile.clearStorageData = async () => {
              profile.clearStorageData = clear;
              throw new Error('fixture cookie cleanup failure');
            };
          });
          await page
            .getByRole('dialog')
            .getByRole('button', { name: '清除所有 Cookie', exact: true })
            .click();
          await page
            .getByRole('dialog')
            .getByRole('alert')
            .filter({ hasText: '清理未完成' })
            .waitFor();
        }
        await page
          .getByRole('dialog')
          .getByRole('button', { name: '清除所有 Cookie', exact: true })
          .click();
        await page.getByText('已清除所有浏览器分区的 Cookie。', { exact: true }).waitFor();
        assert.deepEqual(errors, []);
      } catch (error) {
        console.error(logs.join('').slice(-4000));
        throw error;
      } finally {
        watcherReady.resolve();
        pageVisible.resolve();
        previewChecked.resolve();
        await app?.close();
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
        await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
      }
    },
  );
