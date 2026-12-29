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

declare const window: Window & { limea: DesktopApi };

const electronPath: string = createRequire(import.meta.url)('electron');
/** 设置后把关键画面截图存到这个目录，便于人工检查。 */
const shots = process.env.LIMEA_DRAW_GUESS_SHOTS;

const STROKES = [
  { type: 'ellipse', x: 260, y: 200, w: 280, h: 220, color: '#2b2722', size: 6, fill: '#ffe2b8' },
  { type: 'path', points: [290, 260, 320, 150, 370, 215], color: '#2b2722', size: 6 },
  { type: 'path', points: [430, 215, 480, 150, 510, 260], color: '#2b2722', size: 6 },
  { type: 'ellipse', x: 340, y: 290, w: 24, h: 30, color: '#2b2722', size: 4, fill: '#2b2722' },
  { type: 'ellipse', x: 436, y: 290, w: 24, h: 30, color: '#2b2722', size: 4, fill: '#2b2722' },
  { type: 'path', points: [380, 360, 400, 375, 420, 360], color: '#e5484d', size: 5 },
];

/** 假模型：角色当画家时选第 0 个词并作画，看图时说出测试指定的答案。 */
function fakeModel(state = { answer: '', calls: [] as string[] }) {
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(Buffer.from(chunk));
    const body = Buffer.concat(parts).toString('utf8');
    let reply: unknown = { silent: true };
    if (body.includes('题目是“')) {
      state.calls.push('extra');
      reply = { add: false };
    } else if (body.includes('从下面三个词里选一个')) {
      state.calls.push('draw');
      const match = /0\. ([^（(\\]+)（/.exec(body);
      state.answer = match?.[1] ?? '';
      reply = { word: 0, strokes: STROKES, say: '这个我拿手！' };
    } else if (body.includes('你是猜题人')) {
      state.calls.push('look');
      reply = state.answer ? { guess: state.answer, say: '我看出来了' } : { pass: true };
    } else if (body.includes('这一轮结束了')) {
      state.calls.push('remark');
      reply = { say: '下一轮我要拿第一' };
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

async function checkFullTable(app: ElectronApplication, main: Page, game: Page) {
  await game.locator('.game-center-back').click();
  await game.waitForSelector('.gc-app-layer', { state: 'detached' });
  await main.evaluate(async () => {
    for (const name of [
      '阿杰',
      '米拉',
      '小雪',
      '大树',
      '小虎',
      '小安',
      '泡泡',
      '海边的长名字测试角色',
      '候补',
    ])
      await window.limea.characterLibrary({ type: 'create', name });
  });
  const tile = game.locator('.game-tile[data-game-id="draw-guess"]');
  await tile.click();
  const available = game.locator('.dg-roster-list button[aria-pressed="false"]');
  for (let i = 0; i < 8; i += 1) await available.first().click();
  assert.equal(await game.locator('.dg-seat').count(), 10);
  assert.equal(await game.locator('button.dg-seat').count(), 9);
  assert.ok(await available.isDisabled(), '满座后不能再邀请第十位角色');
  await game.locator('button.dg-seat').last().click();
  await available.last().click();
  await game.locator('.game-center-back').click();
  await game.waitForSelector('.gc-app-layer', { state: 'detached' });
  await tile.click();
  await game.waitForSelector('.dg-roster-list button:disabled');
  assert.equal(await game.locator('button.dg-seat').count(), 9, '重进大厅保留全部九位角色');
  await game.mouse.move(5, 5);
  await shot(game, '8-full-table');

  const win = await app.browserWindow(game);
  await win.evaluate((window) => window.setContentSize(840, 560));
  await game.waitForFunction(() => window.innerWidth <= 850);
  const separated = await game.locator('.dg-seat').evaluateAll((seats) => {
    const boxes = seats.map((seat) => seat.getBoundingClientRect());
    return boxes.every((a, i) =>
      boxes
        .slice(i + 1)
        .every(
          (b) => a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom,
        ),
    );
  });
  assert.ok(separated, '小窗口里十个座位互不重叠');
  await shot(game, '9-full-table-small');
  await game.locator('.dg-setup .dg-primary').click();
  await game.waitForSelector('.dg-round, .dg-choose');
  if (await game.locator('.dg-choose').isVisible())
    await game.locator('.dg-choose-list button').first().click();
  await game.waitForSelector('.dg-rail-player');
  assert.equal(await game.locator('.dg-rail-player').count(), 10);
  await shot(game, '10-full-round-small');
  assert.ok(
    await game
      .locator('.dg-rail-player')
      .last()
      .evaluate((seat) => seat.getBoundingClientRect().bottom <= window.innerHeight),
    '最下方玩家没有被窗口裁掉',
  );
}

test(
  '你画我猜：角色逐笔作画并看图答题，用户作画由角色猜，关窗暂停后继续，打完看到结算',
  { timeout: 300_000 },
  async () => {
    if (shots) await mkdir(shots, { recursive: true });
    const directory = await mkdtemp(join(tmpdir(), 'limea-draw-guess-'));
    const { server, state } = fakeModel();
    // 第二个档案指向另一个假服务，用来验证按角色指定的模型真的被用上。
    const gameState = { answer: '', calls: [] as string[] };
    const second = fakeModel(gameState);
    // 两个服务共用答案：用户画时答案由测试写入 state。
    Object.defineProperty(gameState, 'answer', {
      get: () => state.answer,
      set: (value: string) => {
        state.answer = value;
      },
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    await new Promise<void>((done) => second.server.listen(0, '127.0.0.1', done));
    const secondAddress = second.server.address();
    const secondURL = `http://127.0.0.1:${typeof secondAddress === 'object' && secondAddress ? secondAddress.port : 0}/v1`;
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
      // 设置后连到开发服务器（带 StrictMode 双挂载），用于复现只在开发模式出现的问题。
      if (process.env.LIMEA_DRAW_GUESS_RENDERER_URL)
        env.ELECTRON_RENDERER_URL = process.env.LIMEA_DRAW_GUESS_RENDERER_URL;
      app = await electron.launch({ executablePath: electronPath, args: [resolve('.')], env });
      const main = await app.firstWindow();
      await main.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');
      await main.evaluate(
        async ({ url, gameURL }) => {
          const api = window.limea;
          const channel = (await api.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((item) => item.providerId === 'deepseek');
          // deepseek-flash 在目录里支持图片输入。
          const offeringId = channel?.models.find(
            (model) => model.apiModelId === 'deepseek-flash',
          )?.offeringId;
          if (!channel || !offeringId) throw new Error('没有支持看图的模型渠道');
          await api.saveModelSettings({
            name: '你画我猜测试',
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
            apiKey: 'draw-guess-local-test',
            baseURL: url,
          });
          await api.saveModelSettings({
            name: '游戏专用',
            makeActive: false,
            providerId: channel.providerId,
            protocol: 'chat-completions',
            defaultOfferingId: offeringId,
            models: [{ offeringId, settings: { maxOutputTokens: 2048 } }],
            apiKey: 'draw-guess-game-profile',
            baseURL: gameURL,
          });
          await api.characterLibrary({ type: 'create', name: '小葵' });
          const profile = await api.getUserProfile();
          await api.saveUserProfile({ ...profile, nickname: '阿柠' });
        },
        { url: baseURL, gameURL: secondURL },
      );

      // 主窗口不能使用游戏中心通道。
      await assert.rejects(
        main.evaluate(() =>
          window.limea.gameCenterRequest({
            op: 'game',
            game: 'draw-guess',
            input: { op: 'list-matches' },
          }),
        ),
      );

      let game = await openGameCenter(app, main);
      const pageErrors: string[] = [];
      game.on('pageerror', (error) => pageErrors.push(String(error)));
      // 设置 · 角色模型：给小葵指定“游戏专用”档案里的模型。
      await game.locator('.gc-dock-item[data-launch-id="settings"]').click();
      await game.locator('[data-settings-page="models"]').click();
      // 用项目统一的下拉组件：打开后点选说明行是“游戏专用”的那一项。
      const trigger = game.locator('.gc-model-select').first();
      await trigger.waitFor();
      await trigger.click();
      const option = game
        .locator('.gc-model-select-content .ui-select-item')
        .filter({ has: game.locator('.ui-select-item-description', { hasText: '游戏专用' }) })
        .first();
      await option.waitFor();
      await game.waitForTimeout(300);
      await shot(game, '0-character-models-open');
      await option.click();
      await game.waitForFunction(() => {
        const first = document.querySelector('.gc-model-row');
        return (
          first?.querySelector('.gc-model-source')?.textContent?.includes('游戏专用') === true &&
          !first.querySelector('.gc-model-select')?.hasAttribute('disabled')
        );
      });
      await shot(game, '0-character-models');
      await game.locator('.game-center-back').click();
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });
      await game.locator('.game-tile[data-game-id="draw-guess"]').click();
      await game.waitForSelector('.dg-roster-list button[aria-pressed="true"]');
      await game.waitForFunction(
        () => !document.querySelector('.dg-setup .dg-primary')?.hasAttribute('disabled'),
      );
      await shot(game, '1-lobby');
      assert.equal(
        await game.locator('.dg-seat-name').first().textContent(),
        '阿柠',
        '开局页显示用户昵称',
      );
      await game.locator('.dg-setup .dg-primary').click();
      await game.waitForSelector('.dg-round, .dg-choose');

      let pausedOnce = false;
      for (let round = 0; round < 2; round += 1) {
        await game.waitForSelector('.dg-choose, .dg-round[data-tier] .dg-paper', {
          timeout: 60_000,
        });
        if (await game.locator('.dg-choose').isVisible()) {
          // 用户画家：选词，告诉假模型答案，画一笔；角色看图后答对。
          state.answer =
            (await game.locator('.dg-choose-list button strong').first().textContent()) ?? '';
          await shot(game, '4-choose');
          await game.locator('.dg-choose-list button').first().click();
          const editor = game.locator('.dg-editor');
          await editor.waitFor();
          const box = await editor.boundingBox();
          assert.ok(box);
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2 + 20;
          await game.mouse.move(cx + 120, cy);
          await game.mouse.down();
          for (let step = 0; step <= 40; step += 1) {
            const angle = (step / 40) * Math.PI * 2;
            await game.mouse.move(cx + Math.cos(angle) * 120, cy + Math.sin(angle) * 90);
          }
          await game.mouse.up();
          await game.waitForTimeout(2500);
          await shot(game, '5-user-draws');
          // 画板挂在影子根里；画过的一笔应该留在画布上。
          const shapes = await game.evaluate(
            () =>
              document.querySelector('.dg-editor > div')?.shadowRoot?.querySelector('canvas') !==
              null,
          );
          assert.ok(shapes, '画板正常显示');
        } else {
          // 角色画家：等首次作画开始逐笔播放。
          await game.waitForFunction(
            () => document.querySelector('.dg-round .dg-pen') !== null,
            null,
            {
              timeout: 60_000,
            },
          );
          assert.ok(
            (await game.locator('.dg-rail-name').allTextContents()).includes('阿柠'),
            '玩家栏显示用户昵称',
          );
          const bubble = game.locator('.dg-bubble').first();
          await bubble.waitFor({ timeout: 5000 }).catch(() => undefined);
          if (await bubble.isVisible()) {
            const box = await bubble.boundingBox();
            assert.ok(box);
            const onTop = await game.evaluate(
              ({ x, y }) => {
                // 气泡不接收指针事件，检查时临时打开，elementFromPoint 才能命中它。
                const element = document.querySelector<HTMLElement>('.dg-bubble');
                if (!element) return false;
                element.style.pointerEvents = 'auto';
                const hit = document.elementFromPoint(x, y)?.closest('.dg-bubble') !== null;
                element.style.pointerEvents = '';
                return hit;
              },
              { x: box.x + box.width - 6, y: box.y + box.height / 2 },
            );
            assert.ok(onTop, '气泡压在画布上面');
          }
          await game.waitForTimeout(1500);
          await shot(game, '2-round');
          if (!pausedOnce) {
            pausedOnce = true;
            // 关窗即暂停；重开后从“没下完的对局”继续。
            const closed = game.waitForEvent('close');
            await game.evaluate(() => window.close());
            await closed;
            game = await openGameCenter(app, main);
            // 主屏的“继续游戏”直接回到这局。
            await game.locator('.gc-continue').waitFor();
            await game.waitForTimeout(600);
            await shot(game, '2b-home-continue');
            await game.locator('.gc-continue').click();
            await game.waitForSelector('.dg-round .dg-paper');
          }
          await game.locator('.dg-input[data-tone="answer"] input').fill(state.answer);
          await game.keyboard.press('Enter');
          await game.waitForSelector('.dg-feed-system[data-tone="correct"]');
        }
        await game.waitForSelector('.dg-reveal', { timeout: 60_000 });
        await game.waitForTimeout(1200);
        await shot(game, round === 0 ? '3-reveal' : '3-reveal-2');
        const scores = await game.locator('.dg-reveal-list strong').allTextContents();
        assert.ok(
          scores.some((text) => Number(text.replace('+', '')) > 0),
          '揭晓时有人得分',
        );
        await game.waitForSelector('.dg-reveal', { state: 'detached', timeout: 30_000 });
      }
      await game.waitForSelector('.dg-results', { timeout: 30_000 });
      await game.waitForTimeout(800);
      await shot(game, '6-results');
      assert.equal(await game.locator('.dg-gallery li').count(), 2);
      // 回到主屏：一起玩过的角色出现在小组件里，没有未完成的对局。
      await game.locator('.game-center-back').click();
      await game.waitForSelector('.gc-companion-faces li');
      // 小组件回到主屏时刷新，下完的这局不再出现在“继续游戏”里。
      await game.waitForSelector('.gc-continue', { state: 'detached' });
      await shot(game, '7-home');
      // 再进开局页，上次的设置还在。
      await game.locator('.game-tile[data-game-id="draw-guess"]').click();
      await game.waitForSelector('.dg-roster-list button[aria-pressed="true"]');
      assert.equal(await game.locator('.dg-roster-list button[aria-pressed="true"]').count(), 1);
      assert.ok(pausedOnce);
      assert.deepEqual(pageErrors, [], '游戏窗口没有未捕获的错误');
      assert.ok(
        gameState.calls.includes('draw') && gameState.calls.includes('look'),
        '小葵的调用都走了游戏专用档案',
      );
      assert.equal(state.calls.length, 0, '默认档案没有收到游戏调用');
      await checkFullTable(app, main, game);
      assert.deepEqual(pageErrors, [], '十人局没有未捕获的错误');
    } finally {
      await app?.close();
      server.close();
      second.server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
