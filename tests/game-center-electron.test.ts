import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { ElectronApplication, Page } from 'playwright';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { editions } from '../src/ui/default/features/game-center/games/compute-journey/storage.ts';
import { duelRelease, motionRanges } from '../src/shared/games/ai-wars/motion-release.ts';

const electronPath: string = createRequire(import.meta.url)('electron');
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');

declare const window: Window & { limea: DesktopApi };

const REQUEST_SOURCE =
  /请求来源不是应用主界面|did not originate from the main application interface/;
const HANDLER_ERROR = /Error occurred in handler for '([^']+)'/g;

function launcherEnvironment(overrides: Record<string, string>): Record<string, string> {
  const inherited: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) inherited[key] = value;
  }
  return { ...inherited, ...overrides };
}

async function openGameCenter(application: ElectronApplication, main: Page): Promise<Page> {
  const opened = application.waitForEvent('window');
  await main.locator('.workspace-root:visible .sidebar-game-center').click();
  const page = await opened;
  await page.waitForSelector('.game-tile');
  return page;
}

test(
  '狼人杀：混选角色、夜间行动、公开发言、投票、退出续玩与结算',
  { timeout: 120_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-werewolf-'));
    const shots = process.env.LIMEA_WEREWOLF_SHOTS;
    const prompts: string[] = [];
    const server = createServer(async (req, res) => {
      const body: Buffer[] = [];
      for await (const chunk of req) body.push(Buffer.from(chunk));
      const text = Buffer.concat(body).toString('utf8');
      const prompt = JSON.parse(text)
        .messages.map((m: { content: unknown }) =>
          typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
        )
        .join('\n');
      prompts.push(prompt);
      const options = /choice 只能填 (\[.*?\])/.exec(prompt);
      const allowed: string[] = options ? JSON.parse(options[1]!.replaceAll('\\"', '"')) : [];
      const lines = [
        '我会先核对大家的说法，再决定投谁。',
        '一号问我怎么看，我先听着六号，明天得对一下票。',
        '谁愿意说说昨晚查了谁？别等最后一位发言才开口。',
        '我先不跟票。你们怀疑六号，总得给个理由。',
        '二号听着很谨慎，我更想知道他准备把票投给谁。',
        '我看七号一直盯着别人，自己的判断却说得很少。',
        '先别急着定人。有人拿到查验结果了吗？',
        '要是两个人都说自己是预言家，我会看他们先验了谁。',
      ];
      const seat = Number(/你是(\d+)号，身份是/.exec(prompt)?.[1]);
      const answer = allowed.length
        ? { choice: allowed.includes('skip') ? 'skip' : allowed.at(-1) }
        : { text: lines[seat - 1] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(protocolStream('chat-completions', { chunks: [JSON.stringify(answer)] }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const env = launcherEnvironment({
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    });
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    let game: Page | undefined;
    try {
      app = await electron.launch({ executablePath: electronPath, args: [project], env });
      const main = await app.firstWindow();
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');
      await main.evaluate(
        async (baseURL) => {
          const api = window.limea;
          await api.characterLibrary({ type: 'create', name: '露娜' });
          const channel = (await api.listModelServices())
            .flatMap((s) => s.channels)
            .find((c) => c.providerId === 'deepseek')!;
          const offeringId = channel.models.find(
            (m) => m.apiModelId === 'deepseek-flash',
          )!.offeringId;
          await api.saveModelSettings({
            name: 'Test',
            makeActive: true,
            protocol: 'chat-completions',
            providerId: channel.providerId,
            defaultOfferingId: offeringId,
            models: [
              {
                offeringId,
                settings: { maxOutputTokens: 512 },
                metadata: { input: { image: false } },
              },
            ],
            apiKey: 'werewolf-test',
            baseURL,
          });
        },
        'http://127.0.0.1:' + address.port + '/v1',
      );
      game = await openGameCenter(app, main);
      const errors: string[] = [];
      game.on('pageerror', (e) => errors.push(e.message));
      game.setDefaultTimeout(12000);
      const resize = async (width: number, height: number) =>
        app!.evaluate(
          ({ BrowserWindow }, size) => {
            const w = BrowserWindow.getAllWindows().find((x) =>
              x.webContents.getURL().includes('surface=game-center'),
            )!;
            w.unmaximize();
            w.setContentSize(size.width, size.height);
          },
          { width, height },
        );
      const shot = async (name: string) => {
        if (!shots) return;
        await game!.mouse.move(5, 110);
        await delay(500);
        await game!.screenshot({ path: join(shots, name + '.png'), scale: 'css' });
      };
      await resize(1150, 748);
      await game.locator('.game-tile[data-game-id=werewolf]').click();
      await game.waitForSelector('[data-action=deal]:enabled');
      const chars = game.locator('.ww-invite');
      assert.equal(await chars.count(), 8);
      assert.match(await chars.first().innerText(), /露娜/);
      await shot('lobby');
      await chars.nth(5).click();
      await chars.nth(6).click();
      await game.click('[data-action=deal]');
      await game.waitForSelector('.ww-controls[data-turn=ready]');
      assert.equal(await game.locator('.ww-seats>div').count(), 8);
      await game.click('[data-action=pause]');
      await game.click('[data-action=resume]');
      await game.click('[data-action=next]');
      await shot('night');
      const step = async () => {
        const control = game!.locator('.ww-controls[data-turn] button:enabled,.ww-winner').first();
        await control.waitFor();
        const turn = await game!.locator('.ww-controls').getAttribute('data-turn');
        if (!turn) return 'over';
        if (turn === 'speech' || turn === 'defense') {
          await game!.fill('.ww-controls input', '我想知道二号的判断。');
          if (!prompts.some((p) => p.includes('二号的判断'))) {
            await game!.click('[data-action=pause]');
            await game!.click('[data-action=resume]');
            assert.equal(await game!.inputValue('.ww-controls input'), '我想知道二号的判断。');
            await shot('speech');
          }
          await game!.click('.ww-controls button[type=submit]');
        } else if (turn === 'potion') await game!.click('.ww-controls [data-action=skip]');
        else if (turn === 'dusk') await game!.click('.ww-controls [data-action=next]');
        else await game!.locator('.ww-controls [data-target]').last().click();
        await game!.waitForSelector('.ww-controls[data-turn="' + turn + '"]', {
          state: 'detached',
        });
        return turn;
      };
      for (let i = 0; i < 4; i++) {
        const turn = await step();
        if (turn === 'speech') break;
      }
      await game.waitForSelector('.ww-controls[data-turn=vote]');
      await shot('vote');
      await resize(840, 560);
      await shot('compact');
      await step();
      await game.waitForSelector('.ww-controls[data-turn=dusk]');
      assert.match(await game.innerText('.ww-log'), /二号的判断/);
      await resize(1150, 748);
      await game.keyboard.press('Escape');
      await game.waitForSelector('.ww', { state: 'detached' });
      await game.click('.gc-continue');
      await game.waitForSelector('.ww-controls[data-turn=dusk]');
      for (let i = 0; i < 36; i++) if ((await step()) === 'over') break;
      await game.waitForSelector('.ww-winner');
      await shot('result');
      assert.ok(prompts.some((p) => p.includes('图书管理员薇拉')));
      assert.ok(prompts.some((p) => p.includes('二号的判断')));
      assert.equal(await game.locator('.ww-error').count(), 0);
      assert.deepEqual(errors, []);
    } catch (e) {
      if (game && shots)
        await game.screenshot({ path: join(shots, 'error.png') }).catch(() => undefined);
      throw e;
    } finally {
      server.closeAllConnections();
      server.close();
      await app?.close().catch(() => undefined);
      await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    }
  },
);

async function withAiWars(
  run: (game: Page, click: (selector: string) => Promise<void>) => Promise<void>,
) {
  const userData = await mkdtemp(join(tmpdir(), 'limea-ai-wars-'));
  const env = launcherEnvironment({
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: userData,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  });
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ executablePath: electronPath, args: [project], env });
    const main = await app.firstWindow();
    await main.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    const game = await openGameCenter(app, main);
    const errors: Error[] = [];
    game.on('pageerror', (err) => errors.push(err));
    game.setDefaultTimeout(12000);
    const click = async (selector: string) => game.locator(selector).first().click();
    await click('.game-tile[data-game-id="ai-wars"]');
    await click('[data-menu="play"]');
    await click('[data-mode="duel"]');
    await run(game, click);
    assert.deepEqual(errors, []);
  } finally {
    await app?.close().catch(() => {});
    await rm(userData, { force: true, recursive: true, maxRetries: 5, retryDelay: 300 });
  }
}

test('谁是模王可在没有演出包时完成本地人机对局、再战和退出', { timeout: 120_000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-flip]');
    assert.equal(await game.locator('[data-side=player]').getAttribute('data-hero'), 'GLM');
    await click('[data-flip]');
    await game.locator('[data-side=player] .aw-deck-picker button').nth(1).click();
    await game.locator('.aw-roster').waitFor();
    await game.keyboard.press('Escape');
    await click('[data-lead=player]');
    await chooseAiWarsSeed(game);
    await click('[data-start]');
    const redraw = game.locator('[data-prompt=redraw] [data-pick]');
    await redraw.first().waitFor();
    assert.match(
      await game.locator('[data-prompt=redraw]').innerText(),
      /每回合摸 1 张|Draw 1 card per turn/,
    );
    assert.equal(await redraw.count(), 4);
    await click('[data-pick="0"]');
    await click('[data-confirm]');
    const stage = game.locator('.aw-battle');
    const ready = game.locator('.aw-battle[data-input=true],.aw-result').first();
    const turn = game.locator('.aw-battle[data-input=true][data-stage=main]');
    await turn.waitFor();
    await click('[data-fast]');
    assert.deepEqual((await game.locator('.aw-hand-count').allTextContents()).map(Number), [5, 6]);
    const before = await stage.getAttribute('data-serial');
    const blocked = game.locator('.aw-held[aria-disabled="true"]').first();
    const readyCard = game.locator('.aw-held[aria-disabled="false"]').first();
    const styleOf = (card: typeof blocked) =>
      card.locator('.aw-rest').evaluate((node) => ({
        filter: getComputedStyle(node).filter,
        outline: getComputedStyle(node.querySelector('.aw-face')!).boxShadow,
      }));
    const normal = await styleOf(blocked);
    assert.equal(normal.filter, 'none');
    assert.notEqual(normal.outline, (await styleOf(readyCard)).outline);
    await blocked.hover();
    await blocked.locator('.aw-zoom').waitFor();
    // A disabled game action can still be inspected and give feedback on pointer release.
    await game.mouse.down();
    await game.mouse.up();
    assert.equal(await blocked.locator('.aw-return-note').innerText(), '算力不足');
    assert.equal(await blocked.locator('.aw-zoom').isVisible(), false);
    assert.equal(await stage.getAttribute('data-serial'), before);
    await game.mouse.move(1, 1);
    await blocked.hover();
    await blocked.locator('.aw-zoom').waitFor();
    await click('.game-center-back');
    await click('[data-resume]');
    assert.equal(await stage.getAttribute('data-serial'), before);
    await click('[data-log]');
    await click('.aw-close');
    await click('.aw-side[data-seat="0"] [data-action=basic]');
    await turn.waitFor();
    assert.equal(
      await game.locator('.aw-side[data-seat="0"] [data-action=basic]').isDisabled(),
      true,
    );
    await click('[data-end]');
    let played = false;
    for (let i = 0; i < 160; i++) {
      await ready.waitFor();
      if (await game.locator('.aw-result').count()) break;
      if (await turn.count()) {
        const card = game.locator('.aw-held[aria-disabled=false]').first();
        if (!played && (await card.count())) {
          await card.hover();
          await card.locator('.aw-zoom').waitFor();
          await card.click();
          played = true;
          assert.equal(await game.locator('.aw-desk').evaluate((element) => element.scrollTop), 0);
        } else await click('[data-end]');
      } else if (await game.locator('[data-confirm]:enabled').count())
        await click('[data-confirm]');
      else await click('[data-pick]:enabled:not([aria-pressed=true])');
    }
    assert.ok(played);
    assert.match(await game.locator('.aw-result h2').innerText(), /胜利|落败|Victory|Defeat/);
    await click('[data-replay]');
    await redraw.first().waitFor();
    assert.equal(await redraw.count(), 4);
    await click('.gc-home-indicator');
    await click('[data-leave]');
    await game.locator('.game-tile[data-game-id="ai-wars"]').waitFor();
  }),
);

async function chooseAiWarsSeed(game: Page, seed = 13) {
  // Keep fixtures reproducible without exposing the computer's hand.
  await game.evaluate((value) => {
    const random = Math.random;
    Math.random = () => {
      Math.random = random;
      return value / 4294967296;
    };
  }, seed);
}

test('谁是模王对方回合可放大查看对方出牌和自己的手牌，选择不受遮挡', { timeout: 60000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=Qwen]');
    await click('[data-side=cpu] [data-pick=DeepSeek]');
    await click('[data-lead=cpu]');
    await chooseAiWarsSeed(game, 5);
    await click('[data-start]');
    await click('[data-confirm]');
    // The redraw button disappears directly above a hand card.
    await game.mouse.move(1, 1);
    const action = game.locator('.aw-event > .aw-face[alt="拼好饭"]');
    // Measure the card itself, independent of the brief entrance rotation.
    const playedWidth = await action.evaluate((node) => node.clientWidth);
    const face = game.locator('.aw-center > .aw-face[alt="拼好饭"]');
    await face.waitFor();
    const opponentNotes = game.locator('.aw-center > .aw-keywords');
    assert.equal(await opponentNotes.locator('b').innerText(), '两难');
    const layer = game.getByRole('dialog', { name: '拼好饭' });
    await layer.waitFor();
    const log = game.locator('[data-log]');
    assert.equal(await log.evaluate((node) => !!node.closest('[inert]')), true);
    const logBox = await log.boundingBox();
    assert.ok(logBox);
    await game.mouse.click(logBox.x + logBox.width / 2, logBox.y + logBox.height / 2);
    assert.equal(await game.locator('.aw-log').count(), 0);
    assert.ok(await layer.isVisible());
    await game.keyboard.press('Escape');
    await click('[data-resume]');
    await game.locator('.aw-choice-layer:focus').waitFor();
    const prompt = game.locator('.aw-center [data-prompt=choice]');
    await game.keyboard.press('Shift+Tab');
    await layer.locator('.aw-held:last-child:focus').waitFor();
    await game.keyboard.press('Tab');
    await prompt.locator('[data-pick="0"]:focus').waitFor();
    const settledBox = async (locator: typeof face) => {
      await locator.waitFor();
      await locator.evaluate(async (node) => {
        await Promise.all(node.getAnimations().map((a) => a.finished));
      });
      return locator.boundingBox();
    };
    const center = game.locator('.aw-center');
    await settledBox(center);
    const resting = await face.boundingBox();
    const held = game.locator('.aw-held').first();
    assert.equal(await held.getAttribute('aria-disabled'), 'true');
    await held.hover();
    const preview = held.locator('.aw-zoom');
    const own = await settledBox(preview);
    assert.equal(await opponentNotes.isVisible(), false);
    assert.equal(await held.locator('.aw-rest').isVisible(), false);
    assert.match(await preview.innerText(), /仅查看|Preview only/);
    await settledBox(center);
    const options = await prompt.boundingBox();
    const opponent = await face.boundingBox();
    assert.ok(own && options && opponent);
    assert.ok(Math.abs(playedWidth - own.width) < 1 && Math.abs(opponent.width - own.width) < 1);
    assert.ok(options.x + options.width < own.x && own.x + own.width < opponent.x);
    await game.mouse.down();
    await game.mouse.up();
    assert.ok(await prompt.isVisible());
    await game.mouse.move(1, 1);
    assert.equal(await preview.isVisible(), false);
    assert.ok(await opponentNotes.isVisible());
    assert.equal(await held.locator('.aw-rest').isVisible(), true);
    const last = game.locator('.aw-held').last();
    await last.hover();
    const rightmost = await settledBox(last.locator('.aw-zoom'));
    await settledBox(center);
    const shifted = await face.boundingBox();
    assert.ok(resting && rightmost && shifted && rightmost.x + rightmost.width < shifted.x);
    await game.mouse.move(1, 1);
    await settledBox(center);
    assert.equal((await face.boundingBox())?.x, resting.x);
    await held.focus();
    await game.keyboard.press('Tab');
    await game.locator('.aw-held').nth(1).locator('.aw-zoom').waitFor();
    await game.keyboard.press('Enter');
    assert.ok(await prompt.isVisible());
    await click('.aw-center [data-pick="0"]');
    await face.waitFor({ state: 'hidden' });
    await game.locator('.aw-battle[data-input=true][data-stage=main]').waitFor();
    assert.equal(await log.evaluate((node) => !!node.closest('[inert]')), false);
    // The leftmost card keeps the same fan position after the draw.
    await held.hover();
    const myTurn = await settledBox(preview);
    assert.ok(myTurn && Math.abs(myTurn.x - own.x) < 1 && Math.abs(myTurn.y - own.y) < 1);
    assert.equal(myTurn.width, own.width);
  }),
);

test('谁是模王常速可停住阅读电脑出牌，恢复和快进不重复结算', { timeout: 60000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=DeepSeek]');
    await click('[data-side=cpu] [data-pick=Gemini]');
    await click('[data-lead=cpu]');
    await chooseAiWarsSeed(game, 1);
    await click('[data-start]');
    await click('[data-confirm]');
    const stage = game.locator('.aw-battle');
    const box = await stage.boundingBox();
    assert.ok(box);
    // 出牌前就停在中央的鼠标不应拦住对方行动。
    await game.mouse.move(box.x + box.width / 2, box.y + box.height * 0.45);
    const card = game.locator('.aw-event:has(> .aw-face[alt="我知道我知道！"])');
    const hint = game.locator('.aw-event[data-reading] .aw-reading');
    await card.waitFor();
    const serial = await stage.getAttribute('data-serial');
    assert.match(await game.locator('.aw-event > strong').innerText(), /我方角色/);
    await delay(1400);
    assert.ok(await card.isVisible());
    assert.equal(await hint.count(), 0);
    await game.mouse.move(box.x + box.width * 0.46, box.y + box.height * 0.4);
    await hint.waitFor();
    await delay(2500);
    assert.equal(await stage.getAttribute('data-serial'), serial);
    await game.mouse.move(1, 1);
    const hit = game.locator('.aw-event > strong').filter({ hasText: '我方生命 -1' });
    await hit.waitFor();
    assert.equal(await hint.count(), 0);
    const next = game.locator('.aw-event:has(> .aw-face[alt="重新生成"])');
    await next.waitFor();
    await game.mouse.move(box.x + box.width / 2, box.y + box.height * 0.45);
    await hint.waitFor();
    await click('[data-fast]');
    await game.locator('.aw-battle[data-input=true][data-stage=main]').waitFor();
    assert.match(await game.locator('.aw-side[data-seat="0"] .aw-health').innerText(), /19/);
    assert.equal(await hint.count(), 0);
  }),
);

test('谁是模王手牌的关键词便签跟随放大牌面，拖动和无关键词时收起', { timeout: 60000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=Qwen]');
    await click('[data-lead=player]');
    await chooseAiWarsSeed(game, 6);
    await click('[data-start]');
    await click('[data-confirm]');
    await game.locator('.aw-battle[data-input=true][data-stage=main]').waitFor();
    await game.locator('.aw-drag-fx canvas').waitFor({ state: 'attached' });
    const card = game.locator('.aw-held[data-card="Qwen-21"]').last();
    const notes = card.locator('.aw-keywords');
    await card.hover();
    await notes.waitFor();
    assert.deepEqual(await notes.locator('b').allInnerTexts(), ['护主', '监听 2']);
    assert.match((await card.getAttribute('aria-description')) ?? '', /第 2 张主动牌结算后/);
    const face = await card.locator('.aw-zoom .aw-face').boundingBox();
    const box = await notes.boundingBox();
    assert.ok(face && box && box.x > face.x + face.width);
    await game.mouse.down();
    await game.mouse.move(box.x + 5, box.y + 12, { steps: 5 });
    await game.locator('.aw-battle[data-dragging]').waitFor();
    assert.equal(await notes.isVisible(), false);
    await game.keyboard.press('Escape');
    await game.mouse.up();
    await game.locator('.aw-drag-fx canvas').waitFor({ state: 'hidden' });
    const plain = game.locator('.aw-held[data-card="Neutral-34"]');
    await plain.hover();
    await plain.locator('.aw-zoom').waitFor();
    assert.equal(await game.locator('.aw-keywords:visible').count(), 0);
    await game.mouse.move(1, 1);
    await plain.focus();
    await game.keyboard.press('Tab');
    await notes.waitFor();
  }),
);

test(
  '谁是模王悬停或聚焦双方设备可看牌和关键词，拖动、选目标和详情不受影响',
  { timeout: 90000 },
  () =>
    withAiWars(async (game, click) => {
      await click('[data-side=player] [data-pick=DeepSeek]');
      await click('[data-side=player] .aw-deck-picker button:last-child');
      await click('[data-side=cpu] [data-pick=Qwen]');
      await click('[data-lead=cpu]');
      await chooseAiWarsSeed(game, 1);
      await click('[data-start]');
      await click('[data-confirm]');
      const turn = game.locator('.aw-battle[data-input=true][data-stage=main]');
      await turn.waitFor();
      const other = game.locator('.aw-side[data-seat="1"]');
      const device = other.locator('button.aw-slot');
      const preview = game.locator('.aw-device-preview:visible');
      await device.hover();
      await preview.locator('.aw-face[alt="Qwen3.5-27B"]').waitFor();
      assert.deepEqual(await preview.locator('.aw-keywords b').allInnerTexts(), ['护主', '报废']);
      assert.match(await preview.innerText(), /3\/3 耐久/);
      await device.click();
      await game.locator('.aw-unit-card').waitFor();
      assert.equal(await preview.count(), 0);
      await game.keyboard.press('Escape');
      await other.locator('div.aw-slot').first().hover();
      assert.equal(await preview.count(), 0);
      await game.mouse.move(1, 1);
      await other.locator('.aw-pile').focus();
      await game.keyboard.press('Tab');
      await preview.waitFor();
      await other.locator('.aw-health img').hover();
      assert.equal(await preview.count(), 0);
      assert.match(await other.locator('.aw-passive-tip:visible').innerText(), /通义生态/);
      assert.equal(await other.locator('.aw-slot').count(), 4);
      assert.equal(await other.locator('.aw-stock[aria-label="在线伙伴 1/4"]').count(), 1);
      const shot = game.locator('[data-card="Neutral-01"]');
      await shot.hover();
      assert.equal(await game.locator('.aw-hero-tip:visible').count(), 0);
      assert.equal(await preview.count(), 0);
      await game.mouse.down();
      const box = await device.boundingBox();
      assert.ok(box);
      await game.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
      await other.locator('.aw-slot[data-aimed]').waitFor();
      assert.equal(await preview.count(), 0);
      await game.keyboard.press('Escape');
      await game.mouse.up();
      await game.locator('.aw-drag-fx canvas').waitFor({ state: 'hidden' });
      await shot.click();
      const picker = game.locator('.aw-center .aw-prompt');
      await picker.waitFor();
      await device.hover();
      const target = await preview.locator('.aw-face').boundingBox();
      const choice = await picker.boundingBox();
      assert.ok(target && choice && target.x > choice.x + choice.width);
      await game.keyboard.press('Escape');
      await turn.waitFor();
      await click('[data-card="Bonus-01"]');
      await game.locator('[data-card="Bonus-01"]').waitFor({ state: 'detached' });
      await turn.waitFor();
      await click('[data-card="DeepSeek-10"]');
      const own = game.locator('.aw-side[data-seat="0"] button.aw-slot');
      await own.waitFor();
      await turn.waitFor();
      await own.hover();
      await preview.locator('.aw-face[alt="DeepInfer"]').waitFor();
      assert.equal(await preview.locator('.aw-keywords').count(), 0);
      assert.match(await preview.innerText(), /3\/3 耐久/);
    }),
);

test('谁是模王运行槽、悬停卡面和详情电池同步显示受击与修复后的耐久', { timeout: 60000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=DeepSeek]');
    await click('[data-side=player] .aw-deck-picker button:last-child');
    await click('[data-side=cpu] [data-pick=Qwen]');
    await click('[data-lead=cpu]');
    await chooseAiWarsSeed(game, 1);
    await click('[data-start]');
    await click('[data-confirm]');
    await click('[data-fast]');
    const turn = game.locator('.aw-battle[data-input=true][data-stage=main]');
    const other = game.locator('.aw-side[data-seat="1"]');
    const device = other.locator('button.aw-slot[aria-label^="Qwen3.5-27B"]');
    const preview = other.locator('.aw-device-preview:visible');
    const verify = async (hp: number) => {
      await turn.waitFor();
      assert.equal(await device.locator('b').innerText(), String(hp));
      await device.hover();
      assert.equal(await preview.locator('.aw-device-face text').textContent(), String(hp));
      assert.ok((await preview.innerText()).includes(hp + '/3 耐久'));
      await device.click();
      const detail = game.locator('.aw-unit-card .aw-device-face');
      await detail.waitFor();
      assert.equal(await detail.locator('text').textContent(), String(hp));
      await game.keyboard.press('Escape');
      await detail.waitFor({ state: 'detached' });
    };
    await verify(3);
    await click('[data-card="Neutral-01"]');
    await other.locator('button.aw-slot[data-target=true]').click();
    await verify(1);
    await click('[data-end]');
    await other.locator('button.aw-slot[aria-label^="Qwen3.8-27B"]').waitFor();
    await verify(3);
  }),
);

test('谁是模王老吴只在第一张主动牌后亮起，零算力也能接三连', { timeout: 60000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=Gemini]');
    await click('[data-side=cpu] [data-pick=DeepSeek]');
    await click('[data-lead=player]');
    await chooseAiWarsSeed(game, 8);
    await click('[data-start]');
    await click('[data-confirm]');
    const turn = game.locator('.aw-battle[data-input=true][data-stage=main]');
    const own = game.locator('.aw-side[data-seat="0"]');
    const skill = own.locator('[data-action=skill]');
    const count = own.locator('.aw-stock b');
    await turn.waitFor();
    await click('[data-fast]');
    assert.ok(await skill.isDisabled());
    await skill.hover();
    assert.match(await game.locator('.aw-skill-tip:visible').innerText(), /请先打出 1 张主动牌/);
    await click('[data-card=Gemini-34]');
    await own.locator('[data-action=skill]:enabled').waitFor();
    assert.equal(await count.innerText(), '1');
    assert.equal(await own.locator('.aw-bolts [data-on=true]').count(), 0);
    await skill.click();
    await skill.locator('b').waitFor();
    await turn.waitFor();
    assert.equal(await count.innerText(), '2');
    assert.equal(await skill.locator('b').innerText(), '3');
    await click('[data-card=Gemini-39]');
    await own.locator('.aw-stock[aria-label*="主动牌 3 张"]').waitFor();
    await turn.waitFor();
    assert.equal(await game.locator('[data-card]').count(), 6);
  }),
);

test('谁是模王双方头像显示被动，技能说明跟随各自的冷却和使用条件', { timeout: 90000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=DeepSeek]');
    await click('[data-side=cpu] [data-pick=Gemini]');
    await click('[data-lead=cpu]');
    await chooseAiWarsSeed(game, 52);
    await click('[data-start]');
    await click('[data-confirm]');
    // Gemini 完整打出首发、技能和第三张。此处只验证冷却，常速演出另测。
    await click('[data-fast]');
    const turn = game.locator('.aw-battle[data-input=true][data-stage=main]');
    const own = game.locator('.aw-side[data-seat="0"]');
    const other = game.locator('.aw-side[data-seat="1"]');
    const tip = game.locator('.aw-hero-tip:visible');
    const skill = own.locator('[data-action=skill]');
    const enemySkill = other.locator('[data-action=skill]');
    await turn.waitFor();
    await own.locator('.aw-health img').hover();
    assert.match(await tip.innerText(), /饭票/);
    await other.locator('.aw-health img').hover();
    assert.match(await tip.innerText(), /第 3 张主动牌/);
    await own.locator('.aw-avatar').hover();
    assert.match(await tip.innerText(), /饭票/);

    await skill.hover();
    assert.ok(await skill.isDisabled());
    assert.match(await tip.innerText(), /回复 3 点生命/);
    assert.match(await tip.innerText(), /算力不足/);
    await enemySkill.hover();
    assert.ok(await enemySkill.isDisabled());
    assert.match(await tip.innerText(), /老吴！/);
    assert.match(await tip.innerText(), /0 费/);
    assert.match(await tip.innerText(), /冷却 3 回合/);
    assert.match(await tip.innerText(), /剩余 3 回合/);
    assert.doesNotMatch(await tip.innerText(), /算力不足/);
    await game.mouse.move(1, 1);
    assert.equal(await tip.count(), 0);
    await click('[data-card="Bonus-01"]');
    await game.locator('[data-card="Bonus-01"]').waitFor({ state: 'detached' });
    await turn.waitFor();
    await skill.hover();
    assert.match(await tip.innerText(), /可发动/);
    await skill.click();
    await skill.locator('b').waitFor();
    await turn.waitFor();
    assert.match(await tip.innerText(), /剩余 2 回合/);
    for (const remaining of [1, 0]) {
      await click('[data-end]');
      await game.locator('.aw-battle[data-active="1"]').waitFor();
      await turn.waitFor();
      await skill.hover();
      assert.match(await tip.innerText(), /冷却 2 回合/);
      assert.equal(
        await tip.locator('footer span').innerText(),
        remaining ? '剩余 1 回合' : '可发动',
      );
    }
    await enemySkill.hover();
    assert.equal(await tip.locator('footer span').innerText(), '剩余 1 回合');
    await game.mouse.move(1, 1);
    assert.equal(await tip.count(), 0);
  }),
);

test('谁是模王普攻应对也压暗战场，不显示无关卡面', { timeout: 60000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=Qwen]');
    await click('[data-side=cpu] [data-pick=DeepSeek]');
    await click('[data-lead=cpu]');
    await chooseAiWarsSeed(game, 14);
    await click('[data-start]');
    await click('[data-confirm]');
    await game.mouse.move(1, 1);
    const dialog = game.getByRole('dialog', { name: /普通攻击/ });
    await dialog.locator('[data-prompt=response]').waitFor();
    assert.equal(await dialog.locator('.aw-center > .aw-face').count(), 0);
    await dialog.getByRole('button', { name: '防火墙', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await game.locator('.aw-battle[data-input=true][data-stage=main]').waitFor();
  }),
);

test('谁是模王千问可将同名伙伴拖到第四格，四位伙伴分别发动奶茶雨', { timeout: 90000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=Qwen]');
    await click('[data-side=cpu] [data-pick=GLM]');
    await click('[data-lead=player]');
    await chooseAiWarsSeed(game, 1564);
    await click('[data-start]');
    await click('[data-confirm]');
    const turn = game.locator('.aw-battle[data-input=true][data-stage=main]');
    const own = game.locator('.aw-side[data-seat="0"]');
    const other = game.locator('.aw-side[data-seat="1"]');
    await turn.waitFor();
    assert.equal(await own.locator('.aw-slot').count(), 4);
    assert.equal(await other.locator('.aw-slot').count(), 3);
    await click('[data-fast]');
    for (const [i, id] of ['Qwen-31', 'Qwen-21', 'Qwen-21', 'Qwen-31'].entries()) {
      const card = game.locator('.aw-held[data-card="' + id + '"]').first();
      if (i === 3) {
        await card.hover();
        await game.mouse.down();
        const box = await own.locator('[data-drop="slot-3"]').boundingBox();
        assert.ok(box);
        await game.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
        await own.locator('[data-slot="3"][data-aimed]').waitFor();
        await game.mouse.up();
      } else await card.click();
      await own.locator('button.aw-slot').nth(i).waitFor();
      await turn.waitFor();
      await click('[data-end]');
      await game.locator('.aw-battle[data-active="1"]').waitFor();
      await turn.waitFor();
    }
    await own.locator('.aw-stock[aria-label="在线伙伴 4/4"]').waitFor();
    const skill = own.locator('[data-action=skill]');
    await skill.hover();
    assert.match(await own.locator('.aw-hero-tip:visible').innerText(), /3 费/);
    await skill.click();
    // 对手用防火墙挡住 1 段，剩余 3 段各打 2。
    await other.locator('.aw-health').filter({ hasText: '14' }).waitFor();
    await turn.waitFor();
    assert.ok(await skill.isDisabled());
  }),
);

test('谁是模王拖拽手牌能取消、退回和吸附部署，松手不会再次触发点击', { timeout: 60000 }, () =>
  withAiWars(async (game, click) => {
    await click('[data-side=player] [data-pick=Qwen]');
    await click('[data-lead=player]');
    await chooseAiWarsSeed(game, 1);
    await click('[data-start]');
    await click('[data-confirm]');
    const turn = game.locator('.aw-battle[data-input=true][data-stage=main]');
    await turn.waitFor();
    const canvas = game.locator('.aw-drag-fx canvas');
    await canvas.waitFor({ state: 'attached' });
    const serial = await turn.getAttribute('data-serial');
    const count = await game.locator('.aw-held').count();
    async function drag(id: string, to: string) {
      const card = game.locator('[data-card="' + id + '"]').first();
      await card.hover();
      await game.mouse.down();
      const target = game.locator('[data-drop="' + to + '"]');
      const box = await target.boundingBox();
      assert.ok(box);
      await game.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 7 });
      await canvas.waitFor({ state: 'visible' });
      assert.equal(await turn.getAttribute('data-dragging'), await card.getAttribute('data-uid'));
      assert.equal(await turn.getAttribute('data-serial'), serial);
      return target;
    }
    async function checkReturned() {
      await game.mouse.up();
      await canvas.waitFor({ state: 'hidden' });
      assert.equal(await turn.getAttribute('data-serial'), serial);
      assert.equal(await game.locator('.aw-held').count(), count);
      assert.equal(await game.locator('[data-aimed], [data-lifted], [data-droppable]').count(), 0);
    }
    const hero = await drag('Neutral-01', 'hero');
    assert.equal(await hero.getAttribute('data-aimed'), '');
    await game.keyboard.press('Escape');
    await checkReturned();
    assert.equal(await game.getByRole('dialog').count(), 0);
    await drag('Qwen-34', 'hero');
    assert.equal(await game.locator('[data-droppable]').count(), 0);
    assert.match(await game.locator('.aw-drag-fx [role=status]').innerText(), /算力不足/);
    await checkReturned();
    const field = await drag('Qwen-45', 'field');
    assert.equal(await field.getAttribute('data-aimed'), '');
    await game.mouse.down({ button: 'right' });
    await game.mouse.up({ button: 'right' });
    await checkReturned();
    await drag('Neutral-01', 'field');
    assert.equal(await game.locator('[data-aimed]').count(), 0);
    await checkReturned();
    const slot = await drag('Qwen-31', 'slot-0');
    assert.equal(await slot.getAttribute('data-aimed'), '');
    await game.mouse.up();
    await game.locator('.aw-side[data-seat="0"] button.aw-slot').waitFor();
    await turn.waitFor();
    assert.equal(await game.locator('.aw-held').count(), count - 1);
    assert.equal(await game.locator('[data-card=Qwen-31]').count(), 0);
  }),
);

test('谁是模王自建牌组保存后重新读取，按最新卡表进入对战', { timeout: 90000 }, () =>
  withAiWars(async (game, click) => {
    await click('.aw-to-menu');
    await click('[data-menu=decks]');
    const name = game.locator('.awb-name input');
    const save = game.locator('[data-save-deck]');
    const play = game.locator('[data-play-deck]');
    const chooser = game.locator('[data-library]');
    await name.waitFor();
    await click('[data-deck-hero="DeepSeek"]');
    await click('[data-owner=Neutral]');
    await click('[data-cost="1"]');
    assert.ok(await game.locator('[data-add^="Neutral-"]').count());
    assert.equal(await game.locator('[data-add^="DeepSeek-"]').count(), 0);
    await click('[data-owner=DeepSeek]');
    await click('[data-cost="-1"]');
    const one = game.locator('[data-add="DeepSeek-01"]');
    await one.click();
    await one.click();
    await one.click();
    assert.equal(await one.getAttribute('data-count'), '2');
    await one.click({ button: 'right' });
    assert.equal(await one.getAttribute('data-count'), '1');
    await name.fill('试验草稿');
    assert.ok(await play.isDisabled());
    await click('.game-center-back');
    await game.locator('.aw-deck-confirm').waitFor();
    await game.keyboard.press('Escape');
    await save.click();
    await game.locator('.awb-status').filter({ hasText: '草稿已保存' }).waitFor();
    const draft = await chooser.inputValue();
    assert.ok(draft);
    await click('[data-new]');
    await click('[data-template="0"]');
    await name.fill('夜宵食堂');
    assert.ok(await play.isEnabled());
    await game.locator('[data-row="DeepSeek-01"] button').first().click();
    assert.ok(await play.isDisabled());
    const search = game.locator('.awb-tools input');
    await click('[data-owner=""]');
    await search.fill('二手市场');
    await click('[data-add="Neutral-52"]');
    assert.ok(await play.isEnabled());
    assert.deepEqual(await game.locator('.awb-summary b').allTextContents(), ['19', '11']);
    await click('[data-add="Neutral-52"]');
    assert.equal(await game.locator('.awb-status').innerText(), '牌组已满 30 张');
    await search.clear();
    await game.mouse.move(2, 2);
    await game.locator('[data-add="DeepSeek-01"]').hover();
    await game.locator('.awb-preview').waitFor();
    await save.click();
    await game.locator('.awb-status').filter({ hasText: '已保存' }).waitFor();
    const saved = await chooser.inputValue();
    assert.notEqual(saved, draft);
    await click('[data-copy]');
    await save.click();
    await game.locator('.awb-status').filter({ hasText: '已保存' }).waitFor();
    assert.equal(await chooser.locator('option').count(), 3);
    await click('[data-remove-deck]');
    await click('[data-accept]');
    await game.locator('.awb-status').filter({ hasText: '牌组已删除' }).waitFor();
    assert.equal(await chooser.locator('option').count(), 2);
    await click('[data-deck-back]');
    await click('.game-center-back');
    await click('.game-tile[data-game-id="ai-wars"]');
    await click('[data-menu=decks]');
    await chooser.selectOption(draft);
    assert.equal(await name.inputValue(), '试验草稿');
    assert.ok(await play.isDisabled());
    await chooser.selectOption(saved);
    assert.equal(await name.inputValue(), '夜宵食堂');
    await play.click();
    const selected = game.locator('[data-side=player] .aw-deck-picker strong');
    assert.equal(await selected.innerText(), '夜宵食堂');
    const available = game.locator('.aw-load-deck');
    assert.equal(await available.locator('optgroup option').count(), 6);
    await available.selectOption('0');
    assert.notEqual(await selected.innerText(), '夜宵食堂');
    await available.selectOption({ label: '夜宵食堂' });
    assert.equal(await selected.innerText(), '夜宵食堂');
    assert.match(await game.locator('.aw-playbook p').innerText(), /专属 19 张 · 通用 11 张/);
    await game.mouse.move(2, 2);
    await click('[data-flip]');
    assert.notEqual(
      await game.locator('[data-side=cpu] .aw-deck-picker strong').innerText(),
      '夜宵食堂',
    );
    await click('[data-flip]');
    assert.equal(await selected.innerText(), '夜宵食堂');
    await selected.click();
    const contents = await game.locator('.aw-roster').innerText();
    assert.match(contents, /先记账 × 1/);
    await game.keyboard.press('Escape');
    await click('[data-lead=player]');
    await click('[data-start]');
    await game.locator('[data-prompt=redraw]').waitFor();
    assert.equal(await game.locator('[data-prompt=redraw] [data-pick]').count(), 4);
    await click('[data-confirm]');
    await game.locator('.aw-battle[data-input=true][data-stage=main]').waitFor();
  }),
);

test('谁是模王可独立选择六名角色和预组，交换时预组跟随角色', { timeout: 60000 }, () =>
  withAiWars(async (game, click) => {
    for (const side of ['player', 'cpu']) {
      const choices = game.locator('[data-side=' + side + '] [data-pick]');
      await choices.first().waitFor();
      assert.equal(await choices.count(), 6);
      for (const id of ['GPT', 'Claude', 'Gemini', 'Qwen', 'GLM', 'DeepSeek']) {
        await click('[data-side=' + side + '] [data-pick=' + id + ']');
        assert.equal(await game.locator('[data-side=' + side + ']').getAttribute('data-hero'), id);
      }
    }
    await click('[data-side=player] [data-pick=Qwen]');
    await click('[data-side=cpu] [data-pick=Gemini]');
    await click('[data-side=player] .aw-deck-picker button:last-child');
    const selected = await game.locator('[data-side=player] .aw-deck-picker strong').innerText();
    await click('[data-flip]');
    assert.equal(
      await game.locator('[data-side=cpu] .aw-deck-picker strong').innerText(),
      selected,
    );
    await click('[data-start]');
    await click('[data-confirm]');
    await game.locator('.aw-side[data-seat="0"][data-hero=Gemini] .aw-avatar').waitFor();
    await game.locator('.aw-side[data-seat="1"][data-hero=Qwen] .aw-avatar').waitFor();
  }),
);

const aiWarsPack = process.env.LIMEA_AI_WARS_PACK;
const aiWarsLegacyPack = process.env.LIMEA_AI_WARS_LEGACY_PACK;
test(
  '谁是模王主菜单和选角页都能更新演出包，失败保留旧版，重进优先使用六人包',
  {
    timeout: 90000,
    skip:
      aiWarsPack && aiWarsLegacyPack
        ? false
        : '指定 LIMEA_AI_WARS_PACK 和 LIMEA_AI_WARS_LEGACY_PACK 验证升级',
  },
  () =>
    withAiWars(async (game, click) => {
      const entry = game.locator('.aw-pack-button');
      const button = entry.locator('button');
      async function choose() {
        const picker = game.waitForEvent('filechooser');
        await button.click();
        return picker;
      }
      async function expectVersion(version: 'V1' | 'V2') {
        await game
          .locator('.aw-pack-button[data-version=' + version + '] button:enabled')
          .waitFor();
        assert.match(await button.innerText(), /更新演出包|Update pack/);
      }
      await click('.aw-to-menu');
      await game.emulateMedia({ reducedMotion: 'no-preference' });
      const idle = game.locator('.aw-hero img[data-animated=true]');
      assert.equal(await idle.count(), 0);
      assert.match(await button.innerText(), /导入演出包|Import pack/);
      await (await choose()).setFiles(aiWarsLegacyPack!);
      await expectVersion('V1');
      await idle.waitFor();
      await click('[data-cast=gemini]');
      assert.equal(await idle.count(), 0);
      await (
        await choose()
      ).setFiles({
        name: duelRelease.file,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('truncated'),
      });
      await entry.getByRole('alert').waitFor();
      await expectVersion('V1');
      await (await choose()).setFiles(aiWarsPack!);
      await click('[data-menu=play]');
      await click('[data-mode=duel]');
      await game.locator('.aw-setup').waitFor();
      await expectVersion('V2');
      assert.equal(await entry.getByRole('alert').count(), 0);
      await (await choose()).setFiles(aiWarsLegacyPack!);
      await expectVersion('V2');
      await click('.aw-to-menu');
      await expectVersion('V2');
      await game.keyboard.press('Escape');
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });
      await click('[data-launch-id="dock:ai-wars"]');
      await expectVersion('V2');
      await game.locator('.aw-hero[data-hero=gemini] img[data-animated=true]').waitFor();
    }),
);

test(
  '谁是模王主菜单随演出包切换六人待机，切换台词不中断，关闭动效时恢复立绘',
  {
    timeout: 90000,
    skip: aiWarsPack ? false : '指定 LIMEA_AI_WARS_PACK 验证看板娘待机',
  },
  async (t) => {
    if ((await stat(aiWarsPack!)).size !== duelRelease.bytes) return t.skip('需要六人演出包');
    await withAiWars(async (game, click) => {
      await game.emulateMedia({ reducedMotion: 'no-preference' });
      await click('.aw-to-menu');
      await click('[data-cast=gemini]');
      const hero = game.locator('.aw-hero img');
      const still = await hero.getAttribute('src');
      assert.ok(still);
      await game.locator('.aw-pack-button input').setInputFiles(aiWarsPack!);
      await game.locator('.aw-pack-button[data-version=V2]').waitFor();
      const animated = game.locator('.aw-hero img[data-animated=true]');
      await animated.waitFor();
      const image = await animated.elementHandle();
      await click('[data-menu=characters]');
      await game.locator('.aw-character[data-character=gemini]').waitFor();
      await click('[data-view=tactics]');
      assert.ok(await image.evaluate((el) => el.isConnected));
      await click('.aw-back');
      const quote = await game.locator('.aw-quote').innerText();
      await click('.aw-hero');
      assert.notEqual(await game.locator('.aw-quote').innerText(), quote);
      assert.ok(await image.evaluate((el) => el.isConnected));

      await click('[data-menu=settings]');
      await click('.aw-options [role=switch]');
      assert.equal(await hero.getAttribute('src'), still);
      await click('.aw-options [role=switch]');
      await animated.waitFor();
      await game.emulateMedia({ reducedMotion: 'reduce' });
      await animated.waitFor({ state: 'detached' });
      assert.equal(await hero.getAttribute('src'), still);
      await game.emulateMedia({ reducedMotion: 'no-preference' });
      await animated.waitFor();
      await click('.aw-back');

      for (const [name, ranges] of Object.entries(motionRanges)) {
        await click('[data-cast=' + name.toLowerCase() + ']');
        const encodedLength = await animated.evaluate(async (el) => {
          const img = el as HTMLImageElement;
          await img.decode();
          if (!img.naturalWidth || getComputedStyle(img).animationName !== 'none') return 0;
          const prefix = 'data:image/webp;base64,';
          return img.src.startsWith(prefix) ? img.src.length - prefix.length : 0;
        });
        assert.equal(encodedLength, 4 * Math.ceil(ranges.idle.length / 3), name);
      }
    });
  },
);

test(
  '谁是模王导入本地演出包后双端透明待机与各角色技能都能播放',
  {
    timeout: 240_000,
    skip: aiWarsPack ? false : '指定 LIMEA_AI_WARS_PACK 验证演出',
  },
  () =>
    withAiWars(async (game, click) => {
      await game.locator('.aw-pack-button input').setInputFiles(aiWarsPack!);
      await game.locator('.aw-pack-button .lucide-package-check').waitFor();
      const turn = game.locator('.aw-battle[data-input=true][data-stage=main]');
      const six = (await stat(aiWarsPack!)).size === duelRelease.bytes;
      const heroes = six
        ? ['DeepSeek', 'GLM', 'GPT', 'Claude', 'Gemini', 'Qwen']
        : ['DeepSeek', 'GLM'];
      for (const hero of heroes) {
        await click('[data-side=player] [data-pick=' + hero + ']');
        // 保留首回合部署的伙伴，等到 3 费时验证奶茶雨的演出。
        if (hero === 'Qwen') await click('[data-side=cpu] [data-pick=GLM]');
        await click('[data-lead=player]');
        await chooseAiWarsSeed(game);
        await click('[data-start]');
        await click('[data-confirm]');
        await turn.waitFor();
        await game.waitForFunction(
          () => document.querySelectorAll('.aw-idle[data-animated=true]').length === 2,
        );
        assert.deepEqual(
          await game.locator('.aw-idle').evaluateAll(async (images) =>
            Promise.all(
              images.map(async (element) => {
                const img = element as HTMLImageElement;
                await img.decode();
                return img.src.startsWith('data:image/webp;') && img.naturalWidth > 0;
              }),
            ),
          ),
          [true, true],
        );
        await click('[data-fast]');
        const skill = game.locator('.aw-side[data-seat="0"] [data-action=skill]');
        if (hero === 'Gemini') {
          await click('[data-card=Gemini-41]');
          await game.locator('[data-card=Gemini-41]').waitFor({ state: 'detached' });
        }
        if (hero === 'Qwen') {
          await click('[data-card=Qwen-31]');
          await game.locator('.aw-side[data-seat="0"] button.aw-slot').first().waitFor();
        }
        for (let step = 0; step < 50; step++) {
          await game.locator('.aw-battle[data-input=true]').waitFor();
          if (await turn.count()) {
            if (await skill.isEnabled()) break;
            await click('[data-end]');
          } else if (await game.locator('[data-confirm]:enabled').count())
            await click('[data-confirm]');
          else await click('[data-pick]:enabled:not([aria-pressed=true])');
        }
        await click('[data-fast]');
        await skill.click();
        await game.locator('.aw-side[data-hero="' + hero + '"] .aw-clip-player.ready').waitFor();
        if (hero === 'GLM') await click('[data-skip]');
        await turn.waitFor({ timeout: 22000 });
        assert.equal(await game.locator('.aw-clip-player').count(), 0);
        assert.equal(await skill.isDisabled(), true);
        if (hero !== heroes.at(-1)) {
          await game.keyboard.press('Escape');
          await click('[data-leave]');
          await click('[data-menu="play"]');
          await click('[data-mode="duel"]');
          await game.locator('.aw-pack-button .lucide-package-check').waitFor();
        }
      }
    }),
);

/** 在渲染进程里画一张纯色 PNG，作为上传用的本地图片。 */
async function solidPng(page: Page, color: string): Promise<Buffer> {
  const url = await page.evaluate((fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 800;
    const context = canvas.getContext('2d')!;
    context.fillStyle = fill;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  }, color);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

const windowCount = (application: ElectronApplication) =>
  application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

test(
  '侧栏打开单实例游戏中心窗口，首页、返回、IPC 白名单与关闭行为',
  { timeout: 120_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-game-center-electron-'));
    const environment = launcherEnvironment({
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    });
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    let application: ElectronApplication | undefined;
    try {
      application = await electron.launch({
        executablePath: electronPath,
        args: [project],
        env: environment,
      });
      let stderr = '';
      application.process().stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const main = await application.firstWindow();
      await main.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');

      // 打开游戏中心，主窗口仍在。
      const before = stderr.length;
      const game = await openGameCenter(application, main);
      assert.equal(await windowCount(application), 2);
      assert.equal(await game.locator('.game-tile').count(), 8);
      assert.match(await game.title(), /LimeA (游戏中心|Game Center)/);
      assert.equal(await game.locator('.workspace-layout').count(), 0);

      // 再点一次只聚焦，不新建窗口。
      await main.locator('.workspace-root:visible .sidebar-game-center').click();
      await main.waitForTimeout(300);
      assert.equal(await windowCount(application), 2);

      // 谁是模王可预览菜单和角色，无需下载游戏包。
      const aiWars = game.locator('.game-tile[data-game-id="ai-wars"]');
      const title = await aiWars.locator('.gc-label').innerText();
      assert.match(title, /^(谁是模王！|AI Wars)$/);
      const preview = title === 'AI Wars' ? 'Preview' : '预览体验版';
      assert.equal(await aiWars.locator('.gc-preview').innerText(), preview);
      assert.equal(await game.locator('.gc-preview').count(), 1);
      const icon = await aiWars.locator('img').evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        return [img.naturalWidth, img.naturalHeight];
      });
      assert.deepEqual(icon, [512, 512]);
      await aiWars.click();
      const menu = game.locator('.aw-menu');
      await menu.locator('[data-hero="deepseek"]').waitFor();
      assert.equal(await menu.locator('.aw-logo').getAttribute('alt'), title);
      assert.equal(await menu.locator('.aw-preview').innerText(), preview);
      assert.equal(await menu.locator('[data-cast]').count(), 6);
      const rank = menu.locator('[data-menu="rank"]');
      const unranked = await rank.innerText();
      assert.match(unranked, /^(未定级|Unranked)$/);
      await rank.click();
      await menu.locator('.aw-ranks').waitFor();
      assert.deepEqual(await menu.locator('.aw-ranks li').allTextContents(), [
        'RNN',
        'Transformer',
        'LLM',
        'AGI',
        'ASI',
      ]);
      assert.match(
        await menu.locator('.aw-rank-status').innerText(),
        /排位赛暂未开放|Ranked play is coming soon/,
      );
      await menu.locator('[data-cast="glm"]').click();
      assert.equal(await rank.innerText(), unranked);
      assert.equal(await menu.locator('.aw-rank-status strong').innerText(), unranked);
      await game.keyboard.press('Escape');
      await menu.locator('[data-menu="rank"]:focus').waitFor();
      const line = await menu.locator('.aw-quote').innerText();
      await menu.locator('[data-hero="glm"]').click();
      assert.notEqual(await menu.locator('.aw-quote').innerText(), line);
      await menu.locator('[data-menu="play"]').click();
      await menu.locator('.aw-modes').waitFor();
      assert.equal(await game.locator('.gc-pack-download').count(), 0);
      await game.keyboard.press('Escape');
      const characters = menu.locator('[data-menu="characters"]');
      await characters.click();
      const profile = menu.locator('.aw-character');
      await profile.locator('.aw-bio').waitFor();
      assert.equal(await profile.getAttribute('data-character'), 'glm');
      assert.match(await profile.locator('.aw-skill-cost').innerText(), /0 (费|cost)/);
      await profile.locator('[data-view=tactics]').click();
      assert.equal(await profile.locator('.aw-sequence li').count(), 7);
      await menu.locator('[data-cast="gemini"]').click();
      assert.equal(await profile.getAttribute('data-character'), 'gemini');
      assert.equal(await profile.locator('.aw-sequence li').count(), 3);
      const next = profile.locator('.aw-flip button').last();
      await next.click();
      assert.equal(await menu.locator('.aw-hero').getAttribute('data-hero'), 'deepseek');
      assert.equal(await profile.getAttribute('data-character'), 'deepseek');
      await profile.locator('[data-view=profile]').click();
      for (const id of ['deepseek', 'gpt', 'glm', 'claude', 'qwen', 'gemini']) {
        assert.equal(await profile.getAttribute('data-character'), id);
        assert.equal(
          await menu.locator('[data-cast][aria-pressed=true]').getAttribute('data-cast'),
          id,
        );
        assert.ok(await profile.locator('.aw-bio').innerText());
        await profile
          .locator('img')
          .evaluateAll((images) =>
            Promise.all(images.map((img) => (img as HTMLImageElement).decode())),
          );
        await next.click();
      }
      await profile.locator('.aw-flip button').first().click();
      await game.keyboard.press('Escape');
      await menu.locator('[data-menu="characters"]:focus').waitFor();
      await game.keyboard.press('Escape');
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });
      await game.locator('[data-launch-id="dock:ai-wars"]').click();
      await menu.locator('[data-hero="gemini"]').waitFor();
      await game.locator('.game-center-back').click();
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });

      // 进入算力之旅安装页，Esc 和返回按钮都回到首页。
      await game.locator('.game-tile[data-game-id="estate-tycoon"]').click();
      await game.waitForSelector('.cj-install');
      const downloadSource = game.locator('.gc-pack-download strong');
      await downloadSource.filter({ hasText: 'GitHub' }).waitFor();
      await main.evaluate(() => window.limea.saveCharacterMarketPreferences({ source: 'gitcode' }));
      await downloadSource.filter({ hasText: 'GitCode' }).waitFor();
      await main.evaluate(() => window.limea.saveCharacterMarketPreferences({ source: 'github' }));
      await downloadSource.filter({ hasText: 'GitHub' }).waitFor();
      await game.locator('.cj-install input').setInputFiles({
        name: 'bad.limeajourney',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('bad'),
      });
      await game.waitForSelector('.cj-install [role="alert"]');
      await game.keyboard.press('Escape');
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });
      await game.locator('.game-tile[data-game-id="mystery-script"]').click();
      await game.locator('.game-center-back').click();
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });

      // 关闭后最近打开的游戏出现在程序坞；设置里换墙纸立即生效并在重开后保留。
      assert.equal(await game.locator('.gc-dock-item').count(), 4);
      await game.locator('.gc-dock-item[data-launch-id="settings"]').click();
      await game.locator('[data-wallpaper-option="tide"]').click();
      assert.equal(await game.locator('.game-center').getAttribute('data-wallpaper'), 'tide');

      // 上传照片：非图片文件给出错误且不保存；亮照片配深色字，暗照片配浅色字，上传后立即选用。
      const upload = game.locator('[data-wallpaper-input]');
      const photos = game.locator('[data-wallpaper-option^="photo:"]');
      const root = game.locator('.game-center');
      await upload.setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('not an image'),
      });
      await game.locator('.gc-wallpaper-photo-status[role="alert"]').waitFor();
      assert.equal(await photos.count(), 0);
      assert.equal(await root.getAttribute('data-wallpaper'), 'tide');

      await upload.setInputFiles({
        name: 'bright.png',
        mimeType: 'image/png',
        buffer: await solidPng(game, '#f4f1e6'),
      });
      await photos.first().waitFor();
      assert.equal(await root.getAttribute('data-wallpaper'), 'custom');
      assert.equal(await root.getAttribute('data-ink'), 'dark');
      assert.equal(await game.locator('.game-center > .gc-wallpaper-photo').count(), 1);
      assert.equal(await game.locator('.gc-wallpaper-photo-status[role="alert"]').count(), 0);

      await upload.setInputFiles({
        name: 'night.png',
        mimeType: 'image/png',
        buffer: await solidPng(game, '#101828'),
      });
      await game.waitForFunction(
        () => document.querySelectorAll('[data-wallpaper-option^="photo:"]').length === 2,
      );
      assert.equal(await root.getAttribute('data-ink'), 'light');
      assert.equal(await photos.nth(1).getAttribute('aria-checked'), 'true');
      assert.match((await photos.nth(1).textContent()) ?? '', /night/);
      await game.keyboard.press('Escape');
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });

      // 打开期间只有语言初始化那一次被拒绝调用，不出现背景层或插件接口的被拒请求。
      await game.waitForTimeout(500);
      const rejected = [...stderr.slice(before).matchAll(HANDLER_ERROR)].map((match) => match[1]);
      assert.deepEqual(
        rejected.filter((channel) => channel !== 'limea:first-launch:get'),
        [],
      );

      // 已放开的只读接口可用；其他模块的接口一律拒绝。
      await game.evaluate(async () => {
        await window.limea.getAppearanceSettings();
        await window.limea.getSystemLanguage();
        await window.limea.getWindowState();
      });
      const results = await game.evaluate(async () => {
        const attempt = async (call: () => Promise<unknown>) => {
          try {
            await call();
            return 'allowed';
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        return {
          sessions: await attempt(() => window.limea.listSessions()),
          plugins: await attempt(() => window.limea.getPluginSettings()),
          terminal: await attempt(() =>
            window.limea.terminalRequest({} as Parameters<DesktopApi['terminalRequest']>[0]),
          ),
          characters: await attempt(() => window.limea.getCharacterSettings()),
          openGameCenter: await attempt(() => window.limea.openGameCenter()),
        };
      });
      for (const [name, message] of Object.entries(results))
        assert.match(message, REQUEST_SOURCE, `${name} 应被拒绝`);
      // 证明上面的“无被拒请求”检查确实能从主进程输出里看到拒绝记录。
      await game.waitForTimeout(200);
      assert.ok(
        [...stderr.slice(before).matchAll(HANDLER_ERROR)].some(
          (match) => match[1] === 'limea:chat:list-sessions',
        ),
        '主进程输出中应能看到被拒绝的处理器记录',
      );

      // 游戏中心窗口的最大化按发送方执行，不动主窗口。
      const maximized = await game.evaluate(() => window.limea.toggleMaximizeWindow());
      assert.equal(maximized.isMaximized, true);
      assert.equal(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some(
            (window) => !window.webContents.getURL().includes('surface=') && window.isMaximized(),
          ),
        ),
        false,
      );
      const restored = await game.evaluate(() => window.limea.toggleMaximizeWindow());
      assert.equal(restored.isMaximized, false);

      // 主窗口的最大化切换保持原行为。
      assert.equal(
        (await main.evaluate(() => window.limea.toggleMaximizeWindow())).isMaximized,
        true,
      );
      assert.equal(
        (await main.evaluate(() => window.limea.toggleMaximizeWindow())).isMaximized,
        false,
      );

      // 设置尺寸后关闭：主窗口与应用不受影响，重新打开时沿用尺寸。
      const bounds = await application.evaluate(({ BrowserWindow, screen }) => {
        const target = BrowserWindow.getAllWindows().find((window) =>
          window.webContents.getURL().includes('surface=game-center'),
        );
        const area = screen.getPrimaryDisplay().workArea;
        const next = {
          x: area.x + 40,
          y: area.y + 40,
          width: Math.min(1000, area.width - 80),
          height: Math.min(700, area.height - 80),
        };
        target?.setBounds(next);
        return next;
      });
      const closed = game.waitForEvent('close');
      await game.evaluate(() => window.limea.closeWindow());
      await closed;
      assert.equal(await windowCount(application), 1);
      assert.equal(application.process().exitCode, null);

      // 重开后照片仍在且保持选用；删除选用中的照片后回到默认墙纸。
      const reopened = await openGameCenter(application, main);
      const reopenedRoot = reopened.locator('.game-center');
      await reopened.locator('.game-center > .gc-wallpaper-photo').waitFor();
      assert.equal(await reopenedRoot.getAttribute('data-wallpaper'), 'custom');
      assert.equal(await reopenedRoot.getAttribute('data-ink'), 'light');
      await reopened.locator('.gc-dock-item[data-launch-id="settings"]').click();
      const reopenedPhotos = reopened.locator('[data-wallpaper-option^="photo:"]');
      await reopenedPhotos.nth(1).waitFor();
      await reopened.locator('.gc-wallpaper-photo-option').nth(1).hover();
      await reopened.locator('[data-wallpaper-remove]').nth(1).click();
      await reopened.waitForFunction(
        () => document.querySelectorAll('[data-wallpaper-option^="photo:"]').length === 1,
      );
      assert.equal(await reopenedRoot.getAttribute('data-wallpaper'), 'lime');
      assert.equal(await reopened.locator('.game-center > .gc-wallpaper-photo').count(), 0);
      await reopened.keyboard.press('Escape');
      await reopened.waitForSelector('.gc-app-layer', { state: 'detached' });
      assert.deepEqual(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .find((window) => window.webContents.getURL().includes('surface=game-center'))
            ?.getBounds(),
        ),
        bounds,
      );
      assert.ok(reopened);

      const exited = once(application.process(), 'exit');
      await application.evaluate(({ app }) => app.quit());
      const [code] = await exited;
      assert.equal(code, 0);
      await application.close();
      application = undefined;
    } finally {
      await application?.close().catch(() => undefined);
      await rm(userData, { recursive: true, force: true });
    }
  },
);

// Two completed rounds from the public save format. No renderer hooks or model calls.
async function checkJourneyFeedback(game: Page, application: ElectronApplication) {
  const shots = process.env.LIMEA_JOURNEY_SHOTS;
  const shot = async (name: string, ms = 560) => {
    if (!shots) return;
    await delay(ms);
    await game.screenshot({ path: join(shots, 'c16-' + name + '.png'), scale: 'css' });
  };
  const commands = [
    -2, 2, 1, 0, 0, -3, 2, 2, 0, 0, -3, 2, 4, 0, 0, -3, 2, 5, 0, 0, -2, 2, 2, 0, -3, 2, 3, 0, 0, -3,
    2, 2, 0, 0, -3, 2, 5, 0, 0,
  ];
  await game.evaluate((steps) => {
    const save = {
      version: 1,
      map: 'silicon-valley',
      seed: 37,
      time: Date.now(),
      names: ['Doubao', 'Grok', 'GPT', 'Claude'],
      limit: 10,
      initial: 3600,
      pace: 1,
      auto: false,
      commands: steps,
    };
    globalThis.localStorage.setItem(
      'limea.compute-journey.valley.3',
      JSON.stringify({ ...save, seed: 1600, commands: [] }),
    );
    globalThis.localStorage.setItem(
      'limea.compute-journey.valley.1',
      JSON.stringify({ ...save, seed: 1, commands: [-2, 2, 3, 0] }),
    );
    for (const slot of [0, 2])
      globalThis.localStorage.setItem('limea.compute-journey.valley.' + slot, JSON.stringify(save));
  }, commands);
  const click = async (selector: string) => game.locator(selector).click();
  const walk = async (count: number) => {
    await click('#reason');
    await game.locator('.ct-options button').nth(2).click();
    await game
      .locator('.ct-options button')
      .nth(count - 1)
      .click();
    await game.waitForSelector('#tokenStage:not([hidden])');
    await game.keyboard.press('Escape');
  };
  await click('.game-tile[data-game-id="estate-tycoon"]');
  await click('#resumeTrip');
  await game.waitForSelector('#ledger[data-turns="8"]');
  assert.equal(await game.locator('#nodeFee').count(), 0);
  assert.equal(await game.locator('.lot-flag').count(), 7);
  const firstLot = game.locator('.lot-flag').first();
  const myInk = await game
    .locator('#ledger [data-player="Doubao"]')
    .evaluate((row) => (row as HTMLElement).style.getPropertyValue('--seat'));
  assert.equal(myInk, '#7651ef');
  assert.match(await firstLot.innerText(), /^我/);
  assert.equal(
    await firstLot.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--owner')),
    myInk,
  );
  await shot('lots', 2550);
  await click('#plus');
  await shot('stamp', 900);
  await walk(1);
  const fee = game.locator('#nodeFee');
  await fee.waitFor();
  const payment = await fee.innerText();
  assert.match(payment, /Doubao[\s\S]*−160 T/);
  assert.match(payment, /Claude[\s\S]*\+160 T/);
  await shot('fee', 440);
  await fee.waitFor({ state: 'detached' });
  await game.waitForSelector('#roll:enabled');
  await click('#head');
  await click('#tripHome');
  await click('#loadTrips');
  await click('[data-load="2"]');
  await click('#confirmTrip');
  await game.waitForSelector('#roll:enabled');
  await walk(4);
  const backs = game.locator('.draw-back');
  await backs.first().waitFor();
  assert.equal(await backs.count(), 5);
  await game.mouse.move(20, 200);
  await shot('home');
  await backs.nth(1).click();
  await backs.nth(3).click();
  assert.equal(await game.locator('.draw-picked').count(), 2);
  assert.equal(await game.locator('.ct-card').count(), 0);
  await shot('picking');
  await backs.nth(2).click();
  const hand = game.locator('button.ct-card');
  await hand.first().waitFor();
  assert.deepEqual(await hand.evaluateAll((els) => els.map((el) => el.getAttribute('data-id'))), [
    'C10-03',
    'C10-07',
    'C10-02',
  ]);
  await shot('hand');
  await hand.last().click();
  await game.waitForSelector('#promptSave');
  assert.equal(await backs.count(), 0);
  assert.equal(await game.locator('.ct-card').getAttribute('data-id'), 'C10-02');
  await click('#promptSave');
  await click('#tripHome');
  await click('#loadTrips');
  await click('[data-load="3"]');
  await click('#confirmTrip');
  await game.waitForSelector('#roll:enabled');
  await game.emulateMedia({ reducedMotion: 'reduce' });
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().includes('surface=game-center'))!
      .setContentSize(840, 560),
  );
  await walk(4);
  await backs.first().waitFor();
  assert.equal(await backs.first().evaluate((b) => getComputedStyle(b).animationName), 'none');
  await shot('small');
  await game.keyboard.press('Escape');
  await game.waitForSelector('.ct-total');
  assert.match(await game.locator('.ct-card').innerText(), /电源不够大/);
  assert.equal(await game.locator('#ledger').getAttribute('data-turns'), '0');

  // A saved offer must not replay the draw. Declining must not start the rig.
  async function loadOffer() {
    await click('#promptSave');
    await click('#tripHome');
    await click('#loadTrips');
    await click('[data-load="1"]');
    await click('#confirmTrip');
    await game.waitForSelector('#promptSave');
    assert.match(await game.locator('.ct-sheet').innerText(), /装入槽位 1/);
  }
  await loadOffer();
  await game.locator('.ct-options button').first().click();
  await game.waitForSelector('.ws-waiting .ws-auto:enabled');
  // Reduced motion still requires an explicit installation decision.
  await game.keyboard.press('Enter');
  await game.waitForSelector('.ct-total');
  assert.equal(await game.locator('.ws-machine').count(), 0);
  await game.emulateMedia({ reducedMotion: 'no-preference' });
  await loadOffer();
  await game.locator('.ct-options button').last().click();
  assert.equal(await game.locator('.ws-machine').count(), 0);
  await game.waitForSelector('.ct-total');
  await loadOffer();
  const savedCommands = () =>
    game.evaluate(
      () =>
        JSON.parse(globalThis.localStorage.getItem('limea.compute-journey.valley.0')!)
          .commands as number[],
    );
  const before = await savedCommands();
  const price = await game.locator('.ct-funds').innerText();
  const beginDrag = async (offset: number) => {
    const card = await game.locator('.ws-new').boundingBox();
    const slot = await game.locator('.ws-socket').boundingBox();
    assert.ok(card && slot);
    await game.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
    await game.mouse.down();
    await game.mouse.move(slot.x + slot.width * (0.5 + offset), slot.y + slot.height / 2, {
      steps: 6,
    });
  };
  await game.locator('.ct-options button').first().click();
  await game.waitForSelector('#cardTable.ws-waiting[open]');
  await beginDrag(0.4);
  await game.mouse.up();
  assert.match(await game.locator('.ws-ticket').innerText(), /再拖一次/);
  assert.deepEqual(await savedCommands(), before);
  await click('.ws-back');
  await game.locator('.ct-options button').first().click();
  await beginDrag(0);
  await game.waitForSelector('.ws-target');
  await game.keyboard.press('Escape');
  await game.mouse.up();
  assert.equal(await game.locator('.ct-funds').innerText(), price);
  assert.deepEqual(await savedCommands(), before);
  await game.locator('.ct-options button').first().click();
  await beginDrag(0);
  await game.waitForSelector('.ws-target');
  assert.deepEqual(await savedCommands(), before);
  await game.mouse.up();
  await game.waitForSelector('#cardTable.ws-install[data-phase="4"]');
  assert.deepEqual(await savedCommands(), [...before, 0]);
  assert.equal(await game.locator('.ws-live').innerText(), '已通电');
  assert.match(await game.locator('.ws-ticket').innerText(), /200 → 500/);
  await shot('rig-small', 320);
  await game.keyboard.press('Escape');
  await game.waitForSelector('.ct-total');
  const balance = await game.locator('.ct-funds').innerText();
  await click('#promptSave');
  await click('#tripHome');
  await click('#resumeTrip');
  await game.waitForSelector('.ct-total');
  assert.equal(await game.locator('.ct-funds').innerText(), balance);
  assert.equal(await game.locator('.ws-machine').count(), 0);

  // A computer arriving at NVIDIA accepts the offer without a drag or a click.
  await click('#promptSave');
  await game.evaluate(() => {
    const key = 'limea.compute-journey.valley.1';
    const save = JSON.parse(globalThis.localStorage.getItem(key)!);
    save.commands = [-2, 2, 1, 0, 1, -3, 2, 3];
    globalThis.localStorage.setItem(key, JSON.stringify(save));
  });
  await click('#tripHome');
  await click('#loadTrips');
  await click('[data-load="1"]');
  await click('#confirmTrip');
  await game.waitForSelector('#cardTable.ws-cpu.ws-install[open]');
  assert.equal(await game.locator('.ws-auto,.ws-waiting').count(), 0);
  await game.waitForSelector('#ledger[data-turns="2"]');
  assert.equal(await game.locator('#ledger [data-player="Grok"] strong').innerText(), '500');
}

const journeyPack = process.env.LIMEA_JOURNEY_PACK;
test(
  '游戏资源管理器 · 选择目录、模拟镜像暂停、重进续传和校验',
  {
    skip: !journeyPack,
    timeout: 65000,
  },
  async (t) => {
    const contents = await readFile(journeyPack!);
    if (contents.length !== editions[0].bytes) {
      t.skip('仅对在线当前版执行');
      return;
    }
    const userData = await mkdtemp(join(tmpdir(), 'limea-resource-ui-'));
    const env = launcherEnvironment({
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    });
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const requests: (string | undefined)[] = [];
    const mirror = createServer((req, res) => {
      requests.push(req.headers.range);
      const start = Number(req.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0);
      if (!start) {
        res.writeHead(200, { 'Content-Length': contents.length });
        res.write(contents.subarray(0, 1024 * 1024));
        const timer = setTimeout(
          () => res.write(contents.subarray(1024 * 1024, 2 * 1024 * 1024)),
          320,
        );
        res.on('close', () => clearTimeout(timer));
        return;
      }
      res.writeHead(206, {
        'Content-Length': contents.length - start,
        'Content-Range': `bytes ${start}-${contents.length - 1}/${contents.length}`,
      });
      res.end(contents.subarray(start));
    });
    mirror.listen(0, '127.0.0.1');
    await once(mirror, 'listening');
    const address = mirror.address();
    assert.ok(address && typeof address !== 'string');
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({ executablePath: electronPath, args: [project], env });
      const page = await openGameCenter(app, await app.firstWindow());
      await app.evaluate(
        ({ dialog }, { url, folder }) => {
          const native = globalThis.fetch;
          globalThis.fetch = (input, init) =>
            String(input).includes('/game-packs/compute-journey/')
              ? native(url, init)
              : native(input, init);
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
        },
        { url: 'http://127.0.0.1:' + address.port, folder: userData },
      );
      const enter = () => page.locator('.game-tile[data-game-id="estate-tycoon"]').click();
      await enter();
      await page.click('[data-action=choose-pack-folder]');
      await page
        .locator('.gc-pack-tools small')
        .filter({ hasText: 'LimeA-compute-journey-' })
        .waitFor();
      await page.click('[data-action=download-pack]');
      await page.waitForFunction(
        () =>
          Number(document.querySelector('.gc-pack-download progress')?.getAttribute('value')) > 0,
      );
      await page.click('[data-action=pause-download]');
      await page.locator('[data-action=discard-download]').waitFor();
      const bytes = Number(await page.locator('.gc-pack-download progress').getAttribute('value'));
      assert.ok(bytes > 0 && bytes < contents.length);
      await page.keyboard.press('Escape');
      await page.locator('.gc-app-layer').waitFor({ state: 'detached' });
      await enter();
      await page.locator('[data-action=discard-download]').waitFor();
      assert.equal(
        Number(await page.locator('.gc-pack-download progress').getAttribute('value')),
        bytes,
      );
      await page.click('[data-action=download-pack]');
      await page.click('#lobbyPack');
      assert.deepEqual(requests, [undefined, 'bytes=' + bytes + '-']);
      await page.click('[data-action=verify-pack]');
      await page.waitForSelector('.cj-install [role=status]');
      assert.equal(await page.locator('.cj-install [role=alert]').count(), 0);
    } finally {
      mirror.closeAllConnections();
      mirror.close();
      await app?.close().catch(() => {});
      await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    }
  },
);

test(
  '算力之旅 · 安装、使用本机副本、拒绝坏包、重启与卸载',
  {
    skip: journeyPack ? false : '未指定 LIMEA_JOURNEY_PACK',
    timeout: 150_000,
  },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-journey-'));
    const env = launcherEnvironment({
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    });
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    const launch = async () => {
      app = await electron.launch({ executablePath: electronPath, args: [project], env });
      const main = await app.firstWindow();
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');
      const page = await openGameCenter(app, main);
      await app.evaluate(({ BrowserWindow }) => {
        const center = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().includes('surface=game-center'),
        )!;
        center.unmaximize();
        center.setContentSize(1150, 748);
      });
      return page;
    };
    const tile = '.game-tile[data-game-id="estate-tycoon"]';
    const dock = '[data-launch-id="dock:estate-tycoon"] img';
    const input = '.cj-install input';
    const exit = async (game: Page) => {
      await game.keyboard.press('Escape');
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });
    };
    try {
      const file = join(userData, 'trial.limeajourney');
      await copyFile(journeyPack!, file);
      const { size } = await stat(file);
      const edition = editions.find((entry) => entry.bytes === size);
      assert.ok(edition);
      const defaultTrack = 'music' in edition ? edition.music.name : null;
      const checkDefaultTrack = async (page: Page) => {
        await page.waitForSelector('.jl-track .jl-yellow:enabled');
        assert.equal(await page.locator('.jl-track strong').getAttribute('title'), defaultTrack);
        assert.equal(await page.locator('.jl-track .jl-link').count(), 0);
        if (defaultTrack)
          assert.match(await page.locator('.jl-track small').innerText(), /随包默认/);
      };
      const game = await launch();
      // The launcher artwork is bundled with the host, independent of the map pack.
      const icon = await game.locator(tile + ' img').getAttribute('src');
      assert.ok(icon);
      const checkIcons = async (page: Page) => {
        for (const selector of [tile + ' img', dock]) {
          await page.waitForSelector(selector);
          assert.equal(await page.locator(selector).getAttribute('src'), icon);
        }
      };
      await game.locator(tile).click();
      await game.waitForSelector('.cj-primary:enabled');
      await game.locator(input).setInputFiles(file);
      await game.waitForSelector('#newTrip,#roll:enabled');
      const match = await game.locator('#newTrip').count();
      if (match) {
        assert.equal(await game.locator('#scene').count(), 0);
        await game.locator('#soundSettings').click();
        await checkDefaultTrack(game);
        assert.equal(await game.locator('#musicSwitch').getAttribute('aria-pressed'), 'true');
        await game.locator('.jl-back').click();
        await game.locator('#newTrip').click();
        assert.equal(await game.locator('.mt-list button').count(), 12);
        await game.locator('[data-role="Kimi"]').click();
        await game.locator('#matchStart').click();
        await game.waitForSelector('#roll:enabled');
      }
      await rm(file);
      const journal = (await game.locator('.cj-root[data-journal]').count()) === 1;
      const hasWordmark = (page: Page) =>
        page
          .locator('.gc-statusbar-title')
          .evaluate((el) => getComputedStyle(el).backgroundImage.includes('data:image/svg+xml'));
      assert.equal(await hasWordmark(game), journal);
      assert.equal(await game.locator('#labels .tag').count(), 15);
      const screen = await game.locator('#scene').boundingBox();
      assert.ok(screen);
      if (match) {
        assert.match(await game.locator('#ledger').innerText(), /Kimi/);
        assert.equal(await game.locator('#ledger div').count(), 4);
      } else {
        await game.mouse.click(screen.x + screen.width * 0.47, screen.y + screen.height * 0.59);
        await game.locator('#down').click();
        assert.match(await game.locator('#details').innerText(), /数据中心/);
        await game.locator('#up').click();
        assert.match(await game.locator('#details').innerText(), /智算大厦/);
        await game.keyboard.press('Escape');
      }
      await game.locator('#companies').click();
      await game.locator('#vendors [data-key=NVIDIA]').click();
      assert.match(await game.locator('#details').innerText(), /NVIDIA/);
      await game.keyboard.press('Escape');
      if (await game.locator('#visit').count()) {
        await game.locator('#reason').click();
        await game.locator('.ct-options button').nth(2).click();
        await game.locator('.ct-options button').nth(3).click();
        await game.waitForSelector('#tokenStage:not([hidden])');
        await game.keyboard.press('Escape');
        if (match) {
          const deck = game.locator('.draw-back');
          await deck.first().waitFor();
          assert.equal(await game.locator('.ct-card').count(), 0);
          const shots = process.env.LIMEA_JOURNEY_SHOTS;
          if (shots) {
            await delay(620);
            await game.screenshot({ path: join(shots, 'c16-hardware.png'), scale: 'css' });
          }
          await deck.nth(2).click();
        }
        await game.waitForSelector('#cardTable[open] .ct-card');
        assert.match(await game.locator('#ct-title').innerText(), /NVIDIA/);
        if (match) {
          const card = await game.locator('.ct-card').innerText();
          const funds = await game.locator('.ct-funds').innerText();
          await game.locator('#promptSave').click();
          await game.locator('[data-save="1"]').click();
          await game.locator('#tripHome').click();
          await game.locator('#loadTrips').click();
          await game.locator('[data-load="1"]').click();
          await game.locator('#confirmTrip').click();
          await game.waitForSelector('#promptSave');
          assert.equal(await game.locator('.ct-card').innerText(), card);
          assert.equal(await game.locator('.ct-funds').innerText(), funds);
        }
        if (!(await game.locator('.ct-total').count()))
          await game.locator('.ct-options button').last().click();
        await game.locator('.ct-options button').click();
        if (match) {
          await game.locator('#pace').click();
          await game.locator('#pace').click();
          await game.waitForSelector('#ledger[data-turns="4"]');
          await game.locator('#visit').click();
          await game.waitForSelector('.mt-results', { timeout: 60000 });
          assert.equal(await game.locator('[data-rank]').count(), 4);
          await game.locator('#matchHistory').click();
          assert.equal(await game.locator('[data-turn]').count(), 120);
          assert.equal(await game.locator('[data-turn="30"]').count(), 4);
          await game.locator('.mt-records').waitFor();
          await game.locator('#cardTable .ct-close').click();
          await game.locator('#playAgain').click();
          await game.locator('#matchStart').click();
          await game.waitForSelector('#ledger[data-turns="0"]');
        } else {
          await game.locator('#visit').click();
          await game.locator('[data-company="DeepSeek"]').click();
          const hand = game.locator('button.ct-card');
          await hand.first().waitFor();
          assert.equal(
            new Set(await hand.evaluateAll((list) => list.map((el) => el.getAttribute('data-id'))))
              .size,
            3,
          );
          await game.keyboard.press('Escape');
          await game.keyboard.press('r');
          assert.equal(await hand.count(), 3);
          await hand.first().click();
          if (!(await game.locator('.ct-total').count()))
            await game.locator('.ct-options button').first().click();
          await game.locator('.ct-options button').click();
          await game.locator('#ledger').click();
          assert.match(await game.locator('#cardTable').innerText(), /第 58 格/);
          await game.keyboard.press('Escape');
          await game.locator('#help').click();
          await game.locator('#reset').click();
          assert.match(await game.locator('#ledger').innerText(), /2,400 T/);
        }
      } else {
        await game.locator('#roll').click();
        await game.waitForSelector('#tokenStage:not([hidden])');
        await game.keyboard.press('Escape');
      }
      await game.waitForSelector('#roll:enabled');
      await game.locator('#crossing').click();
      await game.waitForSelector('#mainlight[data-status]');
      await game.locator('#head').click();
      if (match) await game.locator('#gamePack').click();
      assert.equal(await game.locator('.cj-sheet header span').innerText(), edition.label);
      const damaged = await readFile(journeyPack!);
      damaged[0] = damaged[0]! ^ 1;
      await game.locator(input).setInputFiles({
        name: 'bad.limeajourney',
        mimeType: 'application/octet-stream',
        buffer: damaged,
      });
      await game.waitForSelector('.cj-install [role=alert]');
      await game.keyboard.press('Escape');
      await game.waitForSelector('#scene');
      if (match) {
        await game.keyboard.press('Escape');
        await game.locator('#tripHome').click();
        await game.locator('#resumeTrip').waitFor();
        await game.locator('#soundSettings').click();
        await game.locator('[data-listen="4"]').click();
        await game.locator('#soundSwitch').click();
        assert.equal(await game.locator('[data-listen]:disabled').count(), 6);
        await game.locator('#soundSwitch').click();
        // Use an existing short effect as the test track. Keep it muted.
        await game.locator('#musicSwitch').click();
        const music = game.locator('#journeyMusic');
        await music.setInputFiles(
          join(project, 'src/ui/default/assets/game-center/compute-journey/sfx/ready.ogg'),
        );
        await game.waitForSelector('.jl-track strong[title="ready.ogg"]');
        await music.setInputFiles({
          name: 'bad.wav',
          mimeType: 'audio/wav',
          buffer: Buffer.from('broken'),
        });
        await game.waitForSelector('.jl-track [role="alert"]');
        assert.equal(await game.locator('.jl-track strong').textContent(), 'ready.ogg');
        await game.locator('.jl-back').click();
      }
      await exit(game);
      assert.equal(await hasWordmark(game), false);
      await checkIcons(game);
      await app!.close();
      const restored = await launch();
      await restored.locator(tile).click();
      if (match) {
        await restored.locator('#soundSettings').click();
        await restored.waitForSelector('.jl-track strong[title="ready.ogg"]');
        assert.equal(await restored.locator('#musicSwitch').getAttribute('aria-pressed'), 'false');
        assert.equal(
          await restored.locator('.jl-track .jl-link').textContent(),
          defaultTrack ? '恢复默认' : '移除',
        );
        await restored.locator('.jl-track .jl-link').click();
        await restored.waitForSelector('.jl-track .jl-link', { state: 'detached' });
        await checkDefaultTrack(restored);
        assert.equal(await restored.locator('#musicSwitch').getAttribute('aria-pressed'), 'false');
        await restored.locator('#musicSwitch').click();
        await restored.locator('.jl-back').click();
        await restored.locator('#resumeTrip').click();
      }
      await restored.waitForSelector('#roll:enabled');
      assert.equal(await restored.locator('#scene').count(), 1);
      assert.equal(await hasWordmark(restored), journal);
      await restored.locator('#head').click();
      if (match) await restored.locator('#gamePack').click();
      await restored.locator('.cj-actions button').last().click();
      await restored.locator('.cj-danger').click();
      await restored.waitForSelector('.cj-primary:enabled');
      await restored.waitForSelector('.cj-map', { state: 'detached' });
      await exit(restored);
      await checkIcons(restored);
      await restored.locator(tile).click();
      await restored.waitForSelector('.cj-primary:enabled');
      await restored.locator(input).setInputFiles(journeyPack!);
      await restored.waitForSelector(match ? '#resumeTrip' : '#roll:enabled');
      if (match) {
        await restored.locator('#soundSettings').click();
        await checkDefaultTrack(restored);
        await restored.locator('.jl-back').click();
        await restored.locator('#loadTrips').click();
        await restored.locator('[data-delete="1"]').click();
        await restored.locator('#confirmTrip').click();
        assert.equal(await restored.locator('[data-load="1"]').count(), 0);
        assert.equal(await restored.locator('[data-load="0"]').count(), 1);
        await restored.keyboard.press('Escape');
        await restored.waitForSelector('#resumeTrip');
        await exit(restored);
        await checkJourneyFeedback(restored, app!);
      }
    } finally {
      await app?.close().catch(() => undefined);
      await rm(userData, { recursive: true, force: true });
    }
  },
);
test(
  '算力之旅 · 三席独立模型、互相接话、存档与本地接管',
  {
    skip: process.env.LIMEA_JOURNEY_COMPANIONS !== '1' || !journeyPack,
    timeout: 150000,
  },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'limea-journey-crew-'));
    const shots = process.env.LIMEA_JOURNEY_SHOTS;
    const requests: { seat: number; text: string }[] = [];
    let releaseLine!: () => void;
    const holdLine = new Promise<void>((done) => {
      releaseLine = done;
    });
    const comment = '说好一起省着点，你都快把街区买下来了！';
    const lines = [
      '先占一块地，谁也别跟我抢！',
      '你忙着圈地，我先去英伟达装个机。',
      '你俩慢慢卷，我在隔壁收调用费。',
    ];
    const server = createServer(async (req, res) => {
      const body: Buffer[] = [];
      for await (const chunk of req) body.push(Buffer.from(chunk));
      const text = Buffer.concat(body).toString('utf8');
      const seat = Number(req.headers.authorization?.slice(-1));
      requests.push({ seat, text });
      const choice = text.includes('选择推理模式') ? [4, 6, 5][seat - 1] : 1;
      const say = lines[seat - 1];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const protocol = req.url?.endsWith('/responses') ? 'responses' : 'chat-completions';
      if (text.includes('本轮行动和收支均已结算')) {
        await holdLine;
        if (!res.destroyed)
          res.end(protocolStream(protocol, { reasoning: '模拟推理', chunks: [comment] }));
        return;
      }
      const chunks = [JSON.stringify({ choice, say })];
      if (requests.length === 1) {
        // One reasoning frame, then finish after both the old 15s and 18s deadlines.
        const stream = protocolStream(protocol, { reasoning: '模拟推理', chunks });
        const split = stream.indexOf('data: ', stream.indexOf('reasoning_content') + 1);
        res.write(stream.slice(0, split));
        await delay(19_500);
        if (!res.destroyed) res.end(stream.slice(split));
        return;
      }
      res.end(protocolStream(protocol, { chunks }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = 'http://127.0.0.1:' + address.port + '/v1';
    let app: ElectronApplication | undefined;
    try {
      const env = launcherEnvironment({
        LIMEA_USER_DATA_DIR: dir,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
      });
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      app = await electron.launch({ executablePath: electronPath, args: [project], env });
      const main = await app.firstWindow();
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');
      await main.evaluate(async (baseURL) => {
        const api = window.limea;
        const channel = (await api.listModelServices())
          .flatMap((v) => v.channels)
          .find((v) => v.providerId === 'deepseek')!;
        const offeringId = channel.models.find(
          (o) => o.apiModelId === 'deepseek-flash',
        )!.offeringId;
        for (const n of [1, 2, 3])
          await api.saveModelSettings({
            name: '本地测试 ' + n,
            makeActive: true,
            protocol: n === 2 ? 'responses' : 'chat-completions',
            providerId: channel.providerId,
            defaultOfferingId: offeringId,
            models: [
              {
                offeringId,
                settings: { maxOutputTokens: 512 },
                metadata: { input: { image: false } },
              },
            ],
            apiKey: 'journey-test-' + n,
            baseURL,
          });
      }, url);
      const game = await openGameCenter(app, main);
      game.setDefaultTimeout(16000);
      const errors: string[] = [];
      game.on('pageerror', (e) => errors.push(e.message));
      if (shots)
        game.on('console', (m) => {
          if (m.type() === 'error') console.log(m.text().slice(0, 180));
        });
      await app.evaluate(({ BrowserWindow }) => {
        const center = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().includes('surface=game-center'),
        )!;
        center.unmaximize();
        center.setContentSize(1150, 748);
      });
      const shot = async (name: string) => {
        if (!shots) return;
        await game.mouse.move(5, 100);
        await game.waitForTimeout(440);
        await game.screenshot({ path: join(shots, 'c14-' + name + '.png'), scale: 'css' });
      };
      const click = async (selector: string) => game.locator(selector).click();
      try {
        await click('.game-tile[data-game-id="estate-tycoon"]');
        await game.waitForSelector('.cj-primary:enabled');
        await game.locator('.cj-install input').setInputFiles(journeyPack!);
        await click('#newTrip');
        await game.locator('.jl-choice').first().locator('button').first().click();
        await game.locator('.jl-choice').last().locator('button').last().click();
        await click('#chooseCrew');
        await game.waitForSelector('select[data-model="1"] optgroup', { state: 'attached' });
        const profiles = await game.evaluate(async () => {
          const r = await window.limea.gameCenterRequest({ op: 'character-models' });
          if (r.op !== 'character-models') throw Error('missing models');
          return r.profiles;
        });
        assert.equal(profiles.length, 3);
        for (const i of [1, 2, 3]) {
          const profile = profiles.find((p) => p.name === '本地测试 ' + i)!;
          await game
            .locator('[data-model="' + i + '"]')
            .selectOption(JSON.stringify([profile.profileId, profile.models[0]!.offeringId]));
        }
        assert.match(await game.locator('.jl-talk').innerText(), /30 次/);
        for (const i of [1, 2, 3]) {
          const mode = game.locator('[data-seat-mode="' + i + '"]');
          assert.equal(await mode.inputValue(), 'chat');
          await mode.selectOption('auto');
        }
        await shot('models');
        if (shots) {
          const resize = async (width: number, height: number) => {
            await app!.evaluate(
              ({ BrowserWindow }, sz) =>
                BrowserWindow.getAllWindows()
                  .find((w) => w.webContents.getURL().includes('surface=game-center'))!
                  .setContentSize(sz.width, sz.height),
              { width, height },
            );
          };
          await resize(840, 560);
          await shot('small');
          await resize(1150, 748);
        }
        await click('#crewDone');
        await shot('setup');
        await click('#matchStart');
        await shot('confirm');
        assert.equal(requests.length, 0);
        await click('#confirmTrip');
        await game.locator('#tableInput').fill('这局谁先冲英伟达？');
        await game.locator('#tableInput').press('Enter');
        assert.equal(requests.length, 0);
        await click('#reason');
        await game.locator('.ct-options button').nth(2).click();
        await game.locator('.ct-options button').nth(1).click();
        await game.waitForSelector('#tokenStage:not([hidden])');
        await game.keyboard.press('Escape');
        await game.waitForSelector('#promptSave');
        await game.locator('.ct-options button').last().click();
        await game
          .locator('#tableState')
          .filter({ hasText: '已等待 15 秒' })
          .waitFor({ timeout: 30_000 });
        assert.equal(requests.length, 1);
        assert.ok(await game.locator('#skipDecision').isVisible());
        await shot('waiting');
        await game.waitForSelector('#ledger[data-turns="4"]', { timeout: 30_000 });
        await shot('chat');
        const text = await game.locator('#tableLines').innerText();
        assert.doesNotMatch(text, /电脑代打|模拟推理/);
        assert.deepEqual([...new Set(requests.map((r) => r.seat))], [1, 2, 3]);
        assert.ok(requests[0]?.text.includes('这局谁先冲英伟达'));
        assert.ok(requests.find((r) => r.seat === 2)?.text.includes(lines[0]!));
        assert.ok(requests.find((r) => r.seat === 3)?.text.includes(lines[1]!));
        for (const line of lines) assert.ok(text.includes(line), text);
        assert.ok(requests.length >= 5 && requests.length <= 9);
        await click('#head');
        await click('#tripHome');
        await click('#resumeTrip');
        await click('#confirmTrip');
        await game.waitForSelector('#ledger[data-turns="4"]');
        assert.equal(await game.locator('#tableLines').innerText(), text);
        const before = requests.length;
        await click('#stopModels');
        await click('#visit');
        await game.waitForSelector('.mt-results', { timeout: 60000 });
        assert.equal(requests.length, before);

        // A held comment must not block the autonomous seat, local seat or next human turn.
        await click('#playAgain');
        await game.locator('.jl-choice').first().locator('button').first().click();
        await game.locator('.jl-choice').last().locator('button').last().click();
        await click('#chooseCrew');
        for (const i of [1, 2]) {
          const p = profiles.find((p) => p.name === '本地测试 ' + i)!;
          await game
            .locator('[data-model="' + i + '"]')
            .selectOption(JSON.stringify([p.profileId, p.models[0]!.offeringId]));
        }
        await game.locator('[data-seat-mode="2"]').selectOption('auto');
        assert.match(await game.locator('.jl-talk').innerText(), /40 次/);
        await click('#tableTalk');
        assert.match(await game.locator('.jl-talk').innerText(), /30 次/);
        await click('#tableTalk');
        await shot('mixed');
        await click('#crewDone');
        await shot('mixed-setup');
        await click('#matchStart');
        assert.match(await game.locator('.jl-prompt').innerText(), /40 次/);
        await shot('modes-confirm');
        await click('#confirmTrip');
        await game.locator('#tableInput').fill('先说好，一起省着点！');
        await game.locator('#tableInput').press('Enter');
        await click('#reason');
        await game.locator('.ct-options button').nth(2).click();
        await game.locator('.ct-options button').nth(1).click();
        await game.waitForSelector('#tokenStage:not([hidden])');
        await game.keyboard.press('Escape');
        await game.waitForSelector('#promptSave');
        await game.locator('.ct-options button').first().click();
        await game.waitForSelector('#cardTable.ws-build[open][data-phase="stamp"]');
        assert.match(await game.locator('.ws-ticket').innerText(), /200 → 240/);
        await game.waitForSelector('#cardTable.ws-build[open][data-phase="ink"]');
        assert.equal(await game.locator('.ws-progress .lit').count(), 1);
        await click('.ws-skip');
        await game.waitForSelector('#ledger[data-turns="4"]');
        await game.waitForSelector('#roll:enabled');
        const mixed = requests.slice(before);
        assert.equal(mixed.filter((r) => r.seat === 1).length, 1);
        assert.ok(mixed.some((r) => r.seat === 2 && r.text.includes('选择推理模式')));
        assert.ok(!mixed.some((r) => r.seat === 3));
        const line = mixed.find((r) => r.seat === 1)!;
        assert.match(line.text, /本轮行动和收支均已结算/);
        assert.match(line.text, /一起省着点/);
        assert.doesNotMatch(line.text, /选择推理模式|plugin_0000000000000000_respond/);
        assert.equal(JSON.parse(line.text).tools, undefined);
        assert.doesNotMatch(
          await game.locator('#tableLines').innerText(),
          /说好一起省着点|电脑代打/,
        );
        releaseLine();
        await game.locator('#tableLines').getByText(comment).waitFor();
        assert.doesNotMatch(await game.locator('#tableLines').innerText(), /模拟推理|电脑代打/);
        assert.equal(await game.locator('.tm-bubble[data-live]').textContent(), comment);
        await shot('modes-chat');
        const settled = requests.length;
        await click('#head');
        await click('#tripHome');
        await click('#resumeTrip');
        await click('#confirmTrip');
        await game.waitForSelector('#ledger[data-turns="4"]');
        await game.locator('#tableLines').getByText(comment).waitFor();
        assert.equal(requests.length, settled);
        assert.equal(await game.locator('.tm-bubble[data-live]').count(), 0);
        assert.deepEqual(errors, []);
      } catch (e) {
        await shot('error');
        console.log(
          'seat requests',
          requests.map((r) => r.seat),
          errors,
        );
        throw e;
      }
    } finally {
      releaseLine();
      await app?.close().catch(() => undefined);
      server.closeAllConnections();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
