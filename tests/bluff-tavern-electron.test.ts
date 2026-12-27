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
const shots = process.env.LIMEA_BLUFF_TAVERN_SHOTS;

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

/**
 * 首轮角色只出单张，让用户从任意座次都能先出牌，再关窗续局、拍桌。
 * 后续各轮能拍桌就拍桌，加快对局。
 */
function fakeModel() {
  const state = { turns: 0, reactions: 0, prompts: [] as string[] };
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(Buffer.from(chunk));
    const text = flattenMessages(Buffer.concat(parts).toString('utf8'));
    state.prompts.push(text);
    let reply: unknown;
    if (text.includes('say 填一句你此刻的反应')) {
      state.reactions += 1;
      reply = { say: '哼，走着瞧' };
    } else {
      state.turns += 1;
      const hand = [...text.matchAll(/^([0-9a-z]{4})：[^\n]+$/gm)].map((match) => match[0]);
      const pick = hand.find((line) => line.includes('算真牌')) ?? hand[0] ?? '';
      const card = pick.slice(0, 4);
      // 规则说明里也有“只能拍桌”，只读取当前回合的行动指令。
      const turn = text.split('\n').find((line) => line.startsWith('轮到你了。'));
      const firstRound = text.includes('本局还没有翻过牌。');
      if (turn?.includes('这次只能拍桌') || (!firstRound && turn?.includes('二选一')))
        reply = { action: 'challenge', say: '我不信' };
      else reply = { action: 'play', cards: [card], say: '都是真的' };
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(protocolStream('chat-completions', { chunks: [JSON.stringify(reply)] }));
  });
  return { server, state };
}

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
 * 假语音渠道：替换主进程里游戏中心请求的朗读部分，其余原样转给真实处理器。
 * 合成故意慢 600 毫秒，音频 1 秒，用来检查播放节奏：同一句只请求一次、不会读一半重读。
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
            if (issued.has(requestId) && !event.sender.isDestroyed())
              event.sender.send(channels.gameCenterEvent, {
                type: 'speech',
                event: { requestId, type: 'complete' },
              });
          }, 600);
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
          if (input.requestId) issued.delete(input.requestId);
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
  '谎言监狱：4 人局完整打完，含出牌、拍桌、翻牌、收押与中途关窗续局',
  { timeout: 900_000 },
  async () => {
    if (shots) await mkdir(shots, { recursive: true });
    const directory = await mkdtemp(join(tmpdir(), 'limea-bluff-'));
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
      app = await electron.launch({ executablePath: electronPath, args: [resolve('.')], env });
      const main = await app.firstWindow();
      await main.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');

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
          await api.saveModelSettings({
            name: '谎言监狱测试',
            makeActive: true,
            providerId: channel.providerId,
            protocol: 'chat-completions',
            defaultOfferingId: offeringId,
            models: [
              {
                offeringId,
                settings: { maxOutputTokens: 512 },
                metadata: { input: { image: false } },
              },
            ],
            apiKey: 'bluff-local-test',
            baseURL: url,
          });
          for (const name of ['小葵', '阿杰', '米拉']) {
            const card = await api.characterLibrary({ type: 'create', name });
            if (name === '小葵')
              await api.chooseCharacterImage({
                characterId: card.characterId,
                expectedRevision: card.revision,
                role: 'cover',
              });
          }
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
            game: 'bluff-tavern',
            input: { op: 'list-matches' },
          }),
        ),
      );

      const pageErrors: string[] = [];
      await fakeGameSpeech(app);
      let game = await openGameCenter(app, main);
      game.on('pageerror', (error) => pageErrors.push(String(error)));
      await watchAudio(game);
      await game.locator('.game-tile[data-game-id="bluff-tavern"]').click();
      await game.waitForSelector('.bt-lobby-chip[aria-pressed="true"]');
      await game.waitForFunction(
        () =>
          document.querySelectorAll('.bt-lobby-cast .bt-lobby-chip[aria-pressed="true"]').length ===
          3,
      );
      await shot(game, '1-lobby');
      await game.locator('.bt-lobby-start').click();
      await game.waitForSelector('.bt-room');
      await game.waitForSelector('.bt-placard');
      await shot(game, '2-table');

      let played = 0;
      let challenged = 0;
      const revealedRounds = new Set<string>();
      let jailedSeen = false;
      let resumedOnce = false;
      const deadline = Date.now() + 780_000;
      while (Date.now() < deadline) {
        if (await game.locator('.bt-over-list').isVisible()) break;
        // 结算画面会持续多次轮询，同一轮只记录一次翻牌。
        const result = await game.evaluate(() => {
          const reveal = document.querySelector('.bt-reveal[data-step="result"]');
          const round = document.querySelector('.bt-placard-round')?.textContent;
          return reveal && round
            ? { round, jailed: !!reveal.querySelector('.bt-file-stamp[data-jailed]') }
            : null;
        });
        if (result && !revealedRounds.has(result.round)) {
          revealedRounds.add(result.round);
          if (result.jailed) {
            if (!jailedSeen) await shot(game, '5-jailed');
            jailedSeen = true;
          } else if (revealedRounds.size === 1) await shot(game, '4-stamped');
        }
        if (await game.locator('.bt-me[data-active]').isVisible()) {
          if (played > 0 && !resumedOnce) {
            resumedOnce = true;
            const before = {
              round: await game.locator('.bt-placard-round').textContent(),
              hand: await game.locator('.bt-hand-card').count(),
            };
            // 中途关窗即暂停；重开后从主屏“继续游戏”回到这一手。
            const closed = game.waitForEvent('close');
            await game.evaluate(() => window.close());
            await closed;
            game = await openGameCenter(app, main);
            game.on('pageerror', (error) => pageErrors.push(String(error)));
            await watchAudio(game);
            const continueCard = game.locator('.gc-continue');
            await continueCard.waitFor({ timeout: 15_000 });
            assert.ok(((await continueCard.textContent()) ?? '').includes('谎言监狱'));
            await continueCard.click();
            await game.locator('.bt-me[data-active]').waitFor({ timeout: 20_000 });
            assert.equal(await game.locator('.bt-placard-round').textContent(), before.round);
            assert.equal(await game.locator('.bt-hand-card').count(), before.hand);
            continue;
          }
          const challenge = game.locator('.bt-challenge:not(:disabled)');
          if ((await challenge.count()) > 0 && played > 0) {
            await challenge.click();
            challenged += 1;
            if (challenged === 1) {
              await game.locator('.bt-reveal').waitFor({ timeout: 10_000 });
              await game.waitForTimeout(2600);
              await shot(game, '3-reveal');
            }
          } else {
            const cards = game.locator('.bt-hand-card:not(:disabled)');
            if ((await cards.count()) > 0) {
              await cards.first().click();
              await game.locator('.bt-play:not(:disabled)').click();
              played += 1;
            } else if ((await challenge.count()) > 0) {
              await challenge.click();
              challenged += 1;
            }
          }
          await game.waitForTimeout(400);
          continue;
        }
        await game.waitForTimeout(200);
      }
      await game.locator('.bt-over-list').waitFor({ timeout: 10_000 });
      await shot(game, '6-over');
      assert.ok(played >= 1, `用户出过牌（${played}）`);
      assert.ok(challenged >= 1, `用户拍过桌（${challenged}）`);
      assert.ok(revealedRounds.size >= 2, `至少两轮翻过牌（${revealedRounds.size}）`);
      assert.ok(jailedSeen, '有人被收押');
      assert.ok(resumedOnce, '中途关窗续局');
      assert.ok(state.turns > 0 && state.reactions > 0);
      assert.deepEqual(pageErrors, []);
      // 朗读节奏：同一句只请求一次（没有读一半又重读），读出来的都放完了。
      const speech = (await app.evaluate(() => Reflect.get(globalThis, 'gameSpeechStats'))) as {
        speaks: number;
        reads: number;
        stops: number;
        entries: number[];
      };
      assert.ok(speech.speaks >= 5, `读过角色台词（${speech.speaks} 句）`);
      const repeated = speech.entries.filter((id, index) => speech.entries.indexOf(id) !== index);
      assert.deepEqual(repeated, [], '同一句台词只朗读一次');
      assert.equal(speech.reads, speech.speaks, '每句都取到了音频，没有被中途停掉');
      // 提示词里不出现原作名。
      for (const prompt of state.prompts) assert.ok(!/Liar's Bar|骗子酒馆/.test(prompt));
    } finally {
      await app?.close();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
