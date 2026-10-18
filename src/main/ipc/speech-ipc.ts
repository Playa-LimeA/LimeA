import { dialog, ipcMain, safeStorage, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { z } from 'zod';
import type { createBackendHost } from '../backend/backend-host';
import type { WindowManager } from '../windows/window-manager';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import {
  saveSpeechSchema,
  speechConfigSchema,
  startSpeechSchema,
  speechCloneSchema,
  MINIMAX_ENDPOINT,
  MINIMAX_PROVIDER_ID,
} from '../../shared/contracts/speech';
import { speechError, speechErrorCode } from '../../shared/contracts/speech-error';

export function registerSpeechIpc(options: {
  windows: WindowManager;
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
}) {
  const { backend } = options;
  const channels: string[] = [];
  let owner: WebContents | undefined;
  let generation = 0;
  const cancel = () => {
    generation++;
    void backend.request({ type: 'cancel-speech' }).catch(() => {});
  };
  const navigation = (
    _event: Electron.Event,
    _url: string,
    inPlace: boolean,
    mainFrame: boolean,
  ) => {
    if (mainFrame && !inPlace) cancel();
  };
  const unbind = () => {
    owner?.off('did-start-navigation', navigation);
    owner?.off('render-process-gone', cancel);
    owner?.off('destroyed', cancel);
    owner = undefined;
  };
  const handle = (
    channel: string,
    action: (event: IpcMainInvokeEvent, input: unknown) => Promise<unknown>,
  ) => {
    channels.push(channel);
    ipcMain.handle(channel, async (event, input: unknown) => {
      try {
        options.assertMainFrame(event);
        if (owner !== event.sender) {
          unbind();
          owner = event.sender;
          owner.on('did-start-navigation', navigation);
          owner.on('render-process-gone', cancel);
          owner.on('destroyed', cancel);
        }
        await backend.start();
        options.assertMainFrame(event);
        return { ok: true, value: await action(event, input) };
      } catch (error) {
        return {
          ok: false,
          code: error instanceof z.ZodError ? 'speech-invalid-input' : speechErrorCode(error),
        };
      }
    });
  };
  handle(DESKTOP_IPC.getSpeechSettings, () => backend.request({ type: 'get-speech-settings' }));
  handle(DESKTOP_IPC.getSpeechVoices, () => backend.request({ type: 'get-speech-voices' }));
  handle(DESKTOP_IPC.refreshSpeechVoices, () => backend.request({ type: 'refresh-speech-voices' }));
  handle(DESKTOP_IPC.saveSpeechSettings, (_event, raw) => {
    const input = saveSpeechSchema.parse(raw);
    let credential: string | null | undefined;
    if (input.apiKey) {
      if (
        !safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
      )
        throw speechError('speech-secret-storage-unavailable');
      credential = safeStorage
        .encryptString(
          JSON.stringify({
            providerId: MINIMAX_PROVIDER_ID,
            endpoint: MINIMAX_ENDPOINT,
            apiKey: input.apiKey,
          }),
        )
        .toString('base64');
    } else if (input.clearKey) credential = null;
    const config = speechConfigSchema.parse(
      Object.fromEntries(
        Object.entries(input).filter(
          ([key]) => !['expectedRevision', 'apiKey', 'clearKey'].includes(key),
        ),
      ),
    );
    return backend.request({
      type: 'save-speech-settings',
      input: {
        config,
        expectedRevision: input.expectedRevision,
        ...(credential === undefined ? {} : { credential }),
      },
    });
  });
  handle(DESKTOP_IPC.startSpeech, (_event, input) =>
    backend.request({ type: 'start-speech', input: startSpeechSchema.parse(input) }),
  );
  handle(DESKTOP_IPC.cancelSpeech, (_event, input) =>
    backend.request({ type: 'cancel-speech', requestId: z.string().uuid().parse(input) }),
  );
  handle(DESKTOP_IPC.getSpeechAudio, (_event, input) =>
    backend.request({
      type: 'get-speech-audio',
      cacheKey: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(input),
    }),
  );
  handle(DESKTOP_IPC.cloneSpeechVoice, (_event, input) =>
    backend.request({ type: 'clone-speech-voice', input: speechCloneSchema.parse(input) }),
  );
  handle(DESKTOP_IPC.uploadSpeechAudio, async (event) => {
    const requestedGeneration = generation;
    const result = await dialog.showOpenDialog(options.windows.getMainWindow()!, {
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'm4a'] }],
    });
    options.assertMainFrame(event);
    if (requestedGeneration !== generation) return null;
    if (result.canceled || !result.filePaths[0]) return null;
    return backend.request({ type: 'upload-speech-audio', path: result.filePaths[0] });
  });
  return () => {
    unbind();
    for (const channel of channels) ipcMain.removeHandler(channel);
  };
}
