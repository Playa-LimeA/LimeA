import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9_-]+$/);
const pagination = {
  cursor: z.string().max(2048).optional(),
  limit: z.number().int().min(1).max(50).optional(),
};
const range = {
  offset: z.number().int().nonnegative().optional(),
  maxBytes: z.number().int().min(256).max(24576).optional(),
};

/** 设置页仅能调用明确业务操作；原文按受管版本读取，不接受任意本地路径。 */
export const knowledgeRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('listBases'), ...pagination }).strict(),
  z.object({ action: z.literal('getBase'), baseId: id }).strict(),
  z
    .object({
      action: z.literal('createBase'),
      name: z.string().trim().min(1).max(120),
      purpose: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('updateBase'),
      baseId: id,
      name: z.string().trim().min(1).max(120).optional(),
      purpose: z.string().max(2000).optional(),
      enabled: z.boolean().optional(),
    })
    .strict(),
  z.object({ action: z.literal('getDeleteImpact'), baseId: id }).strict(),
  z
    .object({
      action: z.literal('deleteBase'),
      baseId: id,
      confirmName: z.string().min(1).max(120),
      keepHumanPages: z.boolean().optional(),
    })
    .strict(),
  z.object({ action: z.literal('listSources'), baseId: id, ...pagination }).strict(),
  z
    .object({ action: z.literal('updateSource'), baseId: id, sourceId: id, enabled: z.boolean() })
    .strict(),
  z
    .object({ action: z.literal('listSourceVersions'), baseId: id, sourceId: id, ...pagination })
    .strict(),
  z.object({ action: z.literal('readSource'), baseId: id, sourceVersionId: id, ...range }).strict(),
  z
    .object({
      action: z.literal('readSourceBytes'),
      baseId: id,
      sourceVersionId: id,
      offset: z.number().int().nonnegative(),
      length: z.number().int().positive().max(1048576),
    })
    .strict(),
  z.object({ action: z.literal('listPages'), baseId: id, ...pagination }).strict(),
  z
    .object({
      action: z.literal('readPage'),
      baseId: id,
      pageId: id,
      revisionId: id.optional(),
      ...range,
    })
    .strict(),
  z
    .object({ action: z.literal('listPageVersions'), baseId: id, pageId: id, ...pagination })
    .strict(),
  z
    .object({
      action: z.literal('savePage'),
      baseId: id,
      pageId: id,
      expectedRevision: id,
      title: z.string().min(1).max(200),
      body: z.string().max(49152),
    })
    .strict(),
  z
    .object({
      action: z.literal('acceptDraft'),
      baseId: id,
      draftId: id,
      expectedRevision: id.nullable(),
    })
    .strict(),
  z.object({ action: z.literal('listTasks'), baseId: id, ...pagination }).strict(),
  z.object({ action: z.literal('readTask'), baseId: id, taskId: id, ...pagination }).strict(),
  z.object({ action: z.literal('pauseTask'), baseId: id, taskId: id }).strict(),
  z
    .object({
      action: z.literal('search'),
      baseId: id,
      query: z.string().trim().min(1).max(256),
      limit: z.number().int().min(1).max(20).optional(),
      cursor: z
        .object({ revision: z.number().int().nonnegative(), after: z.string().max(2048) })
        .strict()
        .optional(),
    })
    .strict(),
  z.object({ action: z.literal('resolveCitation'), citationId: id, ...range }).strict(),
]);

export type KnowledgeRequest = z.infer<typeof knowledgeRequestSchema>;

export interface KnowledgeList<T> {
  items: T[];
  nextCursor: string | null;
}

export interface KnowledgeTextView {
  title: string;
  text: string;
  offset: number;
  nextOffset: number | null;
  /** 可读位置说明，如页码、行号；版本身份由后端固定。 */
  location: string;
  versionLabel: string;
  sourceVersionId?: string;
  citationId?: string;
  status: 'current' | 'historical' | 'disabled';
  kind: 'source' | 'page' | 'note';
  verified: boolean;
  baseId?: string;
  pdf?: { sourceVersionId: string; byteLength: number; page: number };
  citations?: { citationId: string; label: string }[];
  limitations?: string[];
}

export interface KnowledgeReply {
  revision: number;
  base?: import('./knowledge').KnowledgeBase;
  bases?: KnowledgeList<import('./knowledge').KnowledgeBase>;
  sources?: KnowledgeList<import('./knowledge').KnowledgeSource>;
  pages?: KnowledgeList<import('./knowledge').KnowledgePage>;
  tasks?: KnowledgeList<import('./knowledge').KnowledgeTask>;
  versions?: KnowledgeList<import('./knowledge').KnowledgeSourceVersion>;
  pageVersions?: KnowledgeList<import('./knowledge').KnowledgePageRevision>;
  search?: import('./knowledge').KnowledgeSearchResult;
  task?: import('./knowledge').KnowledgeTask;
  taskSession?: {
    sessionId: string;
    conversationMode: import('../conversation-modes').ActiveConversationMode;
  } | null;
  checkpoints?: KnowledgeList<import('./knowledge').KnowledgeCheckpoint>;
  impact?: import('./knowledge').KnowledgeDeleteImpact;
  view?: KnowledgeTextView;
  bytes?: { base64: string; offset: number; totalBytes: number };
  /** 其他动作的确定性回执；不回显原始文件内容。 */
  result?: unknown;
}

export interface KnowledgeApi {
  knowledgeRequest(input: KnowledgeRequest): Promise<KnowledgeReply>;
}
