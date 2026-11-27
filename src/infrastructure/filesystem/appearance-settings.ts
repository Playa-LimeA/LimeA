import { readFile } from 'node:fs/promises';
import {
  appearanceSettingsSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  type AppearanceSettings,
} from '../../shared/contracts/appearance.ts';

export class AppearanceSettingsStoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'AppearanceSettingsStoreError';
  }
}

export async function readAppearanceSettings(filePath: string): Promise<AppearanceSettings> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { ...DEFAULT_APPEARANCE_SETTINGS };
    throw new AppearanceSettingsStoreError('appearance-read-failed', '无法读取外观设置');
  }
  try {
    return appearanceSettingsSchema.parse(JSON.parse(raw));
  } catch {
    throw new AppearanceSettingsStoreError('appearance-corrupt', '外观设置无法识别');
  }
}
