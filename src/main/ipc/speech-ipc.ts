import {
  saveSpeechChannelSchema,
  speechProfileCommandSchema,
  channelId,
  mimoReferenceSelectionSchema,
  speechPreferencesSchema,
  speechSelectionSchema,
  type SpeechSelection,
  type SpeechChannelsView,
} from '../../shared/contracts/speech-channels';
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
  type SpeechTextPreferences,
} from '../../shared/contracts/speech';
import { speechError, speechErrorCode } from '../../shared/contracts/speech-error';

export function registerSpeechIpc(options: {
  windows: WindowManager;
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
  readUserProfile: () => Promise<SpeechTextPreferences>;
}) {
  const { backend } = options;
  const channels: string[] = [];
  let owner: WebContents | undefined;
  let generation = 0;
  let choosingMimoReference = false;
  const pendingStarts = new Map<string, symbol>();
  const cancel = () => {
    generation++;
    pendingStarts.clear();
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
    pendingStarts.clear();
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
          if (owner) cancel();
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
  handle(DESKTOP_IPC.saveSpeechPreferences, (_event, input) =>
    backend.request({
      type: 'save-speech-preferences',
      input: speechPreferencesSchema.parse(input),
    }),
  );
  handle(DESKTOP_IPC.getSpeechChannels, () => backend.request({ type: 'get-speech-channels' }));
  handle(DESKTOP_IPC.speechProfileCommand, (_event, raw) =>
    backend.request({
      type: 'speech-profile-command',
      input: speechProfileCommandSchema.parse(raw),
    }),
  );
  handle(DESKTOP_IPC.saveSpeechChannel, async (_event, raw) => {
    const input = saveSpeechChannelSchema.parse(raw);
    const sealed = {
      ...input,
      secrets: Object.fromEntries(
        Object.entries(input.secrets).map(([k, v]) => [k, v === null ? null : 'configured']),
      ),
    };
    const binding = (await backend.request({ type: 'prepare-speech-channel', input: sealed })) as {
      configurationId: string;
      serviceIdentity: string;
      secretLimits: Record<string, number>;
    };
    const credentials: Record<string, string | null> = {};
    for (const [slot, value] of Object.entries(input.secrets)) {
      if (
        !Object.hasOwn(binding.secretLimits, slot) ||
        (value !== null && value.length > binding.secretLimits[slot]!)
      )
        throw speechError('speech-config-invalid');
      if (value === null) {
        credentials[slot] = null;
        continue;
      }
      if (
        !safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
      )
        throw speechError('speech-secret-storage-unavailable');
      credentials[slot] = safeStorage
        .encryptString(
          JSON.stringify({
            providerId: input.providerId,
            configurationId: binding.configurationId,
            slot,
            endpoint: binding.serviceIdentity,
            apiKey: value,
          }),
        )
        .toString('base64');
    }
    return backend.request({ type: 'save-speech-channel', input: sealed, credentials });
  });
  handle(DESKTOP_IPC.speechChannelAction, (_event, raw) => {
    const input = z
      .object({
        requestId: z.string().uuid().optional(),
        providerId: channelId,
        revision: z.number().int().nonnegative(),
        name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
        input: z.json(),
      })
      .strict()
      .parse(raw);
    if (Buffer.byteLength(JSON.stringify(input.input)) > 65536)
      throw speechError('speech-action-limit-exceeded');
    return backend.request({ type: 'speech-channel-action', input });
  });
  const captureSelection = async (raw: unknown): Promise<SpeechSelection> => {
    const view = await backend.request<SpeechChannelsView>({ type: 'get-speech-channels' });
    const channel = view.channels.find((c) => c.descriptor.id === view.selectedProviderId);
    if (!channel) throw speechError('speech-provider-unavailable');
    const current = {
      providerId: view.selectedProviderId,
      revision: channel.configuration.revision,
    };
    if (raw !== undefined) {
      const selected = speechSelectionSchema.parse(raw);
      if (selected.providerId !== current.providerId || selected.revision !== current.revision)
        throw speechError('speech-settings-conflict');
    }
    return current;
  };
  handle(DESKTOP_IPC.chooseSpeechFile, async (event, raw) => {
    const selection =
      raw === undefined
        ? undefined
        : z.union([speechSelectionSchema, mimoReferenceSelectionSchema]).parse(raw);
    if (selection && 'profileId' in selection) {
      if (choosingMimoReference) throw speechError('speech-busy');
      choosingMimoReference = true;
      const requestedGeneration = generation;
      try {
        await backend.request({ type: 'prepare-mimo-reference', input: selection });
        if (requestedGeneration !== generation) return null;
        options.assertMainFrame(event);
        const result = await dialog.showOpenDialog(options.windows.getMainWindow()!, {
          properties: ['openFile'],
          filters: [{ name: 'MP3 / WAV', extensions: ['mp3', 'wav'] }],
        });
        if (requestedGeneration !== generation || result.canceled || !result.filePaths[0]) {
          return null;
        }
        options.assertMainFrame(event);
        const reference = await backend.request<string>({
          type: 'stage-mimo-reference',
          input: selection,
          path: result.filePaths[0],
        });
        if (requestedGeneration !== generation) return null;
        options.assertMainFrame(event);
        return reference;
      } finally {
        choosingMimoReference = false;
      }
    }
    const current = await captureSelection(selection);
    const requestedGeneration = generation;
    const result = await dialog.showOpenDialog(options.windows.getMainWindow()!, {
      properties: ['openFile'],
    });
    options.assertMainFrame(event);
    if (requestedGeneration !== generation || result.canceled || !result.filePaths[0]) return null;
    return backend.request({
      type: 'choose-speech-file',
      path: result.filePaths[0],
      selection: current,
    });
  });
  handle(DESKTOP_IPC.getSpeechSettings, () => backend.request({ type: 'get-speech-settings' }));
  handle(DESKTOP_IPC.getSpeechVoices, () => backend.request({ type: 'get-speech-voices' }));
  handle(DESKTOP_IPC.refreshSpeechVoices, (_event, input) =>
    backend.request({
      type: 'refresh-speech-voices',
      ...(input ? { requestId: z.string().uuid().parse(input) } : {}),
    }),
  );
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
  handle(DESKTOP_IPC.startSpeech, async (event, raw) => {
    const input = startSpeechSchema.parse(raw);
    if (!input.messageId) return backend.request({ type: 'start-speech', input });

    const { requestId } = input;
    if (pendingStarts.has(requestId)) throw speechError('speech-request-exists');
    const pending = Symbol();
    pendingStarts.set(requestId, pending);
    try {
      const { nickname, replyLanguage } = await options
        .readUserProfile()
        .catch(() => ({ nickname: '', replyLanguage: 'auto' as const }));
      if (pendingStarts.get(requestId) !== pending) throw speechError('speech-cancelled');
      options.assertMainFrame(event);
      return backend.request({
        type: 'start-speech',
        input,
        textPreferences: { nickname, replyLanguage },
      });
    } finally {
      if (pendingStarts.get(requestId) === pending) pendingStarts.delete(requestId);
    }
  });
  handle(DESKTOP_IPC.cancelSpeech, (_event, input) => {
    const requestId = z.string().uuid().parse(input);
    pendingStarts.delete(requestId);
    return backend.request({ type: 'cancel-speech', requestId });
  });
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
  handle(DESKTOP_IPC.uploadSpeechAudio, async (event, raw) => {
    const selection = await captureSelection(raw);
    const requestedGeneration = generation;
    const result = await dialog.showOpenDialog(options.windows.getMainWindow()!, {
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'm4a'] }],
    });
    options.assertMainFrame(event);
    if (requestedGeneration !== generation) return null;
    if (result.canceled || !result.filePaths[0]) return null;
    return backend.request({ type: 'upload-speech-audio', path: result.filePaths[0], selection });
  });
  return () => {
    unbind();
    for (const channel of channels) ipcMain.removeHandler(channel);
  };
}
