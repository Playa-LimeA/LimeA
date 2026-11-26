import { z } from 'zod';
import { teamMemberId } from './team-messaging.ts';
import { permissionModeSchema, type PermissionMode } from './workspaces.ts';

export const teamReadSettingsRequestSchema = z
  .object({
    characterId: teamMemberId,
    revision: z.number().int().nonnegative(),
    mode: permissionModeSchema.nullable(),
  })
  .strict();
export type TeamReadSettingsRequest = z.infer<typeof teamReadSettingsRequestSchema>;

export interface TeamReadSettings {
  supported: boolean;
  directory: string | null;
  mode: PermissionMode | null;
  effectiveMode: PermissionMode;
  revision: number;
}

export interface TeamReadApi {
  getTeamReadSettings(characterId: string): Promise<TeamReadSettings>;
  changeTeamReadSettings(input: TeamReadSettingsRequest): Promise<TeamReadSettings>;
}

export const teamReadReceipt = { type: 'team-read-receipt', rereadRequired: true } as const;
