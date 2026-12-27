import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import type { ElectronApplication, Page } from 'playwright';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

/**
 * 接龙模式的端到端：4 人 4 条链同时推进，用户每一轮都有一棒（两画两猜，其中一次猜超时代答），
 * 角色按词作画、看画猜词、给画投票；走查放完出结算，中途关窗重开能接着放。
 */

declare const window: Window & { limea: DesktopApi };

const electronPath: string = createRequire(import.meta.url)('electron');
const shots = process.env.LIMEA_DRAW_CHAIN_SHOTS;

const STROKES = [
  { type: 'ellipse', x: 260, y: 200, w: 280, h: 220, color: '#2b2722', size: 6, fill: '#ffe2b8' },
  { type: 'path', points: [290, 260, 320, 150, 370, 215], color: '#2b2722', size: 6 },
  { type: 'path', points: [430, 215, 480, 150, 510, 260], color: '#2b2722', size: 6 },
  { type: 'ellipse', x: 340, y: 290, w: 24, h: 30, color: '#2b2722', size: 4, fill: '#2b2722' },
];

/** 假模型：按词作画、看画猜词、给画点赞。记录每类调用，供断言检查。 */
function fakeModel() {
  const state = { calls: [] as string[], prompts: [] as string[] };
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(Buffer.from(chunk));
    const body = Buffer.concat(parts).toString('utf8');
    let reply: unknown = { silent: true };
    if (body.includes('这一棒你来画')) {
      state.calls.push('draw');
      state.prompts.push(body);
      reply = { strokes: STROKES, say: '我试试' };
    } else if (body.includes('这一棒你来猜')) {
      state.calls.push('guess');
      state.prompts.push(body);
      reply = { guess: '长颈鹿', say: '看着像' };
    } else if (body.includes('现在大家一起回看')) {
      state.calls.push('vote');
      state.prompts.push(body);
      reply = { like: true, say: '这幅有灵魂' };
    } else state.calls.push('chat');
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(protocolStream('chat-completions', { chunks: [JSON.stringify(reply)] }));
  });
  return { server, state };
}

async function openGameCenter(app: ElectronApplication, main: Page): Promise<Page> {
  const opened = app.waitForEvent('window');
  await main.locator('.workspace-root:visible .sidebar-game-center').click();
  const page = await opened;
  await page.waitForSelector('.game-tile');
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (/游戏|Game/.test(window.getTitle())) window.setSize(1440, 900);
  });
  return page;
}

async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** 在画板上画一圈。 */
async function scribble(game: Page) {
  const editor = game.locator('.dg-sketch .dg-editor');
  await editor.waitFor();
  const box = await editor.boundingBox();
  assert.ok(box);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await game.mouse.move(cx + 100, cy);
  await game.mouse.down();
  for (let step = 0; step <= 36; step += 1) {
    const angle = (step / 36) * Math.PI * 2;
    await game.mouse.move(cx + Math.cos(angle) * 100, cy + Math.sin(angle) * 75);
  }
  await game.mouse.up();
  await game.waitForTimeout(1800);
}

test(
  '你画我猜接龙：用户画一棒猜一棒，角色按词作画和看画猜词，走查放完出结算',
  { timeout: 300_000 },
  async () => {
    if (shots) await mkdir(shots, { recursive: true });
    const directory = await mkdtemp(join(tmpdir(), 'limea-draw-chain-'));
    const { server, state } = fakeModel();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    const baseURL = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/v1`;
    let app: ElectronApplication | undefined;
    try {
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(process.env))
        if (value !== undefined) env[key] = value;
      Object.assign(env, {
        LIMEA_USER_DATA_DIR: directory,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
      });
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      if (process.env.LIMEA_DRAW_CHAIN_RENDERER_URL)
        env.ELECTRON_RENDERER_URL = process.env.LIMEA_DRAW_CHAIN_RENDERER_URL;
      app = await electron.launch({ executablePath: electronPath, args: [resolve('.')], env });
      const main = await app.firstWindow();
      await main.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');
      await main.evaluate(
        async ({ url }) => {
          const api = window.limea;
          const channel = (await api.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((item) => item.providerId === 'deepseek');
          const offeringId = channel?.models.find(
            (model) => model.apiModelId === 'deepseek-flash',
          )?.offeringId;
          if (!channel || !offeringId) throw new Error('没有支持看图的模型渠道');
          await api.saveModelSettings({
            name: '接龙测试',
            makeActive: true,
            providerId: channel.providerId,
            protocol: 'chat-completions',
            defaultOfferingId: offeringId,
            models: [
              {
                offeringId,
                settings: { maxOutputTokens: 2048 },
                metadata: { input: { image: true } },
              },
            ],
            apiKey: 'draw-chain-local-test',
            baseURL: url,
          });
          for (const name of ['小葵', '阿杰', '米拉'])
            await api.characterLibrary({ type: 'create', name });
          const profile = await api.getUserProfile();
          await api.saveUserProfile({ ...profile, nickname: '阿柠' });
        },
        { url: baseURL },
      );

      let game = await openGameCenter(app, main);
      const pageErrors: string[] = [];
      game.on('pageerror', (error) => pageErrors.push(String(error)));
      await game.locator('.game-tile[data-game-id="draw-guess"]').click();
      await game.waitForSelector('.dg-roster-list button[aria-pressed="true"]');

      // 请三位角色都入座，凑成 4 人局。
      for (const button of await game.locator('.dg-roster-list button[aria-pressed="false"]').all())
        await button.click();
      // 切到接龙模式：轮数由人数决定，“每人画几次”这一行不再显示。
      await game.locator('.dg-segmented-2 button', { hasText: '接龙' }).first().click();
      await game.waitForSelector('#dg-draws-label', { state: 'detached' });
      await shot(game, '1-lobby-chain');
      await game.waitForFunction(
        () => !document.querySelector('.dg-setup .dg-primary')?.hasAttribute('disabled'),
      );
      await game.locator('.dg-setup .dg-primary').click();

      // 第 0 轮：用户选自己的词，画一圈，交出去。
      await game.waitForSelector('.dg-choose', { timeout: 60_000 });
      assert.equal(await game.locator('.dg-chain-track li').count(), 4, '4 个人这一轮都有一棒');
      const origin = await game.locator('.dg-choose-list button strong').first().textContent();
      assert.ok(origin);
      await shot(game, '2-choose');
      await game.locator('.dg-choose-list button').first().click();
      const drawing = game.locator('.dg-sketch[data-layout="full"]');
      await drawing.waitFor({ timeout: 30_000 });
      assert.equal(
        await game.locator('.dg-sketch-note strong').textContent(),
        origin,
        '画的那一棒显示要画的词',
      );
      await scribble(game);
      await shot(game, '3-my-drawing');
      // 画板工具：换一个颜色和粗细再画一笔，清空后撤销，画仍然在。
      await game.locator('.dg-sketch-swatch[title="#e5484d"]').click();
      await game.locator('.dg-sketch-width').last().click();
      await scribble(game);
      await game.locator('.dg-sketch-clear').click();
      await game.waitForSelector('.dg-sketch-clear:disabled');
      await game.locator('.dg-sketch-history button').first().click();
      await game.waitForSelector('.dg-sketch-clear:not(:disabled)');
      // 提交要等后台保存并回传新一棒，避免把还在显示的画板当作下一棒。
      const submitDrawing = async () => {
        await drawing.locator('.dg-sketch-submit').click();
        await drawing.waitFor({ state: 'detached' });
      };
      await submitDrawing();

      // 之后一直走到走查：每一轮用户都有一棒。第一次猜故意不写，等它超时代答。
      let guessedOnce = false;
      let timedOut = false;
      let drawings = 1;
      let guesses = 0;
      let lastKey = '';
      // 按时间而不是次数限制：模型慢时一轮要等很久。
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        if (await game.locator('.dg-chain-reveal').isVisible()) break;
        const guessing = game.locator('.dg-chain-guess');
        if (await guessing.isVisible()) {
          // 猜的那一棒只给画，不给任何词。
          await game.waitForSelector('.dg-chain-guess .dg-canvas-frame canvas');
          assert.equal(
            await game.locator('.dg-chain-guess .dg-chain-word strong').count(),
            0,
            '猜的那一棒不显示任何词',
          );
          const key = `g${await game.locator('.dg-chain-head .dg-eyebrow').first().textContent()}`;
          if (key === lastKey) {
            await game.waitForTimeout(500);
            continue;
          }
          lastKey = key;
          guesses += 1;
          if (!timedOut) {
            timedOut = true;
            await shot(game, '4-my-guess');
            // 不写，等 20 秒的时限过去，系统代答。
            await game.waitForSelector('.dg-chain-guess', { state: 'detached', timeout: 40_000 });
            continue;
          }
          guessedOnce = true;
          await game.locator('.dg-chain-input input').fill('我猜是河马');
          await game.locator('.dg-chain-input button').click();
          await guessing.waitFor({ state: 'detached' });
          continue;
        }
        if (await drawing.isVisible()) {
          const key = `d${await game.locator('.dg-sketch-clock span').first().textContent()}`;
          if (key === lastKey) {
            await game.waitForTimeout(500);
            continue;
          }
          lastKey = key;
          drawings += 1;
          if (drawings === 2) await shot(game, '4b-relay-drawing');
          await scribble(game);
          await submitDrawing();
          continue;
        }
        await game.waitForTimeout(700);
      }
      assert.ok(guessedOnce && timedOut, '用户猜过一棒，另一棒超时代答');
      assert.equal(drawings, 2, '4 人局用户画两棒');
      assert.equal(guesses, 2, '4 人局用户猜两棒');

      // 走查：进度由后台记着，关窗重开能接着放。
      await game.waitForSelector('.dg-chain-reveal', { timeout: 90_000 });
      await game.waitForSelector('.dg-chain-reveal-word', { timeout: 30_000 });
      await shot(game, '5-reveal-origin');
      const revealAt = async () =>
        Number(await game.locator('.dg-chain-reveal').getAttribute('data-reveal-at'));
      await game.waitForFunction(
        () =>
          Number(document.querySelector('.dg-chain-reveal')?.getAttribute('data-reveal-at') ?? 0) >=
          2,
        null,
        { timeout: 30_000 },
      );
      const before = await revealAt();
      const closed = game.waitForEvent('close');
      await game.evaluate(() => window.close());
      await closed;
      game = await openGameCenter(app, main);
      await game.locator('.gc-continue').click();
      await game.waitForSelector('.dg-chain-reveal', { timeout: 30_000 });
      assert.ok((await revealAt()) >= before, '重开后走查从原来的进度接着放');
      // 继续后要恢复成进行中，走查才会自动往下走。
      if (await game.locator('.dg-paused-overlay').isVisible())
        await game.locator('.dg-paused-overlay .dg-primary').click();
      await shot(game, '6-reveal-resumed');
      // 画放完后，角色的点评以弹幕气泡飘过画面：头像在前，话在后。
      const bubble = game.locator('.dg-danmaku-item').first();
      await bubble.waitFor({ timeout: 90_000 });
      assert.equal(await bubble.locator('.dg-avatar').count(), 1, '弹幕前面是头像');
      assert.match((await bubble.textContent()) ?? '', /这幅有灵魂/);
      await game.waitForTimeout(2600);
      await shot(game, '6-danmaku');
      // 猜的一棒不换页：画还在，右上角先出前奏，再弹出答案。
      const badge = game.locator('.dg-chain-answer');
      await badge.waitFor({ timeout: 90_000 });
      assert.equal(await badge.getAttribute('data-open'), null, '先是前奏，答案还没出来');
      assert.equal(
        await game.locator('.dg-chain-reveal-stage .dg-canvas-frame').count(),
        1,
        '揭晓时上一棒的画还在',
      );
      await shot(game, '6a-answer-suspense');
      await game.waitForSelector('.dg-chain-answer[data-open="true"]', { timeout: 5_000 });
      await game.waitForTimeout(700);
      await shot(game, '6b-answer-open');
      assert.ok((await game.locator('.dg-chain-answer-word').textContent())?.trim());

      // 点一个赞，再跳到结果。
      const like = game.locator('.dg-like').first();
      if (await like.isVisible().catch(() => false)) {
        await like.click();
        await game.waitForSelector('.dg-like[data-liked="true"]');
      }
      await game.locator('.dg-chain-reveal-actions button', { hasText: '直接看结果' }).click();
      await game.waitForSelector('.dg-results-list', { timeout: 30_000 });
      await game.waitForTimeout(600);
      await shot(game, '7-results');
      const totals = await game.locator('.dg-results-list strong').allTextContents();
      assert.equal(totals.length, 4, '四位玩家都列在结算里');

      assert.ok(state.calls.includes('draw'), '角色按词作画');
      assert.ok(state.calls.includes('guess'), '角色看画猜词');
      assert.ok(state.calls.includes('vote'), '角色给画投票');
      for (const prompt of state.prompts) {
        if (!prompt.includes('这一棒你来猜') && !prompt.includes('现在大家一起回看')) continue;
        assert.ok(
          !prompt.includes(origin) && !prompt.includes('我猜是河马'),
          '猜词和投票的提示词里不含任何词',
        );
      }
      assert.deepEqual(pageErrors, [], '游戏窗口没有未捕获的错误');
    } finally {
      await app?.close();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
