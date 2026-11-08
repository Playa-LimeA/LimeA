import { browserTools } from './browser.ts';
import { z } from 'zod';
import type { ChatMessage, ChatMessageCursor } from './chat.ts';
import type { ModelTokenUsage } from './model-attempts.ts';

const id = z.string().min(1).max(128);
export const BUILTIN_AGENT_PRESET_IDS = ['explore', 'review', 'execute'] as const;
export const MAX_CUSTOM_AGENT_PRESETS = 32;
export const isBuiltinAgentPreset = (
  value: string,
): value is (typeof BUILTIN_AGENT_PRESET_IDS)[number] =>
  (BUILTIN_AGENT_PRESET_IDS as readonly string[]).includes(value);
const agentPresetIdSchema = z
  .string()
  .regex(
    /^(?:explore|review|execute|custom_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/,
  );
export const AGENT_TOOLS = [
  'SpawnAgent',
  'GetAgent',
  'SendAgent',
  'WaitAgents',
  'StopAgent',
] as const;
export type AgentToolName = (typeof AGENT_TOOLS)[number];
export const isAgentTool = (name: string): name is AgentToolName =>
  (AGENT_TOOLS as readonly string[]).includes(name);
export const AGENT_READ_TOOLS = [
  'Read',
  'ReadImage',
  'Glob',
  'Grep',
  'WebFetch',
  'WebSearch',
  'Skill',
] as const;
export const agentPresetSchema = z
  .object({
    id: agentPresetIdSchema,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(240).default(''),
    instructions: z.string().max(4000),
    modelId: z
      .string()
      .max(512)
      .refine((value) => {
        try {
          const v = JSON.parse(value);
          return (
            typeof v.profileId === 'string' &&
            typeof v.offeringId === 'string' &&
            Object.keys(v).length === 2
          );
        } catch {
          return false;
        }
      })
      .nullable()
      .default(null),
    reasoningLevel: z.string().max(64).nullable().default(null),
    tools: z
      .array(z.enum([...AGENT_READ_TOOLS, ...browserTools, 'Write', 'Edit', 'shell', 'job']))
      .max(19),
  })
  .strict();
export type AgentPreset = z.infer<typeof agentPresetSchema>;
export const agentPresetInputSchema = agentPresetSchema.omit({ id: true }).extend({
  description: z.string().trim().min(1).max(240),
});
export type AgentPresetInput = z.infer<typeof agentPresetInputSchema>;
export const subagentSettingsSchema = z
  .object({
    enabled: z.boolean(),
    concurrency: z.number().int().min(1).max(8),
    presets: z
      .array(agentPresetSchema)
      .min(3)
      .max(3 + MAX_CUSTOM_AGENT_PRESETS)
      .refine((v) => new Set(v.map((p) => p.id)).size === v.length)
      .refine((v) => BUILTIN_AGENT_PRESET_IDS.every((id) => v.some((p) => p.id === id))),
  })
  .strict();
export type SubagentSettings = z.infer<typeof subagentSettingsSchema>;
export const DEFAULT_SUBAGENT_SETTINGS: SubagentSettings = {
  enabled: true,
  concurrency: 3,
  presets: [
    {
      id: 'explore',
      name: 'Research and analysis',
      description: 'Find sources, map the current state, and back conclusions with evidence.',
      instructions: 'Investigate the task and provide concrete evidence and conclusions.',
      modelId: null,
      reasoningLevel: null,
      tools: [...AGENT_READ_TOOLS],
    },
    {
      id: 'review',
      name: 'Quality review',
      description: 'Check for issues and risks, verify results, and identify verification gaps.',
      instructions:
        'Focus on finding reproducible issues, regressions, and verification gaps; provide file locations and evidence.',
      modelId: null,
      reasoningLevel: null,
      tools: [...AGENT_READ_TOOLS],
    },
    {
      id: 'execute',
      name: 'General assistant',
      description: 'Handle mixed tasks and use authorized tools as needed.',
      instructions:
        'Complete the scoped subtask, read the latest file contents, and report changes and limitations after verification.',
      modelId: null,
      reasoningLevel: null,
      tools: [...AGENT_READ_TOOLS, ...browserTools, 'Write', 'Edit', 'shell', 'job'],
    },
  ],
};
export const spawnAgentSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    task: z.string().trim().min(1).max(16000),
    presetId: agentPresetIdSchema
      .default('explore')
      .describe('Use the exact presetId from the available subagent presets in runtime context.'),
    context: z.string().max(16000).optional(),
    history: z
      .array(z.object({ messageId: id, revision: z.number().int().nonnegative() }).strict())
      .max(4)
      .optional(),
  })
  .strict();
export const getAgentSchema = z.object({ agentId: id.optional(), taskId: id.optional() }).strict();
export const sendAgentSchema = z
  .object({ agentId: id, message: z.string().trim().min(1).max(16000) })
  .strict();
export const waitAgentsSchema = z
  .object({
    taskIds: z.array(id).min(1).max(32),
    afterCursor: z.number().int().nonnegative().optional(),
  })
  .strict();
export const stopAgentSchema = z
  .object({ taskId: id, reason: z.string().max(1000).optional() })
  .strict();
export type AgentToolInput =
  | z.infer<typeof spawnAgentSchema>
  | z.infer<typeof getAgentSchema>
  | z.infer<typeof sendAgentSchema>
  | z.infer<typeof waitAgentsSchema>
  | z.infer<typeof stopAgentSchema>;
export const agentTaskSchema = z.object({
  taskId: id,
  agentId: id,
  rootSessionId: id,
  childSessionId: id,
  parentRunId: id,
  childRunId: id.nullable(),
  executionId: id,
  title: z.string(),
  task: z.string(),
  preset: agentPresetSchema,
  modelId: z.string().nullable(),
  status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted']),
  phase: z
    .enum([
      'queued',
      'running',
      'waitingApproval',
      'waitingWrite',
      'stopping',
      'completed',
      'failed',
      'cancelled',
      'interrupted',
    ])
    .optional(),
  stopRequested: z.boolean(),
  createdAt: z.number(),
  finishedAt: z.number().nullable(),
  result: z.string().nullable(),
  errorCode: z.string().nullable(),
});
export type AgentTask = z.infer<typeof agentTaskSchema>;
export const agentToolResultSchema = z.object({
  type: z.literal('subagents'),
  tasks: z.array(
    agentTaskSchema.pick({
      taskId: true,
      agentId: true,
      title: true,
      status: true,
      modelId: true,
      result: true,
      errorCode: true,
    }),
  ),
  cursor: z.number().int().nonnegative(),
  note: z.string().optional(),
});
export type AgentToolResult = z.infer<typeof agentToolResultSchema>;
export interface AgentEvent {
  eventId: number;
  runId: string;
  taskId: string | null;
  kind: 'result' | 'steer';
  text: string;
  deliveredStep: string | null;
  beforePartOrdinal: number | null;
  acknowledged: boolean;
}
export interface AgentSnapshot {
  tasks: AgentTask[];
  waiting: boolean;
  cursor: number;
}
export const agentSettingsChangeSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('configure'),
      settings: subagentSettingsSchema.pick({ enabled: true, concurrency: true }).partial(),
    })
    .strict(),
  z.object({ action: z.literal('create-preset'), preset: agentPresetInputSchema }).strict(),
  z
    .object({
      action: z.literal('update-preset'),
      presetId: agentPresetIdSchema,
      preset: agentPresetInputSchema,
    })
    .strict(),
  z.object({ action: z.literal('delete-preset'), presetId: agentPresetIdSchema }).strict(),
]);
export type AgentSettingsChange = z.infer<typeof agentSettingsChangeSchema>;
export type AgentRequest =
  | AgentSettingsChange
  | { action: 'settings' }
  | { action: 'list'; sessionId: string }
  | { action: 'detail'; sessionId: string; taskId: string; before?: ChatMessageCursor | undefined }
  | { action: 'stop'; sessionId: string; taskId: string }
  | { action: 'send'; sessionId: string; agentId: string; message: string; requestKey: string }
  | { action: 'steer'; sessionId: string; message: string; requestKey: string };
export interface AgentUsage {
  requests: number;
  summaryRequests: number;
  tokens: ModelTokenUsage;
}
export interface AgentUsageReport {
  entries: (AgentUsage & { runId: string; taskId: string | null; title: string })[];
  total: AgentUsage;
}
export interface AgentDetail {
  parentActive: boolean;
  task: AgentTask;
  messages: ChatMessage[];
  nextCursor: ChatMessageCursor | null;
  usage: AgentUsage;
  treeUsage: AgentUsageReport;
}
export type AgentResponse =
  SubagentSettings | AgentSnapshot | AgentDetail | AgentTask | { accepted: true };
export interface SubagentApi {
  subagentRequest(input: AgentRequest): Promise<AgentResponse>;
}
export const agentRequestSchema = z.discriminatedUnion('action', [
  ...agentSettingsChangeSchema.options,
  z.object({ action: z.literal('settings') }).strict(),
  z.object({ action: z.literal('list'), sessionId: id }).strict(),
  z
    .object({
      action: z.literal('detail'),
      sessionId: id,
      taskId: id,
      before: z
        .object({ sequence: z.number().int().nonnegative(), messageId: id })
        .strict()
        .optional(),
    })
    .strict(),
  z.object({ action: z.literal('stop'), sessionId: id, taskId: id }).strict(),
  z
    .object({
      action: z.literal('send'),
      sessionId: id,
      agentId: id,
      message: z.string().trim().min(1).max(16000),
      requestKey: id,
    })
    .strict(),
  z
    .object({
      action: z.literal('steer'),
      sessionId: id,
      message: z.string().trim().min(1).max(16000),
      requestKey: id,
    })
    .strict(),
]);
