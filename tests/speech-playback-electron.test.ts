import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DEFAULT_SPEECH_CONFIG } from '../src/shared/contracts/speech.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';

// 原生解码器读取真实的无声 PCM WAV；不 mock Audio.play，不访问付费接口。
function silentWave() {
  const samples = 8_000 * 8;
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

test(
  '试听使用原生播放器播放本地音频，CSP 允许完整音频与 MediaSource',
  { timeout: 45_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-speech-playback-'));
    const env: Record<string, string | undefined> = {
      ...process.env,
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env['ELECTRON_RUN_AS_NODE'];
    delete env['ELECTRON_RENDERER_URL'];
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({
        executablePath: electronPath as unknown as string,
        args: [resolve('.')],
        env: Object.fromEntries(
          Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
        ),
      });
      const page = await app.firstWindow();
      await page.waitForFunction(
        async () =>
          (await (window as unknown as { limea: DesktopApi }).limea.getStartupState()).phase ===
          'shell-ready',
      );
      await page.evaluate(async (config) => {
        const api = (window as unknown as { limea: DesktopApi }).limea;
        const current = await api.getSpeechSettings();
        await api.saveSpeechSettings({
          ...config,
          expectedRevision: current.revision,
          enabled: true,
          voiceId: 'local-test-voice',
          apiKey: 'local-test-key',
        });
        const view = await api.getSpeechChannels();
        await api.saveSpeechChannel({
          expectedRevision: view.revision,
          providerId: 'limea.minimax',
          enabled: true,
          autoRead: false,
          streaming: true,
          options: view.channels[0]!.configuration.options,
          secrets: {},
          profile: { profileId: crypto.randomUUID(), name: '试听档案' },
        });
      }, DEFAULT_SPEECH_CONFIG);
      // 只替换供应商结果；页面、预加载桥接、播放控制和浏览器解码器全部真实运行。
      await app.evaluate(
        ({ ipcMain }, { channels, base64 }) => {
          const stats = { starts: 0, reads: 0 };
          (globalThis as unknown as { speechPlaybackStats: typeof stats }).speechPlaybackStats =
            stats;
          ipcMain.removeHandler(channels.startSpeech);
          ipcMain.removeHandler(channels.getSpeechAudio);
          ipcMain.handle(channels.startSpeech, (event, input: { requestId: string }) => {
            stats.starts++;
            setTimeout(() => {
              if (!event.sender.isDestroyed())
                event.sender.send(channels.speechEvent, {
                  requestId: input.requestId,
                  type: 'complete',
                  cacheKey: 'a'.repeat(64),
                  cached: true,
                });
            }, 25);
            return { ok: true, value: { requestId: input.requestId } };
          });
          ipcMain.handle(channels.getSpeechAudio, () => {
            stats.reads++;
            return { ok: true, value: { base64 } };
          });
        },
        {
          channels: DESKTOP_IPC,
          base64: process.env['LIMEA_SPEECH_TEST_AUDIO_FILE']
            ? (await readFile(process.env['LIMEA_SPEECH_TEST_AUDIO_FILE']!)).toString('base64')
            : silentWave(),
        },
      );
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '语音合成', exact: true }).click();
      await page.locator('#speech-voice:not(:disabled)').waitFor();
      await page.evaluate(() => {
        const stats = { playing: 0, violations: [] as string[] };
        (window as unknown as { speechPlaybackStats: typeof stats }).speechPlaybackStats = stats;
        window.addEventListener('securitypolicyviolation', (event) =>
          stats.violations.push(event.effectiveDirective),
        );
        const NativeAudio = window.Audio;
        window.Audio = function (src?: string) {
          const element = new NativeAudio(src);
          element.muted = true;
          element.addEventListener('playing', () => stats.playing++);
          return element;
        } as unknown as typeof Audio;
      });
      await page.getByRole('button', { name: '试听', exact: true }).click();
      await page.waitForFunction(
        () =>
          (window as unknown as { speechPlaybackStats: { playing: number } }).speechPlaybackStats
            .playing > 0 || document.querySelector('.search-settings-feedback[data-error="true"]'),
      );
      const result = await page.evaluate(
        () =>
          (window as unknown as { speechPlaybackStats: { playing: number; violations: string[] } })
            .speechPlaybackStats,
      );
      assert.ok(result.playing > 0, JSON.stringify(result));
      assert.deepEqual(result.violations, []);
      await page.getByRole('button', { name: '暂停朗读', exact: true }).click();
      await page.getByRole('button', { name: '继续朗读', exact: true }).click();
      await page.getByRole('button', { name: '停止朗读', exact: true }).click();
      const mediaSource = await page.evaluate(async () => {
        if (!MediaSource.isTypeSupported('audio/mpeg')) return { supported: false, opened: false };
        const source = new MediaSource();
        const url = URL.createObjectURL(source);
        const audio = new Audio();
        try {
          return await new Promise<{ supported: boolean; opened: boolean }>((resolve) => {
            const timer = setTimeout(() => resolve({ supported: true, opened: false }), 3_000);
            source.addEventListener(
              'sourceopen',
              () => {
                clearTimeout(timer);
                resolve({ supported: true, opened: true });
              },
              { once: true },
            );
            audio.src = url;
            audio.load();
          });
        } finally {
          audio.removeAttribute('src');
          audio.load();
          URL.revokeObjectURL(url);
        }
      });
      if (mediaSource.supported) assert.equal(mediaSource.opened, true);
      assert.deepEqual(
        await app.evaluate(
          () =>
            (globalThis as unknown as { speechPlaybackStats: { starts: number; reads: number } })
              .speechPlaybackStats,
        ),
        { starts: 1, reads: 1 },
      );
    } finally {
      await app?.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
