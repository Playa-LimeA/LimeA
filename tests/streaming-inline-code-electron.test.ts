import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi; __probe: ProbeResult };

interface ProbeResult {
  frames: number;
  emptyBoxFrames: number;
  emptyBoxCodes: number;
  strictEmptyFrames: number;
  strictSample: unknown;
  misSamples: unknown[];
  oldMisjudged: { duration: string; text: string }[];
  insertedCodes: number;
  reusedCodeFrames: number;
  codeWithAnimateAttr: number;
  codeWithoutAnimateAttr: number;
  sample: Record<string, string> | null;
}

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

/** 在渲染进程里逐帧采样：行内代码的底色是否先于文字出现，新字是否被误判成旧字。 */
function installProbe() {
  const result: ProbeResult = {
    frames: 0,
    emptyBoxFrames: 0,
    emptyBoxCodes: 0,
    strictEmptyFrames: 0,
    strictSample: null,
    oldMisjudged: [],
    misSamples: [],
    insertedCodes: 0,
    reusedCodeFrames: 0,
    codeWithAnimateAttr: 0,
    codeWithoutAnimateAttr: 0,
    sample: null,
  };
  window.__probe = result;
  const root = () => document.querySelector('.chat-assistant-content');
  const chain = (element: Element, stop: Element) => {
    let product = 1;
    for (let node: Element | null = element; node && node !== stop; node = node.parentElement)
      product *= Number(getComputedStyle(node).opacity);
    return product;
  };
  let target: number | undefined;
  const emptyCodes = new WeakSet<Element>();
  const misjudged = new WeakSet<Element>();
  const seenCodes = new WeakSet<Element>();
  new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof Element)
          for (const code of node.matches('code.chat-inline-code')
            ? [node]
            : node.querySelectorAll('code.chat-inline-code'))
            if (!seenCodes.has(code)) {
              seenCodes.add(code);
              result.insertedCodes += 1;
            }
  }).observe(document.body, { childList: true, subtree: true });
  const sample = () => {
    const content = root();
    if (content) {
      result.frames += 1;
      const parent = content.parentElement!;
      for (const code of content.querySelectorAll('code.chat-inline-code')) {
        const letters = code.querySelectorAll('[data-u="c"], [data-sd-animate]');
        if (!letters.length) {
          if (code.hasAttribute('data-limea-deco') || code.hasAttribute('data-sd-animate-box'))
            continue;
          continue;
        }
        if (code.hasAttribute('data-limea-deco') || code.hasAttribute('data-sd-animate-box'))
          result.codeWithAnimateAttr += 1;
        else result.codeWithoutAnimateAttr += 1;
        // 底色的实际强度 = 当前底色透明度 / 稳态底色透明度，再乘上 code 自身及祖先的 opacity。
        // 同时兼容现代 color(... / alpha) 与 rgba(r, g, b, alpha)（0% 透明帧）。
        const alpha = (value: string) => {
          const slash = /\/\s*([\d.]+)\)$/.exec(value);
          if (slash) return Number(slash[1]);
          const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(value);
          if (rgba) return Number(rgba[1]);
          if (value === 'transparent') return 0;
          return 1;
        };
        target ??= (() => {
          const reference = document.createElement('code');
          reference.className = 'chat-inline-code';
          content.append(reference);
          const steady = alpha(getComputedStyle(reference).backgroundColor);
          reference.remove();
          return steady;
        })();
        const box =
          chain(code, parent) * Math.min(1, alpha(getComputedStyle(code).backgroundColor) / target);
        const text = Math.max(...[...letters].map((letter) => chain(letter, parent)));
        if (box > 0.5 && text < 0.5) {
          result.strictEmptyFrames += 1;
          result.strictSample ??= {
            box,
            letters: [...letters]
              .slice(0, 6)
              .map((letter) => [
                letter.textContent,
                (letter as HTMLElement).style.getPropertyValue('--limea-delay') ||
                  (letter as HTMLElement).style.getPropertyValue('--sd-duration'),
                (letter as HTMLElement).style.getPropertyValue('--sd-delay'),
                chain(letter, parent),
              ]),
            codeStyle: code.getAttribute('style'),
            codeAnim: code
              .getAnimations()
              .map((a) => [
                (a as CSSTransition).transitionProperty,
                a.currentTime,
                a.startTime,
                JSON.stringify(a.effect?.getTiming()),
              ]),
            letterAnim: [...letters]
              .slice(0, 3)
              .map((l) =>
                l
                  .getAnimations()
                  .map((a) => [a.currentTime, a.startTime, JSON.stringify(a.effect?.getTiming())]),
              ),
            html: code.outerHTML.slice(0, 700),
          };
        }
        if (box > 0.5 && text < 0.2) {
          result.emptyBoxFrames += 1;
          if (!emptyCodes.has(code)) {
            emptyCodes.add(code);
            result.emptyBoxCodes += 1;
            if (!result.sample) {
              const style = getComputedStyle(code);
              result.sample = {
                html: code.outerHTML.slice(0, 300),
                transition: style.transition,
                opacity: style.opacity,
                inlineStyle: code.getAttribute('style') ?? '',
                attribute: String(
                  code.hasAttribute('data-limea-deco') || code.hasAttribute('data-sd-animate-box'),
                ),
              };
            }
          }
        }
      }
      // 跨段落、列表项与块检查整篇阅读顺序：后文不得在更早字元尚未显示时提前显现。
      const allLetters = [...content.querySelectorAll('[data-u="c"], [data-sd-animate]')];
      let lastShown = -1;
      allLetters.forEach((letter, index) => {
        if (chain(letter, parent) >= 0.99) lastShown = index;
      });
      for (let index = 0; index < lastShown; index += 1) {
        const letter = allLetters[index]!;
        if (misjudged.has(letter) || chain(letter, parent) >= 0.2) continue;
        misjudged.add(letter);
        const later = allLetters[lastShown] as HTMLElement;
        if (result.misSamples.length < 4)
          result.misSamples.push({
            block: letter.closest('p, li, td, th, h1, h2, h3, h4')?.tagName ?? 'CONTENT',
            hidden: [index, letter.textContent, (letter as HTMLElement).style.cssText],
            shown: [lastShown, later.textContent, later.style.cssText],
            total: allLetters.length,
            parentChain: (() => {
              const names: string[] = [];
              for (let n: Element | null = later; n && n !== content; n = n.parentElement)
                names.push(n.tagName + ':' + getComputedStyle(n).opacity);
              return names;
            })(),
            around: allLetters
              .slice(Math.max(0, index - 2), index + 4)
              .map(
                (l) =>
                  (l.textContent ?? '') +
                  '/' +
                  ((l as HTMLElement).style.getPropertyValue('--limea-delay') ||
                    (l as HTMLElement).style.getPropertyValue('--sd-duration')) +
                  '/' +
                  chain(l, parent).toFixed(2),
              ),
            text: (letter.closest('p, li, td, th, h1, h2, h3, h4')?.textContent ?? '').slice(0, 80),
          });
        result.oldMisjudged.push({
          duration:
            later.style.getPropertyValue('--limea-delay') ||
            later.style.getPropertyValue('--sd-duration'),
          text: later.textContent ?? '',
        });
      }
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}

test('流式行内代码的底色与文字同时淡入', { timeout: 180_000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-streaming-code-'));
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
  // 排查开发模式时指向 Vite 开发服务器；默认走构建产物。
  if (process.env['PROBE_RENDERER_URL']) {
    env['ELECTRON_RENDERER_URL'] = process.env['PROBE_RENDERER_URL'];
    env['NODE_ENV'] = 'development';
  }
  let application: ElectronApplication | undefined;
  try {
    application = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    const page = await application.firstWindow();
    page.setDefaultTimeout(10_000);
    await waitForReady(page);
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((entry) => entry.providerId === 'deepseek')!;
        await window.limea.saveModelSettings({
          name: '行内代码',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: channel.defaultOfferingId,
          models: [{ offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } }],
          apiKey: 'local-inline-code-test-only',
          baseURL,
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
    await page.reload();
    await waitForReady(page);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(installProbe);
    await page.locator('.cy-composer textarea').fill('输出设计文档');
    await page.locator('.cy-composer textarea').press('Enter');
    const response = await received.promise;

    const document_ = (await readFile(resolve('docs/chat/chat-output-design.md'), 'utf8')).slice(
      0,
      Number(process.env['PROBE_CHARS'] ?? 4500),
    );
    // 真实模型的节奏：每 40 到 80 毫秒吐 10 到 20 个字。
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let offset = 0; offset < document_.length;) {
      const [minSize, spanSize, minWait, spanWait] = (process.env['PROBE_PACE'] ?? '10,11,40,41')
        .split(',')
        .map(Number) as [number, number, number, number];
      const size = minSize + Math.floor(random() * spanSize);
      response.write(
        protocolStream('chat-completions', {
          chunks: [document_.slice(offset, offset + size)],
          finish: false,
        }),
      );
      offset += size;
      await new Promise((done) => setTimeout(done, minWait + Math.floor(random() * spanWait)));
    }
    await new Promise((done) => setTimeout(done, 800));
    const result = await page.evaluate(() => window.__probe);
    const byKind: Record<string, number> = {};
    for (const item of result.oldMisjudged) {
      const key = `${item.duration}|${item.text}`;
      byKind[key] = (byKind[key] ?? 0) + 1;
    }
    console.log(
      JSON.stringify({ ...result, oldMisjudged: result.oldMisjudged.length, byKind }, null, 2),
    );
    await t.test('行内代码的底色不会先于文字出现', () => {
      assert.ok(result.codeWithAnimateAttr + result.codeWithoutAnimateAttr > 0, '应当采到行内代码');
      assert.equal(result.emptyBoxFrames, 0, JSON.stringify(result.sample));
    });
    await t.test('新字没有被误判成旧字', () => {
      assert.deepEqual(result.oldMisjudged, []);
    });
    response.end(protocolStream('chat-completions', { chunks: [] }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await application?.close();
    assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
    assert.ok(basename(profile).startsWith('limea-streaming-code-'));
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
