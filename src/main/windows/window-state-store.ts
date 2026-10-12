import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { SavedWindowState } from './window-placement.ts';

const coordinate = z.number().int().min(-1_000_000).max(1_000_000);
const dimension = z.number().int().positive().max(1_000_000);
const savedWindowStateSchema = z
  .object({
    version: z.literal(1),
    bounds: z
      .object({ x: coordinate, y: coordinate, width: dimension, height: dimension })
      .strict(),
    isMaximized: z.boolean(),
  })
  .strict();

export function createWindowStateStore(filePath: string, onError: (error: unknown) => void) {
  let latest: SavedWindowState | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  let disposal: Promise<void> | undefined;

  const flush = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const value = latest;
    latest = undefined;
    if (value) {
      pending = pending.then(async () => {
        const temporaryPath = `${filePath}.tmp`;
        try {
          await mkdir(dirname(filePath), { recursive: true });
          await writeFile(temporaryPath, `${JSON.stringify(value)}\n`, {
            encoding: 'utf8',
            flush: true,
          });
          await rename(temporaryPath, filePath);
        } catch (error) {
          onError(error);
        } finally {
          await rm(temporaryPath, { force: true }).catch(onError);
        }
      });
    }
    return pending;
  };

  return {
    async read(): Promise<SavedWindowState | undefined> {
      await flush();
      try {
        return savedWindowStateSchema.parse(JSON.parse(await readFile(filePath, 'utf8')));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onError(error);
        // 窗口偏好不可用时回到默认尺寸，不阻断桌面启动。
        return undefined;
      }
    },
    save(state: SavedWindowState): void {
      if (disposal) return;
      latest = { ...state, bounds: { ...state.bounds } };
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void flush();
      }, 250);
      timer.unref();
    },
    flush,
    dispose(): Promise<void> {
      disposal ??= flush();
      return disposal;
    },
  };
}
