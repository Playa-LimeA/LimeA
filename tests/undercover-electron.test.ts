import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import type { ElectronApplication, Page } from 'playwright';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

const electronPath: string = createRequire(import.meta.url)('electron');
/** 设置后把关键画面截图存到这个目录，便于人工检查。 */
const shots = process.env.LIMEA_UNDERCOVER_SHOTS;

const VOTE_PRIORITY = ['小葵', '阿杰', '米拉', '阿柠'] as const;

/** 1 秒静音 WAV，作为假语音渠道返回的音频。 */
function silentWave() {
  const samples = 8_000;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8_000, 24);
  bytes.writeUInt32LE(16_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes.toString('base64');
}

/**
 * 假语音渠道：只替换主进程里游戏中心请求的朗读部分，其余请求原样转给真实处理器。
 * 后台的分流和权限由单元测试覆盖，这里验证窗口里的请求、事件、取音频和播放推进。
 */
async function fakeGameSpeech(app: ElectronApplication) {
  await app.evaluate(
    ({ ipcMain }, { channels, base64 }) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, input: unknown) => Promise<unknown>;
      const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, Handler>;
      const original = handlers.get(channels.gameCenterRequest)!;
      const stats = { speaks: 0, reads: 0, stops: 0, entries: [] as number[] };
      Reflect.set(globalThis, 'gameSpeechStats', stats);
      const issued = new Set<string>();
      ipcMain.removeHandler(channels.gameCenterRequest);
      ipcMain.handle(channels.gameCenterRequest, async (event, raw: unknown) => {
        const input = raw as {
          op: string;
          requestId?: string;
          game?: string;
          input?: { op: string; entryId?: number };
        };
        if (input.op === 'speech-voices') {
          const result = (await original(event, { op: 'list-characters' })) as {
            ok: boolean;
            value: { characters: { characterId: string }[] };
          };
          return {
            ok: true,
            value: {
              op: 'speech-voices',
              enabled: true,
              voices: Object.fromEntries(
                result.value.characters.map((item) => [item.characterId, '测试音色']),
              ),
            },
          };
        }
        if (input.op === 'game' && input.input?.op === 'speak') {
          stats.speaks++;
          stats.entries.push(input.input.entryId ?? 0);
          const requestId = crypto.randomUUID();
          issued.add(requestId);
          setTimeout(() => {
            if (!event.sender.isDestroyed())
              event.sender.send(channels.gameCenterEvent, {
                type: 'speech',
                event: { requestId, type: 'complete' },
              });
          }, 30);
          return { ok: true, value: { op: 'speech-accepted', requestId } };
        }
        if (input.op === 'speech-audio') {
          if (!input.requestId || !issued.delete(input.requestId))
            return { ok: false, code: 'game-speech-failed' };
          stats.reads++;
          return { ok: true, value: { op: 'speech-audio', base64, format: 'wav' } };
        }
        if (input.op === 'stop-speech') {
          stats.stops++;
          return { ok: true, value: { op: 'speech-stopped' } };
        }
        return original(event, raw);
      });
    },
    { channels: DESKTOP_IPC, base64: silentWave() },
  );
}

/** 静音并统计游戏窗口里真正开始播放的音频：朗读、背景音乐和音效。 */
async function watchAudio(page: Page) {
  await page.evaluate(() => {
    const stats = { playing: 0, sfx: 0, music: [] as string[], decodeErrors: 0 };
    Reflect.set(window, 'gameAudioStats', stats);
    // 音效走 Web Audio：统计真正开始播放的音源节点，并把输出静音。
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      stats.sfx++;
      return start.apply(this, args);
    };
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = function (
      this: BaseAudioContext,
      data: ArrayBuffer,
    ) {
      return decode.call(this, data).catch((error: unknown) => {
        stats.decodeErrors++;
        throw error;
      });
    } as typeof decode;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      this.muted = true;
      if (this.loop) stats.music.push(this.src.split('/').pop() ?? '');
      return play.call(this);
    };
    const host = window as unknown as { Audio: typeof Audio };
    const NativeAudio = host.Audio;
    host.Audio = function (src?: string) {
      const element = new NativeAudio(src);
      element.muted = true;
      element.addEventListener('playing', () => stats.playing++);
      return element;
    } as unknown as typeof Audio;
  });
}

async function checkAudio(page: Page, minimum: number) {
  await page.waitForFunction((minimum) => {
    const stats = Reflect.get(window, 'gameAudioStats');
    return stats.sfx >= minimum || stats.decodeErrors > 0;
  }, minimum);
  const stats = (await page.evaluate(() => Reflect.get(window, 'gameAudioStats'))) as {
    sfx: number;
    music: string[];
    decodeErrors: number;
  };
  assert.equal(stats.decodeErrors, 0, '内嵌的音效都能解码');
  assert.ok(stats.sfx >= minimum, `应至少播放 ${minimum} 次音效，实际 ${stats.sfx} 次`);
  assert.ok(
    stats.music.some((name) => name.startsWith('undercover')),
    `播放了谁是卧底的背景音乐（${stats.music.join('、')}）`,
  );
}

interface ChatRequestMessage {
  content?: string | Array<{ text?: string }>;
}

function flattenMessages(body: string): string {
  try {
    const parsed = JSON.parse(body) as { messages?: ChatRequestMessage[] };
    if (!Array.isArray(parsed.messages)) return body;
    return parsed.messages
      .map((message) => {
        if (typeof message.content === 'string') return message.content;
        if (Array.isArray(message.content))
          return message.content.map((part) => part.text ?? '').join('\n');
        return '';
      })
      .join('\n');
  } catch {
    return body;
  }
}

/** 假模型：按提示词识别描述、发言、投票，并把票集中投给靠前的角色以稳定推进 5 人局。 */
function fakeModel() {
  const state = {
    calls: [] as string[],
    prompts: [] as string[],
  };
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(Buffer.from(chunk));
    const text = flattenMessages(Buffer.concat(parts).toString('utf8'));
    state.prompts.push(text);

    let reply: unknown;
    if (text.includes('平票补充阶段') || text.includes('轮到你描述自己的词')) {
      state.calls.push('describe');
      reply = { text: '日常生活中挺常见的一样东西' };
    } else if (text.includes('轮到你在投票前发言')) {
      state.calls.push('statement');
      reply = { say: '刚才有人的描述听着有点可疑' };
    } else {
      state.calls.push('vote');
      const line = /本轮可投的人[^：]*：([^\n。]+)/.exec(text)?.[1] ?? '';
      const candidates = line
        .split('、')
        .map((item) => item.trim())
        .filter(Boolean);
      const target =
        VOTE_PRIORITY.find((name) => candidates.includes(name)) ?? candidates[0] ?? null;
      reply = target ? { vote: target, reason: '感觉他的说法和大家不太一样' } : { abstain: true };
    }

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
    for (const win of BrowserWindow.getAllWindows())
      if (/游戏|Game/.test(win.getTitle())) win.setSize(1440, 900);
  });
  return page;
}

async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}

test(
  '谁是卧底：纯文本模型跑完 5 人局，含描述发言投票出局与中途关窗续局',
  { timeout: 300_000 },
  async () => {
    if (shots) await mkdir(shots, { recursive: true });
    const directory = await mkdtemp(join(tmpdir(), 'limea-undercover-'));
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
      // 设置后连到开发服务器（带 StrictMode 双挂载），用于复现只在开发模式出现的问题。
      if (process.env.LIMEA_UNDERCOVER_RENDERER_URL)
        env.ELECTRON_RENDERER_URL = process.env.LIMEA_UNDERCOVER_RENDERER_URL;

      app = await electron.launch({ executablePath: electronPath, args: [resolve('.')], env });
      const main = await app.firstWindow();
      await main.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');

      // 小葵和用户带一张 3:4 封面，其余角色没有，验证立绘和占位剪影都能显示。
      const cover = join(directory, 'cover.png');
      await writeFile(
        cover,
        await sharp({ create: { width: 450, height: 600, channels: 3, background: '#d98b6a' } })
          .png()
          .toBuffer(),
      );
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, cover);
      await main.evaluate(
        async ({ url }) => {
          const api = window.limea;
          const channel = (await api.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((item) => item.providerId === 'deepseek');
          const offeringId = channel?.models.find(
            (model) => model.apiModelId === 'deepseek-flash',
          )?.offeringId;
          if (!channel || !offeringId) throw new Error('没有可用的测试模型渠道');
          // 显式关闭看图能力，验证谁是卧底不要求模型支持看图。
          await api.saveModelSettings({
            name: '谁是卧底纯文本测试',
            makeActive: true,
            providerId: channel.providerId,
            protocol: 'chat-completions',
            defaultOfferingId: offeringId,
            models: [
              {
                offeringId,
                settings: { maxOutputTokens: 1024 },
                metadata: { input: { image: false } },
              },
            ],
            apiKey: 'undercover-local-test',
            baseURL: url,
          });
          for (const name of ['小葵', '阿杰', '米拉', '阿柠']) {
            const card = await api.characterLibrary({ type: 'create', name });
            if (name === '小葵')
              await api.chooseCharacterImage({
                characterId: card.characterId,
                expectedRevision: card.revision,
                role: 'cover',
              });
          }
          // 用户也设一张立绘封面（系统对话框已替换成返回同一张图）。
          const userCover = await api.chooseUserCover();
          if (userCover.status !== 'selected') throw new Error('用户立绘封面没有保存');
          const profile = await api.getUserProfile();
          await api.saveUserProfile({ ...profile, nickname: '阿测' });
        },
        { url: baseURL },
      );

      // 主窗口不能使用游戏中心通道。
      await assert.rejects(
        main.evaluate(() =>
          window.limea.gameCenterRequest({
            op: 'game',
            game: 'undercover',
            input: { op: 'list-matches' },
          }),
        ),
      );

      const pageErrors: string[] = [];
      await fakeGameSpeech(app);
      let game = await openGameCenter(app, main);
      game.on('pageerror', (error) => pageErrors.push(String(error)));
      await watchAudio(game);

      await game.locator('.game-tile[data-game-id="undercover"]').click();
      await game.waitForSelector('.uc-roster-list button[aria-pressed="true"]');
      await game.waitForFunction(
        () => !document.querySelector('.uc-setup .uc-primary')?.hasAttribute('disabled'),
      );
      await shot(game, '1-lobby');
      assert.equal(
        await game.locator('.uc-figure img.uc-figure-photo').count(),
        2,
        '有封面的角色和用户用封面作立绘，其余画剪影',
      );
      for (const src of await game
        .locator('img.uc-figure-photo')
        .evaluateAll((items) => items.map((item) => item.getAttribute('src') ?? '')))
        assert.match(src, /^data:image\/webp;base64,/);

      assert.equal(
        await game.locator('.uc-roster-list button[aria-pressed="true"]').count(),
        4,
        '开局页自动选中 4 位角色，共 5 人局',
      );
      const readSwitch = game.locator('.uc-switch');
      assert.equal(await readSwitch.getAttribute('aria-checked'), 'true', '语音可用时默认开启朗读');
      assert.match(
        (await game.locator('.uc-plate-meta').nth(1).textContent()) ?? '',
        /测试音色/,
        '开局页座位下显示角色绑定的音色',
      );
      assert.equal(
        await game.locator('.uc-plate-name').first().textContent(),
        '阿测',
        '开局页显示用户昵称',
      );

      await game.locator('.uc-setup .uc-primary').click();
      await game.waitForSelector('.uc-play');
      await game.waitForSelector('.uc-word-card');

      // 翻开自己的词卡读取手里的词，供后续测试含词拦截。
      await game.locator('.uc-word-card').click();
      await game.waitForSelector('.uc-word-card[data-open="true"]');
      const userWord =
        (await game.locator('.uc-word-card-front strong').textContent())?.trim() ?? '';
      assert.ok(userWord.length >= 2, '用户拿到有效词语');
      await shot(game, '2-deal');

      let sawCharacterBubble = false;
      let checkedOwnWord = false;
      let pausedOnce = false;
      const deadline = Date.now() + 180_000;

      while (Date.now() < deadline) {
        if (await game.locator('#uc-end-title').isVisible()) break;

        if (
          !sawCharacterBubble &&
          (await game.locator('.uc-bubble:not(.uc-thinking)').isVisible())
        ) {
          sawCharacterBubble = true;
          await shot(game, '3-bubble');
        }

        const textAction = game.locator('.uc-action[data-mode="text"]');
        if (await textAction.isVisible()) {
          assert.ok(
            await textAction.locator('.uc-countdown').isVisible(),
            '轮到用户输入时显示倒计时',
          );
          if (!checkedOwnWord) {
            checkedOwnWord = true;
            await textAction.locator('.uc-input').fill(`这就是${userWord}`);
            await textAction.locator('button[type="submit"]').click();
            await textAction.locator('.uc-action-error').waitFor({ timeout: 5_000 });
            await textAction.locator('.uc-input').fill('家里或者街上都能见到的东西');
            await textAction.locator('button[type="submit"]').click();
          } else {
            const skipButton = textAction.locator('button.uc-ghost');
            if (await skipButton.isVisible()) {
              await skipButton.click();
            } else {
              await textAction.locator('.uc-input').fill('我觉得大家说的方向差不多');
              await textAction.locator('button[type="submit"]').click();
            }
          }
          await game.waitForTimeout(350);
          continue;
        }

        const voteAction = game.locator('.uc-action[data-mode="vote"]');
        if (await voteAction.isVisible()) {
          if (!pausedOnce) {
            pausedOnce = true;
            // 窗口销毁后计数也会丢失，先验证开局到投票期间的音频。
            await checkAudio(game, 1);
            // 中途关窗即暂停；重开游戏中心后从主屏“继续游戏”小组件回到这一局。
            const closed = game.waitForEvent('close');
            await game.evaluate(() => window.close());
            await closed;
            game = await openGameCenter(app, main);
            game.on('pageerror', (error) => pageErrors.push(String(error)));
            await watchAudio(game);
            const continueCard = game.locator('.gc-continue');
            await continueCard.waitFor({ timeout: 15_000 });
            const continueText = (await continueCard.textContent()) ?? '';
            assert.ok(continueText.includes('谁是卧底'), '主屏继续游戏小组件显示谁是卧底');
            await shot(game, '4-home-continue');
            await continueCard.click();
            await game.waitForSelector('.uc-play', { timeout: 15_000 });
            await game.locator('.uc-action[data-mode="vote"]').waitFor({ timeout: 15_000 });
          }

          await shot(game, '5-vote');
          // 和假模型的投票顺序一致，避免每轮都平票、一直打到轮数上限。
          const names = await game.locator('button.uc-actor-body .uc-plate-name').allTextContents();
          const pick = VOTE_PRIORITY.find((name) => names.includes(name));
          await (
            pick
              ? game.locator('button.uc-actor-body', { hasText: pick }).first()
              : game.locator('button.uc-actor-body').first()
          ).click();
          const confirmVote = game.locator('.uc-action[data-mode="vote"] .uc-primary');
          await game.waitForFunction(
            () =>
              !document
                .querySelector('.uc-action[data-mode="vote"] .uc-primary')
                ?.hasAttribute('disabled'),
          );
          await confirmVote.click();
          await game.waitForTimeout(350);
          continue;
        }

        await game.waitForTimeout(250);
      }

      await game.locator('#uc-end-title').waitFor({ timeout: 10_000 });
      await shot(game, '6-game-end');
      // 从投票恢复时首帧静音，若首轮就淘汰卧底，后面只有开票、出局、结算三次。
      await checkAudio(game, 3);

      assert.ok(sawCharacterBubble, '对局中看到了角色说话气泡');
      assert.ok(checkedOwnWord, '验证过含自己词的前端拦截');
      assert.ok(pausedOnce, '验证过中途关窗暂停并续局');
      assert.ok(
        (await game.locator('.uc-actor[data-out="true"] .uc-figure-stamp').count()) >= 1,
        '至少有一位玩家出局并亮出身份印章',
      );

      // 核对单局结算翻出的两个词，并验证所有历史提示词从未泄露另一个词。
      const revealedWords = (await game.locator('.uc-word-chip strong').allTextContents()).map(
        (word) => word.trim(),
      );
      assert.equal(revealedWords.length, 2, '结算弹窗翻出平民词和卧底词');
      const [civilianWord, undercoverWord] = revealedWords;
      assert.ok(civilianWord && undercoverWord && civilianWord !== undercoverWord);
      for (const prompt of state.prompts) {
        const own = /你的词是：“([^”]+)”/.exec(prompt)?.[1];
        if (!own) continue;
        const other = own === civilianWord ? undercoverWord : civilianWord;
        assert.equal(prompt.includes(other), false, `提示词不泄露另一个词（${other}）`);
      }

      // 进入总排名，确认 5 人都上榜。
      await game.locator('.uc-sheet .uc-primary').click();
      await game.waitForSelector('.uc-final .uc-rank-list');
      await shot(game, '7-final');
      assert.equal(await game.locator('.uc-rank-list li').count(), 5, '总排名列出全部 5 名玩家');

      // 设置 · 声音：关掉音效和音乐后保存在本机，并在“音乐来源”里列出署名。
      await game.locator('.game-center-back').click();
      await game.locator('.gc-dock-item[data-launch-id="settings"]').click();
      await game.locator('[data-settings-page="sound"]').click();
      const switches = game.locator('.gc-sound-switch');
      assert.equal(await switches.count(), 2, '音效和背景音乐各一个开关');
      await switches.nth(0).click();
      await switches.nth(1).click();
      assert.deepEqual(
        await game.evaluate(() =>
          JSON.parse(localStorage.getItem('limea.gameCenter.audio') ?? '{}'),
        ),
        { sfx: false, sfxVolume: 0.7, music: false, musicVolume: 0.35 },
        '声音设置保存在本机',
      );
      const credits = (await game.locator('.gc-sound-credits').textContent()) ?? '';
      assert.match(credits, /Sneaky Snitch/);
      assert.match(credits, /Kevin MacLeod/);
      assert.match(credits, /CC BY 4\.0/);
      await shot(game, '7b-sound-settings');
      await game.locator('.game-center-back').click();
      await game.locator('.game-tile[data-game-id="undercover"]').click();
      await game.waitForSelector('.uc-lobby');

      // 回到主屏：4 位角色出现在“一起玩过”小组件，且不再有未完成对局。
      await game.locator('.game-center-back').click();
      await game.waitForSelector('.gc-companion-faces li');
      assert.equal(
        await game.locator('.gc-companion-faces li').count(),
        4,
        '主屏汇总 4 位陪玩角色',
      );
      await game.waitForSelector('.gc-continue', { state: 'detached' });
      await shot(game, '8-home-done');

      assert.deepEqual(pageErrors, [], '游戏窗口没有未捕获的错误');
      const speechStats = (await app.evaluate(() =>
        Reflect.get(globalThis, 'gameSpeechStats'),
      )) as {
        speaks: number;
        reads: number;
        entries: number[];
      };
      assert.ok(speechStats.speaks >= 1, '角色台词发起了朗读');
      assert.ok(speechStats.reads >= 1, '合成完成后按请求编号取回了音频');
      assert.equal(
        new Set(speechStats.entries).size,
        speechStats.entries.length,
        '每条台词只朗读一次',
      );
      assert.ok(state.calls.includes('describe'), '模型收到描述调用');
      assert.ok(state.calls.includes('statement'), '模型收到发言调用');
      assert.ok(state.calls.includes('vote'), '模型收到投票调用');
    } finally {
      await app?.close();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
