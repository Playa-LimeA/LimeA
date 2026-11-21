import { z } from 'zod';
import { messageInputContextSchema, type MessageInputContext } from './message-input-context.ts';
import { pluginToolNameSchema } from './tools/plugin.ts';

/** 待发项条数、单条正文与会话内待发总字节的上限；超限保留草稿，不丢消息。 */
export const SESSION_INPUT_LIMITS = {
  pendingItems: 100,
  steerChars: 32_000,
  contentBytes: 1_048_576,
  pendingBytes: 4_194_304,
} as const;

export type SessionInputState =
  | 'queued'
  | 'editing'
  | 'steering'
  | 'frozen'
  | 'requested'
  | 'delivered'
  | 'dispatched'
  | 'deleted';

export type SessionInputPauseReason =
  'stopped' | 'failed' | 'cancelled' | 'restart' | 'model-unavailable' | 'dispatch-failed';

export interface SessionInput {
  inputId: string;
  sessionId: string;
  sequence: number;
  version: number;
  content: string;
  inputContext?: MessageInputContext;
  pluginTool?: string;
  state: SessionInputState;
  /** 等待引导时指定的运行；进入请求后为实际归属运行。 */
  targetRunId: string | null;
  /** 普通派发开启的运行，或引导实际进入的运行。 */
  runId: string | null;
  beforePartOrdinal: number | null;
  /** 只有普通文本可以引导；知识任务、插件启动和带附件的消息只能排队。 */
  steerable: boolean;
  attachments?: import('./attachments.ts').MessageAttachment[];
  createdAt: number;
  updatedAt: number;
}

export interface SessionInputQueue {
  sessionId: string;
  paused: boolean;
  pauseReason: SessionInputPauseReason | null;
  generation: number;
  revision: number;
  /** 尚未开始的条目（排队、编辑中、等待引导、已冻结未请求），按序号排列。 */
  items: SessionInput[];
  /** 会话当前运行；后台派发开启新一轮时界面据此重开展示订阅。 */
  activeRunId: string | null;
  /** 当前或最近一轮已固定到步骤的引导，供界面插入正在进行的过程区。 */
  steers: DeliveredSteer[];
}

/** 输入框上展示的已投递引导；按运行与分块位置插入助手过程。 */
export interface DeliveredSteer {
  inputId: string;
  runId: string;
  content: string;
  sequence: number;
  beforePartOrdinal: number | null;
  state: 'frozen' | 'requested' | 'delivered';
  createdAt: number;
}

const id = z.string().min(1).max(192);
const version = z.number().int().positive();
// 正文可以为空，但此时待发项必须带附件；是否为空由仓储结合附件行判断。
const content = z
  .string()
  .refine(
    (value) => new TextEncoder().encode(value).byteLength <= SESSION_INPUT_LIMITS.contentBytes,
  );

export const sessionInputRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('snapshot'), sessionId: id }).strict(),
  z
    .object({
      action: z.literal('enqueue'),
      sessionId: id,
      requestKey: id,
      content,
      inputContext: messageInputContextSchema.optional(),
      pluginTool: pluginToolNameSchema.optional(),
      reasoningLevel: z
        .string()
        .min(1)
        .max(64)
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
        .optional(),
      /** 入队后立即引导当前运行；当前运行不接受时保留为普通排队。 */
      steerRunId: id.optional(),
      /** 附件草稿与有序附件 ID；带附件的待发项不能引导。所有者由主进程核对。 */
      attachmentDraftId: z.string().uuid().optional(),
      attachmentIds: z.array(z.string().uuid()).min(1).max(10).optional(),
    })
    .strict(),
  z.object({ action: z.literal('edit'), sessionId: id, inputId: id, version }).strict(),
  z.object({ action: z.literal('save'), sessionId: id, inputId: id, version, content }).strict(),
  z.object({ action: z.literal('cancel-edit'), sessionId: id, inputId: id, version }).strict(),
  z.object({ action: z.literal('delete'), sessionId: id, inputId: id, version }).strict(),
  z.object({ action: z.literal('steer'), sessionId: id, inputId: id, version, runId: id }).strict(),
  z.object({ action: z.literal('unsteer'), sessionId: id, inputId: id, version }).strict(),
  z
    .object({
      action: z.literal('remove-attachment'),
      sessionId: id,
      inputId: id,
      version,
      attachmentId: z.string().uuid(),
    })
    .strict(),
  z.object({ action: z.literal('resume'), sessionId: id }).strict(),
  z.object({ action: z.literal('stop'), sessionId: id }).strict(),
]);
export type SessionInputRequest = z.infer<typeof sessionInputRequestSchema>;

/** 模型选择只保存档案与模型引用，不保存密钥；派发时由主进程现解析。 */
export interface SessionInputModelSelection {
  profileId: string;
  offeringId: string;
}

export interface SessionInputResult {
  queue: SessionInputQueue;
  /** 动作的实际结果；冲突时返回当前状态而不是伪报成功。 */
  outcome:
    | 'ok'
    | 'version-conflict'
    | 'frozen'
    | 'run-closed'
    | 'not-steerable'
    /** 正文为空且没有附件，不能保存。 */
    | 'empty'
    | 'limit-exceeded'
    | 'missing';
  inputId?: string;
}
