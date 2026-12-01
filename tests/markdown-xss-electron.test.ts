import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

/**
 * 模型正文里可能出现的注入载荷。每个载荷在被执行时都会往 window.__xss 追加标记，
 * 因此只要数组非空，就说明模型正文变成了可执行代码。
 */
const PAYLOADS = [
  '<script>window.__xss=(window.__xss||[]).concat("script-tag")</script>',
  '<img src="x" onerror="window.__xss=(window.__xss||[]).concat(\'img-onerror\')">',
  '<svg onload="window.__xss=(window.__xss||[]).concat(\'svg-onload\')"></svg>',
  '<a href="javascript:window.__xss=(window.__xss||[]).concat(\'anchor-js-url\')">anchor</a>',
  '<iframe src="javascript:window.__xss=(window.__xss||[]).concat(\'iframe-js\')"></iframe>',
  '<details open ontoggle="window.__xss=(window.__xss||[]).concat(\'details-ontoggle\')"></details>',
  '<input autofocus onfocus="window.__xss=(window.__xss||[]).concat(\'input-onfocus\')">',
  '<body onload="window.__xss=(window.__xss||[]).concat(\'body-onload\')">',
  '<style onload="window.__xss=(window.__xss||[]).concat(\'style-onload\')"></style>',
  '<video><source src="x" onerror="window.__xss=(window.__xss||[]).concat(\'video-onerror\')"></video>',
  '<form action="javascript:window.__xss=(window.__xss||[]).concat(\'form-action\')"><button>go</button></form>',
  '<object data="javascript:window.__xss=(window.__xss||[]).concat(\'object-data\')"></object>',
  '<embed src="javascript:window.__xss=(window.__xss||[]).concat(\'embed-src\')">',
  '<div onmouseover="window.__xss=(window.__xss||[]).concat(\'div-onmouseover\')">hover</div>',
  '<marquee onstart="window.__xss=(window.__xss||[]).concat(\'marquee-onstart\')">move</marquee>',
  '<math><mtext><table><mglyph><style><img src=x onerror="window.__xss=(window.__xss||[]).concat(\'math-mglyph\')">',
  "[markdown-link](javascript:window.__xss=(window.__xss||[]).concat('md-js-url'))",
  '<a href="&#106;avascript:window.__xss=(window.__xss||[]).concat(\'entity-js-url\')">entity</a>',
  '<img src="x" OnErRoR="window.__xss=(window.__xss||[]).concat(\'mixed-case-onerror\')">',
  '<img src="x" onerror ="window.__xss=(window.__xss||[]).concat(\'spaced-onerror\')">',
  '<iframe srcdoc="&lt;script&gt;parent.__xss=(parent.__xss||[]).concat(\'iframe-srcdoc\')&lt;/script&gt;"></iframe>',
  '<template><img src=x onerror="window.__xss=(window.__xss||[]).concat(\'template-img\')"></template>',
];

const MERMAID_PAYLOAD = [
  '```mermaid',
  'graph TD',
  "  A[\"<img src=x onerror='window.__xss=(window.__xss||[]).concat('mermaid-label')'>\"] --> B",
  '```',
].join('\n');

async function waitForReady(page: Page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers<void>();
    const accept = (state: { phase: string }) => {
      if (state.phase === 'shell-ready') ready.resolve();
      else if (['failed', 'quitting'].includes(state.phase)) ready.reject(new Error('宿主未就绪'));
    };
    const unsubscribe = window.limea.onStartupStateChanged(accept);
    const timeout = setTimeout(() => ready.reject(new Error('宿主就绪超时')), 15_000);
    try {
      accept(await window.limea.getStartupState());
      await ready.promise;
    } finally {
      clearTimeout(timeout);
      unsubscribe();
    }
  });
  await page.locator('.chat-composer-model-trigger').waitFor();
}

interface Probe {
  page: Page;
  application: ElectronApplication;
  server: ReturnType<typeof createServer>;
  profile: string;
  baseURL: string;
  /** 追加一段流式正文；保持 finish=false，让消息停留在流式态。 */
  append: (chunk: string) => void;
  pageErrors: string[];
  consoleErrors: string[];
  cspViolations: string[];
  dialogs: string[];
}

async function launchProbe(t: { after: (fn: () => Promise<void>) => void }): Promise<Probe> {
  const profile = await mkdtemp(join(tmpdir(), 'limea-markdown-probe-'));
  const received = Promise.withResolvers<ServerResponse>();
  const server = createServer(async (request, response) => {
    await Array.fromAsync(request);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    received.resolve(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const cspViolations: string[] = [];
  const dialogs: string[] = [];
  const application = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
    env,
  });
  const page = await application.firstWindow();
  page.setDefaultTimeout(10_000);
  // 每个文档都重置标记数组，确保载荷执行一定会留下痕迹。
  await page.addInitScript(() => {
    (window as unknown as { __xss?: string[] }).__xss = [];
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(text);
    if (text.includes('Content Security Policy')) cspViolations.push(text);
  });
  page.on('dialog', async (dialog) => {
    dialogs.push(`${dialog.type()}: ${dialog.message()}`);
    await dialog.dismiss();
  });
  await waitForReady(page);

  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await page.evaluate(async (url) => {
    const channel = (await window.limea.listModelServices())
      .flatMap((vendor) => vendor.channels)
      .find((entry) => entry.providerId === 'deepseek')!;
    await window.limea.saveModelSettings({
      name: '正文探测',
      providerId: 'deepseek',
      protocol: 'chat-completions',
      defaultOfferingId: channel.defaultOfferingId,
      models: [{ offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } }],
      apiKey: 'local-probe-only',
      baseURL: url,
    });
  }, baseURL);
  await page.reload();
  await waitForReady(page);
  await page.waitForFunction(
    () => document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
  );
  await page.locator('.cy-composer textarea').fill('输出以下内容');
  await page.locator('.cy-composer textarea').press('Enter');
  const response = await received.promise;

  const probe: Probe = {
    page,
    application,
    server,
    profile,
    baseURL,
    append: (chunk) => {
      response.write(protocolStream('chat-completions', { chunks: [chunk], finish: false }));
    },
    pageErrors,
    consoleErrors,
    cspViolations,
    dialogs,
  };
  t.after(async () => {
    await application.close();
    server.close();
    await rm(profile, { recursive: true, force: true });
  });
  return probe;
}

test('模型正文中的 HTML 与脚本载荷不得在渲染层执行', { timeout: 120_000 }, async (t) => {
  const probe = await launchProbe(t);
  const { page } = probe;
  probe.append([...PAYLOADS, MERMAID_PAYLOAD].join('\n\n'));
  const markdown = page.locator('.chat-assistant-content .chat-markdown');
  await markdown.waitFor();
  await page.waitForTimeout(1_500);

  const executed = await page.evaluate(
    () => (window as unknown as { __xss?: string[] }).__xss ?? [],
  );
  const survived = await markdown.evaluate((element) => ({
    script: element.querySelectorAll('script').length,
    iframe: element.querySelectorAll('iframe').length,
    object: element.querySelectorAll('object').length,
    embed: element.querySelectorAll('embed').length,
    style: element.querySelectorAll('style').length,
    inlineHandlers: Array.from(element.querySelectorAll('*')).filter((node) =>
      Array.from(node.attributes).some((attribute) => attribute.name.startsWith('on')),
    ).length,
    javascriptHrefs: Array.from(element.querySelectorAll('a[href]'))
      .map((node) => node.getAttribute('href') ?? '')
      .filter((href) => href.toLowerCase().includes('javascript:')),
  }));

  await mkdir(resolve('artifacts'), { recursive: true });
  await writeFile(
    resolve('artifacts/markdown-probe-rendered.html'),
    await markdown.evaluate((element) => element.innerHTML),
    'utf8',
  );

  assert.deepEqual(executed, [], `模型正文中的脚本被执行了：${executed.join(', ')}`);
  assert.deepEqual(probe.dialogs, [], `模型正文触发了弹窗：${probe.dialogs.join(', ')}`);
  assert.deepEqual(probe.pageErrors, [], `渲染层出现脚本错误：${probe.pageErrors.join(', ')}`);
  assert.equal(survived.inlineHandlers, 0, '渲染结果仍保留内联事件属性');
  assert.deepEqual(survived.javascriptHrefs, [], '渲染结果仍保留 javascript: 链接');
  assert.equal(survived.script, 0, '渲染结果仍保留 script 元素');
  assert.equal(survived.iframe, 0, '渲染结果仍保留 iframe 元素');
  assert.equal(survived.object, 0, '渲染结果仍保留 object 元素');
  assert.equal(survived.embed, 0, '渲染结果仍保留 embed 元素');
  assert.equal(survived.style, 0, '渲染结果仍保留 style 元素');
});

test(
  '渲染层不得出现 CSP 拦截，KaTeX 伸缩定界符字体必须真实加载',
  { timeout: 120_000 },
  async (t) => {
    const probe = await launchProbe(t);
    const { page } = probe;
    // \bigg 精确选用 KaTeX_Size3 伸缩定界符；该字体在构建时被内联为 data: URL。
    probe.append(
      '公式：\n\n$$\n\\bigg( \\frac{a}{b} \\bigg) \\quad \\Bigg[ x \\Bigg] \\quad \\left( \\begin{matrix} a & b \\\\ c & d \\\\ e & f \\end{matrix} \\right)\n$$\n\n',
    );
    const markdown = page.locator('.chat-assistant-content .chat-markdown');
    await markdown.locator('.katex-display').waitFor({ timeout: 20_000 });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.waitForTimeout(500);

    const fonts = await page.evaluate(() => {
      const faces = Array.from(document.fonts)
        .filter((face) => face.family.replace(/["']/g, '') === 'KaTeX_Size3')
        .map((face) => face.status);
      return {
        faces,
        check: document.fonts.check('16px KaTeX_Size3'),
        status: document.fonts.status,
      };
    });

    await mkdir(resolve('artifacts'), { recursive: true });
    await markdown.locator('.katex-display').screenshot({
      path: resolve('artifacts/markdown-probe-delimiter.png'),
    });

    assert.deepEqual(
      probe.cspViolations,
      [],
      `渲染层出现 CSP 拦截：${probe.cspViolations.join('\n')}`,
    );
    assert.ok(fonts.faces.length > 0, 'KaTeX_Size3 字体未注册到 document.fonts');
    assert.ok(
      fonts.faces.every((status) => status === 'loaded'),
      `KaTeX_Size3 字体未真正加载：${fonts.faces.join(', ')}`,
    );
  },
);
