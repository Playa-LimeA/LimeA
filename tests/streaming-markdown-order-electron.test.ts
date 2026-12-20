import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import {
  STREAMING_ORDER_SAMPLES,
  type StreamingOrderSample,
} from './fixtures/streaming-order-samples.ts';

interface OrderFrame {
  endOpacity: number;
  maxAfterOpacity: number;
  minAfterOpacity: number;
  afterCount: number;
  worstAfterLabel: string;
}

interface OrderProbeState {
  id: string;
  frames: OrderFrame[];
  stopped: boolean;
}

interface LongParagraphMetrics {
  baseLen: number;
  oldNodeMutations: number;
  newNodeMutations: number;
  totalMutations: number;
}

declare const window: Window & {
  limea: DesktopApi;
  __orderProbe?: OrderProbeState;
  __longParagraphObserver?: {
    stop(): LongParagraphMetrics;
  };
};

function writeDelta(response: ServerResponse, text: string) {
  response.write(protocolStream('chat-completions', { chunks: [text], finish: false }));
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

async function prepareModel(page: Page, baseURL: string) {
  await waitForReady(page);
  await page.evaluate(async (url) => {
    const channel = (await window.limea.listModelServices())
      .flatMap((vendor) => vendor.channels)
      .find((entry) => entry.providerId === 'deepseek')!;
    await window.limea.saveModelSettings({
      name: '流式顺序回归',
      providerId: 'deepseek',
      protocol: 'chat-completions',
      defaultOfferingId: channel.defaultOfferingId,
      models: [{ offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } }],
      apiKey: 'local-streaming-order-test-only',
      baseURL: url,
    });
  }, baseURL);
  await page.reload();
  await waitForReady(page);
  await page.waitForFunction(
    () => document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
  );
}

/** 安装单样本逐帧采样器：追踪本次样本“终”字之后的所有文字、独立对象与装饰。 */
function startSampleProbe({
  sampleId,
  baselineUnitCount,
  check,
}: {
  sampleId: string;
  baselineUnitCount: number;
  check: StreamingOrderSample['check'];
}) {
  const probe: OrderProbeState = { id: sampleId, frames: [], stopped: false };
  window.__orderProbe = probe;

  const parseAlpha = (color: string): number => {
    if (!color || color === 'transparent') return 0;
    const slash = /\/\s*([\d.]+)\)$/.exec(color);
    if (slash) return Number(slash[1]);
    const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(color);
    if (rgba) return Number(rgba[1]);
    return 1;
  };

  const effectiveOpacity = (el: Element, stop: Element): number => {
    let product = 1;
    for (let node: Element | null = el; node && node !== stop; node = node.parentElement) {
      product *= Number(getComputedStyle(node).opacity);
    }
    return product;
  };

  const getActiveContent = (): HTMLElement | null => {
    const all = document.querySelectorAll<HTMLElement>('.chat-assistant-content');
    return all.length ? all[all.length - 1]! : null;
  };

  const isAfter = (anchor: Element, candidate: Element): boolean =>
    Boolean(anchor.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING);

  let steadyCodeBgAlpha: number | undefined;
  let steadyQuoteBorderAlpha: number | undefined;
  let steadyTableOuterAlpha: number | undefined;
  let steadyTableCellAlpha: number | undefined;
  let steadyMarkerAlpha: number | undefined;

  const sample = () => {
    if (window.__orderProbe !== probe || probe.stopped) return;
    const content = getActiveContent();
    if (content) {
      const units = Array.from(content.querySelectorAll<HTMLElement>('[data-u="c"], [data-u="o"]'));
      const sampleUnits = units.slice(baselineUnitCount);
      const endIndex = sampleUnits.findIndex(
        (el) => el.getAttribute('data-u') === 'c' && el.textContent?.trim() === '终',
      );
      if (endIndex >= 0) {
        const endEl = sampleUnits[endIndex]!;
        const endOpacity = effectiveOpacity(endEl, content);
        const afterSamples: { label: string; value: number }[] = [];

        // 1. 所有排在“终”之后的字元与独立展示对象（代码块/公式/分隔线/图片/文件引用）
        for (let i = endIndex + 1; i < sampleUnits.length; i += 1) {
          const el = sampleUnits[i]!;
          const kind =
            el.getAttribute('data-u') === 'o'
              ? (el.getAttribute('data-ok') ?? 'obj')
              : (el.textContent ?? '');
          afterSamples.push({ label: kind, value: effectiveOpacity(el, content) });
        }

        // 2. 装饰元素透明度检查（均归一化到各自主题稳态 alpha）
        for (const code of content.querySelectorAll<HTMLElement>('code.chat-inline-code')) {
          if (!isAfter(endEl, code)) continue;
          if (steadyCodeBgAlpha === undefined) {
            const ref = document.createElement('code');
            ref.className = 'chat-inline-code';
            content.append(ref);
            steadyCodeBgAlpha = Math.max(0.01, parseAlpha(getComputedStyle(ref).backgroundColor));
            ref.remove();
          }
          const bgRatio = Math.min(
            1,
            parseAlpha(getComputedStyle(code).backgroundColor) / steadyCodeBgAlpha,
          );
          afterSamples.push({
            label: 'deco:inline-code',
            value: effectiveOpacity(code, content) * bgRatio,
          });
        }

        for (const linkDeco of content.querySelectorAll<HTMLElement>(
          '.chat-link-decoration[data-limea-deco="link"]',
        )) {
          if (!isAfter(endEl, linkDeco)) continue;
          afterSamples.push({
            label: 'deco:link',
            value: effectiveOpacity(linkDeco, content),
          });
        }

        if (check === 'list-marker') {
          for (const li of content.querySelectorAll<HTMLElement>('li[data-limea-deco="li"]')) {
            if (!isAfter(endEl, li)) continue;
            if (steadyMarkerAlpha === undefined) {
              const ul = document.createElement('ul');
              const refLi = document.createElement('li');
              ul.append(refLi);
              content.append(ul);
              steadyMarkerAlpha = Math.max(
                0.01,
                parseAlpha(getComputedStyle(refLi, '::marker').color),
              );
              ul.remove();
            }
            const markerColor = getComputedStyle(li, '::marker').color;
            afterSamples.push({
              label: 'deco:li-marker',
              value:
                effectiveOpacity(li, content) *
                Math.min(1, parseAlpha(markerColor) / steadyMarkerAlpha),
            });
          }
        }

        if (check === 'blockquote-border') {
          for (const quote of content.querySelectorAll<HTMLElement>(
            'blockquote[data-limea-deco="blockquote"]',
          )) {
            if (!isAfter(endEl, quote)) continue;
            if (steadyQuoteBorderAlpha === undefined) {
              const refQuote = document.createElement('blockquote');
              content.append(refQuote);
              steadyQuoteBorderAlpha = Math.max(
                0.01,
                parseAlpha(getComputedStyle(refQuote).borderLeftColor),
              );
              refQuote.remove();
            }
            const borderColor = getComputedStyle(quote).borderLeftColor;
            afterSamples.push({
              label: 'deco:blockquote',
              value:
                effectiveOpacity(quote, content) *
                Math.min(1, parseAlpha(borderColor) / steadyQuoteBorderAlpha),
            });
          }
        }

        if (check === 'table-border') {
          for (const table of content.querySelectorAll<HTMLElement>(
            'table[data-limea-deco="table"]',
          )) {
            if (!isAfter(endEl, table)) continue;
            if (steadyTableOuterAlpha === undefined || steadyTableCellAlpha === undefined) {
              const refWrapper = document.createElement('div');
              refWrapper.setAttribute('data-streamdown', 'table-wrapper');
              const refBox = document.createElement('div');
              const refTable = document.createElement('table');
              const refTr = document.createElement('tr');
              const refTh = document.createElement('th');
              refTr.append(refTh);
              refTable.append(refTr);
              refBox.append(refTable);
              refWrapper.append(document.createElement('div'), refBox);
              content.append(refWrapper);
              steadyTableOuterAlpha = Math.max(
                0.01,
                parseAlpha(getComputedStyle(refBox).borderTopColor),
              );
              steadyTableCellAlpha = Math.max(
                0.01,
                parseAlpha(getComputedStyle(refTh).borderBottomColor),
              );
              refWrapper.remove();
            }
            const wrapper = table.closest('[data-streamdown="table-wrapper"]');
            const outerBox = wrapper?.lastElementChild;
            if (outerBox) {
              const borderColor = getComputedStyle(outerBox).borderTopColor;
              afterSamples.push({
                label: 'deco:table-border',
                value:
                  effectiveOpacity(outerBox, content) *
                  Math.min(1, parseAlpha(borderColor) / steadyTableOuterAlpha),
              });
            }
            const firstCell = table.querySelector('th, td');
            if (firstCell) {
              const cellBorder = getComputedStyle(firstCell).borderBottomColor;
              afterSamples.push({
                label: 'deco:table-cell',
                value:
                  effectiveOpacity(firstCell, content) *
                  Math.min(1, parseAlpha(cellBorder) / steadyTableCellAlpha),
              });
            }
          }
        }

        if (afterSamples.length > 0) {
          let maxVal = -1;
          let minVal = 2;
          let worstLabel = '';
          for (const item of afterSamples) {
            if (item.value > maxVal) {
              maxVal = item.value;
              worstLabel = item.label;
            }
            if (item.value < minVal) minVal = item.value;
          }
          probe.frames.push({
            endOpacity,
            maxAfterOpacity: maxVal,
            minAfterOpacity: minVal,
            afterCount: afterSamples.length,
            worstAfterLabel: worstLabel,
          });
        }
      }
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}

test(
  '主聊天流式 Markdown 显示顺序（31 样本）与长段落 O(delta) 更新',
  { timeout: 300_000 },
  async (t) => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-streaming-order-'));
    let pendingResponse: PromiseWithResolvers<ServerResponse> | null = null;
    const server = createServer(async (request, response) => {
      await Array.fromAsync(request);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      pendingResponse?.resolve(response);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const nextStream = async (page: Page, prompt: string): Promise<ServerResponse> => {
      pendingResponse = Promise.withResolvers<ServerResponse>();
      await page.locator('.cy-composer textarea').fill(prompt);
      await page.locator('.cy-composer textarea').press('Enter');
      return pendingResponse.promise;
    };

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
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
      page.setDefaultTimeout(15_000);
      await prepareModel(page, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      await page.emulateMedia({ reducedMotion: 'no-preference' });

      // ---- 第一部分：31 组审计样本（将未闭合图片样本放到本轮最后，避免吞并后续文本） ----
      const orderedSamples = [
        ...STREAMING_ORDER_SAMPLES.filter((sample) => sample.id !== 'unfinished-image'),
        ...STREAMING_ORDER_SAMPLES.filter((sample) => sample.id === 'unfinished-image'),
      ];
      assert.equal(orderedSamples.length, 31);

      let completedAssistantTurns = 0;
      const waitForTurnCompleted = async () => {
        completedAssistantTurns += 1;
        await page.waitForFunction(
          (expected) =>
            document.querySelectorAll(
              '.chat-message-row[data-role="assistant"] .chat-message-actions',
            ).length >= expected,
          completedAssistantTurns,
        );
      };

      const turn1 = await nextStream(page, '回放全部 31 组流式显示顺序样本');

      for (const sample of orderedSamples) {
        await t.test(`${sample.num} [${sample.group}] ${sample.id} (${sample.title})`, async () => {
          // 先发送一个独立分隔段落并等待其淡入完毕，避免相邻列表或块级语法互相合并。
          const sepMarker = `分隔标记${sample.num}完`;
          writeDelta(turn1, `\n\n${sepMarker}`);
          await page.waitForFunction((marker) => {
            const contents = document.querySelectorAll<HTMLElement>('.chat-assistant-content');
            const latest = contents[contents.length - 1];
            if (!latest || !latest.textContent?.includes(marker)) return false;
            const units = latest.querySelectorAll<HTMLElement>('[data-u="c"], [data-u="o"]');
            const last = units[units.length - 1];
            return Boolean(last && Number(getComputedStyle(last).opacity) >= 0.99);
          }, sepMarker);

          const baselineUnitCount = await page.evaluate(() => {
            const contents = document.querySelectorAll<HTMLElement>('.chat-assistant-content');
            const latest = contents[contents.length - 1];
            return latest ? latest.querySelectorAll('[data-u="c"], [data-u="o"]').length : 0;
          });

          await page.evaluate(startSampleProbe, {
            sampleId: sample.id,
            baselineUnitCount,
            check: sample.check,
          });

          writeDelta(turn1, sample.chunks[0]!);
          for (let i = 1; i < sample.chunks.length; i += 1) {
            await page.evaluate(
              () =>
                new Promise<void>((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(() => done())),
                ),
            );
            writeDelta(turn1, sample.chunks[i]!);
          }

          await page.waitForFunction(() => {
            const last = window.__orderProbe?.frames.at(-1);
            return Boolean(last && last.endOpacity >= 0.99 && last.minAfterOpacity >= 0.99);
          });

          const frames = await page.evaluate(() => {
            if (window.__orderProbe) window.__orderProbe.stopped = true;
            return window.__orderProbe?.frames ?? [];
          });

          assert.ok(frames.length > 0, `${sample.id}: 应采集到逐帧样本`);
          assert.ok(
            frames.some((frame) => frame.endOpacity < 0.05),
            `${sample.id}: 应采到“终”字尚未淡入的等待帧`,
          );
          assert.ok(
            frames.some(
              (frame) =>
                (frame.endOpacity > 0.05 && frame.endOpacity < 0.95) ||
                (frame.maxAfterOpacity > 0.05 && frame.maxAfterOpacity < 0.95),
            ),
            `${sample.id}: 应采到真实淡入过渡帧（防止关闭动画误通过）`,
          );

          const violation = frames.find(
            (frame) => frame.endOpacity < 0.05 && frame.maxAfterOpacity > 0.5,
          );
          assert.equal(
            violation,
            undefined,
            `${sample.id}: 前文“终”仍不可见 (<0.05) 时，后文/装饰提前显现 (>0.50): ${JSON.stringify(violation)}`,
          );

          const lastFrame = frames.at(-1)!;
          assert.ok(
            lastFrame.endOpacity >= 0.99 && lastFrame.minAfterOpacity >= 0.99,
            `${sample.id}: 最终帧所有内容应完全可见`,
          );
        });
      }

      turn1.end(protocolStream('chat-completions', { chunks: [] }));
      await waitForTurnCompleted();

      // ---- 第二部分：第三阶段长段落 O(delta) 实测（1250 字与 2500 字） ----
      const measureLongParagraph = async (baseLen: number): Promise<LongParagraphMetrics> => {
        const stream = await nextStream(page, `长段落更新测量 ${baseLen}`);
        const baseText = '长段测字序。'.repeat(Math.ceil(baseLen / 6)).slice(0, baseLen);
        writeDelta(stream, baseText);

        // 等待整段全部淡入并清理临时动画属性（预热完成）。
        await page.waitForFunction((expectedLen) => {
          const contents = document.querySelectorAll<HTMLElement>('.chat-assistant-content');
          const latest = contents[contents.length - 1];
          if (!latest) return false;
          const chars = latest.querySelectorAll<HTMLElement>('[data-u="c"]');
          if (chars.length < expectedLen) return false;
          const pending = latest.querySelector('[data-limea-anim="pending"]');
          return !pending;
        }, baseLen);

        await page.evaluate((expectedBaseLen) => {
          const contents = document.querySelectorAll<HTMLElement>('.chat-assistant-content');
          const latest = contents[contents.length - 1]!;
          const oldNodes = new Set<Node>(latest.querySelectorAll('[data-u="c"]'));
          let oldNodeMutations = 0;
          let newNodeMutations = 0;
          let totalMutations = 0;
          const observer = new MutationObserver((records) => {
            for (const record of records) {
              totalMutations += 1;
              if (oldNodes.has(record.target)) oldNodeMutations += 1;
              else newNodeMutations += 1;
            }
          });
          observer.observe(latest, {
            attributes: true,
            attributeFilter: ['style', 'data-limea-anim', 'data-sd-animate'],
            subtree: true,
          });
          window.__longParagraphObserver = {
            stop() {
              observer.disconnect();
              return {
                baseLen: expectedBaseLen,
                oldNodeMutations,
                newNodeMutations,
                totalMutations,
              };
            },
          };
        }, baseLen);

        for (let i = 0; i < 10; i += 1) {
          writeDelta(stream, '追加五字片');
          await new Promise((done) => setTimeout(done, 60));
        }

        const metrics = await page.evaluate(() => window.__longParagraphObserver!.stop());

        // 验证结束切换：取消排期后立即可见，且不残留透明或 inert 节点；主动上翻后收尾不被拉回底部。
        const scrolledTopBeforeEnd = await page.evaluate(() => {
          const scroller = document.querySelector<HTMLElement>('.chat-scroll');
          if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 40) return null;
          scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
          scroller.scrollTop = Math.max(0, scroller.scrollTop - 160);
          return scroller.scrollTop;
        });
        stream.end(protocolStream('chat-completions', { chunks: [] }));
        await waitForTurnCompleted();
        const postEnd = await page.evaluate(() => {
          const contents = document.querySelectorAll<HTMLElement>('.chat-assistant-content');
          const latest = contents[contents.length - 1]!;
          const scroller = document.querySelector<HTMLElement>('.chat-scroll');
          return {
            pendingAnim: latest.querySelectorAll('[data-limea-anim], [data-limea-deco-anim]')
              .length,
            hidden: latest.querySelectorAll('[data-limea-hidden]').length,
            inert: latest.querySelectorAll('[inert]').length,
            atBottom: scroller
              ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2
              : true,
          };
        });
        assert.deepEqual(
          { pendingAnim: postEnd.pendingAnim, hidden: postEnd.hidden, inert: postEnd.inert },
          { pendingAnim: 0, hidden: 0, inert: 0 },
        );
        if (scrolledTopBeforeEnd !== null) {
          assert.equal(postEnd.atBottom, false, '主动上翻后，流式收尾不应把滚动条强行拉回底部');
        }
        return metrics;
      };

      await t.test('长段落 1250 字与 2500 字稳定后追加 10 次：旧字零重写', async () => {
        const m1250 = await measureLongParagraph(1250);
        const m2500 = await measureLongParagraph(2500);
        console.log('Phase 3 long-paragraph metrics:', JSON.stringify({ m1250, m2500 }));
        assert.equal(m1250.oldNodeMutations, 0, `1250 字旧字不应被重写: ${JSON.stringify(m1250)}`);
        assert.equal(m2500.oldNodeMutations, 0, `2500 字旧字不应被重写: ${JSON.stringify(m2500)}`);
        assert.ok(m1250.newNodeMutations > 0, '应观测到新追加字元的动画写入');
      });

      // ---- 第三部分：减少动态效果下直接可见 ----
      await t.test('减少动态效果时正文与装饰首帧直接可见', async () => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const stream = await nextStream(page, '减少动态效果测试');
        writeDelta(
          stream,
          '前文测试。终 `code` [链接](https://example.invalid)\n\n> 引用\n\n- 列表项',
        );
        await page.waitForFunction(() => {
          const contents = document.querySelectorAll<HTMLElement>('.chat-assistant-content');
          const latest = contents[contents.length - 1];
          return Boolean(latest?.textContent?.includes('列表项'));
        });
        const reducedCheck = await page.evaluate(() => {
          const contents = document.querySelectorAll<HTMLElement>('.chat-assistant-content');
          const latest = contents[contents.length - 1]!;
          const units = Array.from(
            latest.querySelectorAll<HTMLElement>('[data-u="c"], [data-u="o"]'),
          );
          const minOpacity = units.reduce(
            (min, el) => Math.min(min, Number(getComputedStyle(el).opacity)),
            1,
          );
          return {
            minOpacity,
            hidden: latest.querySelectorAll('[data-limea-hidden]').length,
            inert: latest.querySelectorAll('[inert]').length,
          };
        });
        assert.deepEqual(reducedCheck, { minOpacity: 1, hidden: 0, inert: 0 });
        stream.end(protocolStream('chat-completions', { chunks: [] }));
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      await application?.close();
      assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
      assert.ok(basename(profile).startsWith('limea-streaming-order-'));
      await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);
