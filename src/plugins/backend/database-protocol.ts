import { z } from 'zod';
import type { PluginDatabaseStatement } from '@limea/plugin-api';

const portableName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,126}[a-z0-9_-]$|^[a-z0-9]$/)
  .refine((name) => !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name));
export const pluginStorageId = portableName;
export const databaseOptionsSchema = z
  .object({
    name: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,63}$/)
      .pipe(portableName),
    migrations: z
      .array(
        z
          .object({
            id: z.string().regex(/^[1-9]\d{3,}_[a-z0-9_]+$/),
            sql: z.string().min(1),
          })
          .strict(),
      )
      .min(1),
    legacyFile: portableName.refine((value) => value.endsWith('.sqlite')).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    let previous = 999;
    for (const [index, migration] of value.migrations.entries()) {
      const version = Number(migration.id.split('_')[0]);
      if (
        !Number.isSafeInteger(version) ||
        version <= previous ||
        (index === 0 && version !== 1000)
      )
        context.addIssue({ code: 'custom', message: '插件迁移必须从1000开始且严格递增' });
      previous = version;
    }
  });
export type DatabaseRegistration = z.infer<typeof databaseOptionsSchema>;
export interface PluginDatabaseWorkerData {
  directory: string;
  pluginId: string;
  options: DatabaseRegistration;
}
export interface PluginDatabaseRequest {
  id: number;
  type: 'statement' | 'transaction' | 'close';
  statements: readonly PluginDatabaseStatement[];
}
export type PluginDatabaseResponse =
  | { type: 'ready' }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'error'; id?: number; code: string; message: string };

export class PluginDatabaseError extends Error {
  readonly code: string;
  constructor(code: string, message = code, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PluginDatabaseError';
    this.code = code;
  }
}
