import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

interface LinkScenario {
  marker: string;
  sourceLabel: string;
  displayedLabel: string;
  target: string;
  kind: 'file' | 'site';
  syntax: 'complete' | 'split' | 'bare';
}

interface LinkFrame {
  complete: boolean;
  prefixEnd: number;
  firstLetter: number;
  mostVisibleLetter: number;
  icon: number;
}

declare const window: Window & { limea: DesktopApi; linkFrames: LinkFrame[] };

const scenarios: LinkScenario[] = [
  {
    marker: '完整文件引用',
    sourceLabel: '**模型提供的标签**',
    displayedLabel: 'complete-reference.md:4',
    target: './docs/complete-reference.md#L4',
    kind: 'file',
    syntax: 'complete',
  },
  {
    marker: '完整网页链接',
    sourceLabel: '**查看网页**',
    displayedLabel: '查看网页',
    target: 'https://example.invalid/complete',
    kind: 'site',
    syntax: 'complete',
  },
  {
    marker: '分片文件引用',
    sourceLabel: '先显示原始标签',
    displayedLabel: 'split-reference.md:8–10',
    target: './docs/split-reference.md#L8-L10',
    kind: 'file',
    syntax: 'split',
  },
  {
    marker: '分片网页链接',
    sourceLabel: '**先显示网页文字**',
    displayedLabel: '先显示网页文字',
    target: 'https://example.invalid/split',
    kind: 'site',
    syntax: 'split',
  },
  {
    marker: '分片裸网址',
    sourceLabel: '',
    displayedLabel: 'https://example.invalid/bare',
    target: 'https://example.invalid/bare',
    kind: 'site',
    syntax: 'bare',
  },
];

// 按屏幕帧看有效透明度。文件名可以是单个节点，也可以被拆成多个字。
function sampleLinkAppearance({ marker, displayedLabel, kind, syntax }: LinkScenario) {
  const frames: LinkFrame[] = [];
  window.linkFrames = frames;
  function sample() {
    if (window.linkFrames !== frames) return;
    const paragraph = Array.from(document.querySelectorAll('.chat-assistant-content p')).find(
      (element) => element.textContent?.startsWith(marker),
    );
    const prefixEnd = Array.from(paragraph?.querySelectorAll('[data-sd-animate]') ?? []).find(
      (element) => element.textContent?.trim() === '终',
    );
    const link = Array.from(paragraph?.querySelectorAll('a.chat-inline-link') ?? []).find(
      (element) => {
        const label = element.textContent?.trim();
        return (
          label === displayedLabel ||
          (syntax === 'bare' && Boolean(label && displayedLabel.startsWith(label)))
        );
      },
    );
    const icon = link?.querySelector(kind === 'file' ? '[aria-hidden="true"]' : '.site-icon');
    if (paragraph && prefixEnd && link && icon) {
      const opacity = (element: Element) => {
        let value = 1;
        for (
          let node: Element | null = element;
          node && node !== paragraph;
          node = node.parentElement
        )
          value *= Number(getComputedStyle(node).opacity);
        return value;
      };
      const text = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
      const letters: number[] = [];
      for (let node = text.nextNode(); node; node = text.nextNode()) {
        if (node.textContent?.trim() && node.parentElement && !icon.contains(node))
          letters.push(opacity(node.parentElement));
      }
      if (letters.length) {
        frames.push({
          complete: link.textContent?.trim() === displayedLabel,
          prefixEnd: opacity(prefixEnd),
          firstLetter: letters[0]!,
          mostVisibleLetter: Math.max(...letters),
          icon: opacity(icon),
        });
      }
    }
    requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
}

function writeDelta(response: ServerResponse, text: string) {
  response.write(protocolStream('chat-completions', { chunks: [text], finish: false }));
}

async function streamLink(page: Page, response: ServerResponse, scenario: LinkScenario) {
  const { marker, sourceLabel, target, syntax } = scenario;
  const prefix = `\n\n${marker}。${'这段正文需要保持逐字淡入的顺序。'.repeat(7)}终 `;
  if (syntax === 'complete') {
    writeDelta(response, `${prefix}[${sourceLabel}](${target})`);
    return;
  }

  const fragments =
    syntax === 'bare'
      ? ['htt', 'ps://', 'exa', target.slice('https://exa'.length)]
      : [`[${sourceLabel}`, ']', '(', `${target})`];
  const [first, ...rest] = fragments;
  writeDelta(response, `${prefix}${first}`);
  await page.locator('.chat-assistant-content p').filter({ hasText: marker }).first().waitFor();
  for (const fragment of rest) {
    writeDelta(response, fragment);
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
  }
}

async function prepareModel(page: Page, baseURL: string) {
  await page.waitForFunction(
    async () => (await window.limea.getStartupState()).phase === 'shell-ready',
  );
  await page.evaluate(async (url) => {
    const channel = (await window.limea.listModelServices())
      .flatMap((vendor) => vendor.channels)
      .find((entry) => entry.providerId === 'deepseek')!;
    await window.limea.saveModelSettings({
      name: '链接淡入回归',
      providerId: 'deepseek',
      protocol: 'chat-completions',
      defaultOfferingId: channel.defaultOfferingId,
      models: [{ offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } }],
      apiKey: 'local-streaming-link-test-only',
      baseURL: url,
    });
  }, baseURL);
  await page.reload();
  await page.waitForFunction(
    () => document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
  );
}

test('流式文件引用及网页图标沿正文顺序淡入', { timeout: 90_000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-streaming-links-'));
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
  let application: ElectronApplication | undefined;
  try {
    application = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve('.')],
      env,
    });
    const page = await application.firstWindow();
    await prepareModel(page, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('.cy-composer textarea').fill('请逐段输出文件引用和网站链接');
    await page.locator('.cy-composer textarea').press('Enter');
    const response = await received.promise;

    for (const scenario of scenarios) {
      await t.test(scenario.marker, async () => {
        await page.evaluate(sampleLinkAppearance, scenario);
        await streamLink(page, response, scenario);
        await page.waitForFunction(() => {
          const frame = window.linkFrames.at(-1);
          return frame?.complete && frame.firstLetter > 0.99 && frame.icon > 0.99;
        });
        const frames = await page.evaluate(() => window.linkFrames);
        assert.ok(
          frames.some(({ prefixEnd }) => prefixEnd < 0.05),
          '应采到前文末字尚未淡入的帧',
        );
        if (scenario.syntax === 'bare') {
          assert.ok(
            frames.some(({ icon }) => icon < 0.05),
            '应采到裸网址图标尚未淡入的帧',
          );
          assert.equal(
            frames.find(({ prefixEnd, icon }) => icon - prefixEnd > 0.08),
            undefined,
            '裸网址图标的淡入不能超过前文末字',
          );
          return;
        }
        assert.ok(
          frames.some(({ firstLetter }) => firstLetter < 0.05),
          '应采到链接文字尚未淡入的帧',
        );
        assert.ok(
          frames.some(({ firstLetter }) => firstLetter > 0.05 && firstLetter < 0.95),
          '应采到链接文字淡入过程中的帧',
        );
        assert.equal(
          frames.find(({ firstLetter, icon }) => Math.abs(firstLetter - icon) > 0.08),
          undefined,
          '链接图标应跟随链接首字淡入',
        );
        assert.equal(
          frames.find(
            ({ prefixEnd, mostVisibleLetter, icon }) =>
              prefixEnd < 0.05 && Math.max(mostVisibleLetter, icon) > 0.1,
          ),
          undefined,
          '链接文字和图标应在前文末字之后淡入',
        );
      });
    }

    await t.test('减少动效时文件引用和网页图标直接可见', async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const original of scenarios.filter(({ syntax }) => syntax === 'complete')) {
        const scenario = { ...original, marker: `减少动效的${original.marker}` };
        await page.evaluate(sampleLinkAppearance, scenario);
        await streamLink(page, response, scenario);
        await page.waitForFunction(() => window.linkFrames.length > 0);
        const first = await page.evaluate(() => window.linkFrames[0]);
        assert.deepEqual(first, {
          complete: true,
          prefixEnd: 1,
          firstLetter: 1,
          mostVisibleLetter: 1,
          icon: 1,
        });
      }
    });
    response.end(protocolStream('chat-completions', { chunks: [] }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await application?.close();
    assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
