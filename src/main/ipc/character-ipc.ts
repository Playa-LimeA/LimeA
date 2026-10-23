import { dialog, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { saveCharacterSettingsSchema } from '../../shared/contracts/characters';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { createBackendHost } from '../backend/backend-host';
import type { WindowManager } from '../windows/window-manager';
import { readAvatarImage } from '../media/avatar-image';
import type { ChooseAvatarResult } from '../../shared/contracts/avatars';
import { z } from 'zod';
import {
  characterLibraryRequestSchema,
  characterImageInputSchema,
} from '../../shared/contracts/character-library';

export function registerCharacterIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  windows: WindowManager;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
}) {
  ipcMain.handle(DESKTOP_IPC.chooseCharacterImage, async (event, raw: unknown) => {
    options.assertMainFrame(event);
    const input = characterImageInputSchema.parse(raw);
    const selected = await dialog.showOpenDialog(options.windows.getMainWindow()!, {
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    options.assertMainFrame(event);
    if (selected.canceled || !selected.filePaths[0]) return null;
    await options.backend.start();
    options.assertMainFrame(event);
    return options.backend.request({
      type: 'choose-character-image',
      input,
      path: selected.filePaths[0],
    });
  });
  ipcMain.handle(DESKTOP_IPC.characterLibrary, async (event, raw: unknown) => {
    options.assertMainFrame(event);
    const input = characterLibraryRequestSchema.parse(raw);
    await options.backend.start();
    options.assertMainFrame(event);
    return options.backend.request({ type: 'character-library', input });
  });
  ipcMain.handle(DESKTOP_IPC.importCharacterCard, async (event) => {
    options.assertMainFrame(event);
    const selected = await dialog.showOpenDialog(options.windows.getMainWindow()!, {
      properties: ['openFile'],
      filters: [{ name: 'LimeA 角色卡', extensions: ['limea'] }],
    });
    options.assertMainFrame(event);
    if (selected.canceled || !selected.filePaths[0]) return null;
    await options.backend.start();
    options.assertMainFrame(event);
    return options.backend.request({ type: 'import-character-card', path: selected.filePaths[0] });
  });
  ipcMain.handle(DESKTOP_IPC.exportCharacterCard, async (event, raw: unknown) => {
    options.assertMainFrame(event);
    const characterId = z.string().min(1).max(128).parse(raw);
    const selected = await dialog.showSaveDialog(options.windows.getMainWindow()!, {
      defaultPath: '角色卡.limea',
      filters: [{ name: 'LimeA 角色卡', extensions: ['limea'] }],
    });
    options.assertMainFrame(event);
    if (selected.canceled || !selected.filePath) return false;
    await options.backend.start();
    options.assertMainFrame(event);
    return options.backend.request({
      type: 'export-character-card',
      characterId,
      path: selected.filePath,
    });
  });
  ipcMain.handle(DESKTOP_IPC.chooseCharacterAvatar, async (event): Promise<ChooseAvatarResult> => {
    options.assertMainFrame(event);
    const selected = await dialog.showOpenDialog(options.windows.getMainWindow()!, {
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    options.assertMainFrame(event);
    if (selected.canceled || !selected.filePaths[0]) return { status: 'canceled' };
    const result = await readAvatarImage(selected.filePaths[0]);
    options.assertMainFrame(event);
    return result.status === 'selected'
      ? { status: 'selected', avatarUrl: result.avatarUrl }
      : result;
  });
  ipcMain.handle(DESKTOP_IPC.getCharacterSettings, async (event) => {
    options.assertMainFrame(event);
    await options.backend.start();
    options.assertMainFrame(event);
    return options.backend.request({ type: 'get-character-settings' });
  });
  ipcMain.handle(DESKTOP_IPC.saveCharacterSettings, async (event, raw: unknown) => {
    options.assertMainFrame(event);
    const input = saveCharacterSettingsSchema.parse(raw);
    await options.backend.start();
    options.assertMainFrame(event);
    return options.backend.request({ type: 'save-character-settings', input });
  });
  return () => {
    ipcMain.removeHandler(DESKTOP_IPC.chooseCharacterImage);
    ipcMain.removeHandler(DESKTOP_IPC.characterLibrary);
    ipcMain.removeHandler(DESKTOP_IPC.importCharacterCard);
    ipcMain.removeHandler(DESKTOP_IPC.exportCharacterCard);
    ipcMain.removeHandler(DESKTOP_IPC.chooseCharacterAvatar);
    ipcMain.removeHandler(DESKTOP_IPC.getCharacterSettings);
    ipcMain.removeHandler(DESKTOP_IPC.saveCharacterSettings);
  };
}
