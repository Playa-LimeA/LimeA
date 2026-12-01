import { z } from 'zod';
import { teamMemberId } from './team-messaging.ts';
import type { AskInput } from './tools/ask.ts';
import { todoSummarySchema } from './tools/todo.ts';
import { permissionModeSchema, projectBindingSchema, projectRevisionSchema } from './workspaces.ts';
import { externalAgentIdSchema } from './external-agents.ts';

const id = z.string().min(1).max(128);

export const externalTeamWorkSelectionSchema = z
  .object({ agentId: externalAgentIdSchema, profileId: id, profileRevision: id })
  .strict();
export type ExternalTeamWorkSelection = z.infer<typeof externalTeamWorkSelectionSchema>;
export const externalTeamWorkDefaultSchema = externalTeamWorkSelectionSchema.omit({
  profileRevision: true,
});
export type ExternalTeamWorkDefault = z.infer<typeof externalTeamWorkDefaultSchema>;

export const externalWorkBindingSchema = z
  .object({
    selection: externalTeamWorkSelectionSchema,
    projectKey: z.string().min(1).max(2048),
    workspaceId: id,
    workspaceRoot: z.string().min(1).max(32768),
    projectRevision: projectRevisionSchema,
    accountId: z.string().min(1).max(512).nullable(),
    nativeSessionId: z.string().min(1).max(512).nullable(),
  })
  .strict();
export type ExternalWorkBinding = z.infer<typeof externalWorkBindingSchema>;
export type ExternalStopDisposition = 'stop' | 'terminal';
export type ExternalTerminal = 'completed' | 'cancelled' | 'failed';

export const teamWorkSelectionSchema = z
  .object({
    workspaceId: id,
    permissionMode: permissionModeSchema.optional(),
    projectRevision: projectRevisionSchema.optional(),
    external: externalTeamWorkSelectionSchema.optional(),
  })
  .strict()
  .refine((selection) => !selection.external || selection.permissionMode === 'full');
export type TeamWorkSelection = z.infer<typeof teamWorkSelectionSchema>;

export const setTeamWorkProjectSchema = z
  .object({
    characterId: teamMemberId,
    workspaceId: id.nullable(),
    readProject: projectBindingSchema.extend({ accessRevision: projectRevisionSchema }).optional(),
  })
  .strict()
  .refine(({ readProject, workspaceId }) => !readProject || workspaceId !== null);
export type SetTeamWorkProject = z.infer<typeof setTeamWorkProjectSchema>;

export const teamWorkDispatchInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    instructions: z.string().trim().min(1).max(16000),
    permissionMode: permissionModeSchema.optional(),
  })
  .strict();
export type TeamWorkDispatchInput = z.infer<typeof teamWorkDispatchInputSchema>;

export const teamWorkStatusInputSchema = z.object({ taskId: id.optional() }).strict();
export const teamWorkReceiptSchema = z.object({ type: z.literal('team-work-task'), taskId: id });
export const teamWorkTaskSchema = z.object({
  taskId: id,
  sourceSessionId: id,
  sourceRunId: id,
  sourceExecutionId: id,
  characterId: id,
  title: z.string(),
  workspaceId: id,
  permissionMode: permissionModeSchema,
  externalAgentId: externalAgentIdSchema.optional(),
  status: z.enum([
    'queued',
    'running',
    'waiting-role',
    'waiting-user',
    'waiting-approval',
    'completed',
    'failed',
    'cancelled',
    'interrupted',
  ]),
  workSessionId: id.nullable(),
  workRunId: id.nullable(),
  result: z.string().nullable(),
  progress: todoSummarySchema.optional(),
  deliveryIssue: z
    .enum([
      'queue-full',
      'model-unavailable',
      'dispatch-failed',
      'role-unavailable',
      'role-busy',
      'role-interrupted',
    ])
    .optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type TeamWorkTask = z.infer<typeof teamWorkTaskSchema>;

export interface TeamWorkPending extends TeamWorkTask {
  projectBinding?: import('./workspaces.ts').ProjectBinding;
  instructions: string;
  requestKey: string;
  profileId: string | null;
  offeringId: string | null;
  external?: ExternalTeamWorkSelection;
}

export type TeamWorkNotice =
  | { type: 'team-work-result'; task: TeamWorkTask }
  | {
      type: 'team-work-question';
      task: TeamWorkTask;
      questionId: string;
      questions: AskInput['questions'];
      instructions: string;
    };

export const teamWorkStatusResultSchema = z.object({
  type: z.literal('team-work-status'),
  tasks: z.array(teamWorkTaskSchema).max(12),
});

export const teamWorkInputPrefix = 'team-work:';
export const teamWorkQuestionPrefix = `${teamWorkInputPrefix}ask:`;
export const teamWorkResultPrefix = `${teamWorkInputPrefix}result:`;
export const isTeamWorkInput = (inputId: string) =>
  inputId.startsWith(teamWorkQuestionPrefix) || inputId.startsWith(teamWorkResultPrefix);
export const isTeamWorkQuestion = (inputId: string) => inputId.startsWith(teamWorkQuestionPrefix);
