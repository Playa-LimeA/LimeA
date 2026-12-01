import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { gte, valid } from 'semver';
import { z } from 'zod';
import { characterMarketSourceSchema } from '../../shared/contracts/character-market.ts';
import type { AppUpdateSnapshot } from '../../shared/contracts/app-updates.ts';

const releaseVersion = z
  .string()
  .max(128)
  .refine((value) => valid(value) === value);
const attemptSchema = z.strictObject({
  schemaVersion: z.literal(1),
  currentVersion: releaseVersion,
  targetVersion: releaseVersion,
  source: characterMarketSourceSchema,
  requestedAt: z.iso.datetime(),
  failure: z.enum(['cleanup', 'handoff']).optional(),
});

export type InstallAttempt = z.infer<typeof attemptSchema>;

export function createInstallAttemptStore(filePath: string) {
  return {
    async write(attempt: InstallAttempt): Promise<void> {
      const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
      try {
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(temporaryPath, JSON.stringify(attemptSchema.parse(attempt)), {
          encoding: 'utf8',
          flag: 'wx',
          flush: true,
          mode: 0o600,
        });
        await rename(temporaryPath, filePath);
      } finally {
        await rm(temporaryPath, { force: true }).catch(() => {});
      }
    },
    clear: () => rm(filePath, { force: true }),
    async reconcile(runningVersion: string): Promise<AppUpdateSnapshot['lastInstall']> {
      let contents: string;
      try {
        contents = await readFile(filePath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
      const attempt = attemptSchema.parse(JSON.parse(contents));
      const installed = valid(runningVersion) && gte(runningVersion, attempt.targetVersion);
      await rm(filePath, { force: true });
      return { status: installed ? 'installed' : 'incomplete', version: attempt.targetVersion };
    },
  };
}
