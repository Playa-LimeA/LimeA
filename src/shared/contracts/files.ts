import { z } from 'zod';
import { previewImageSchema, type PreviewImage } from './local-images.ts';

export const FILE_LIMITS = {
  directoryItems: 20_000,
  directoryBytes: 4 * 1024 * 1024 - 512 * 1024,
  subscriptionPaths: 1024,
  subscriptionBytes: 256 * 1024,
  watchers: 256,
  previewBytes: 256 * 1024,
  previewLines: 2000,
  lineBytes: 8192,
  scanBytes: 1024 * 1024,
  seekScanBytes: 32 * 1024 * 1024,
  seekExecutionMs: 1000,
  seekQueueMs: 2000,
  seekIndexBytes: 8 * 1024 * 1024,
  seekIndexFiles: 32,
  highlightBytes: 128 * 1024,
  highlightLines: 1000,
  highlightLineLength: 4096,
  highlightPrepareMs: 2000,
  highlightExecutionMs: 2000,
  highlightTokens: 40_000,
  highlightOutputBytes: 1024 * 1024,
} as const;

/** 只统一表示形式；实际路径和打开后身份仍须由后台核对。 */
export function normalizeRelativePath(
  input: string,
  platform: 'win32' | 'posix' = 'posix',
): string {
  if (input.includes('\0') || /^[\\/]|^[a-z]:/i.test(input)) throw new Error('path-denied');
  const value = platform === 'win32' ? input.replaceAll('\\', '/') : input;
  const parts = value.split('/');
  if (parts.includes('..') || (platform === 'win32' && value.includes(':')))
    throw new Error('path-denied');
  return parts.filter((part) => part !== '' && part !== '.').join('/') || '.';
}
export const relativePathSchema = z
  .string()
  .min(1)
  .max(32768)
  .refine((value) => {
    try {
      return (
        normalizeRelativePath(value) === value && !value.includes('\\') && !value.includes(':')
      );
    } catch {
      return false;
    }
  });
const id = z.string().min(1).max(128);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const fileContextSchema = z.strictObject({
  backendEpoch: id,
  viewId: id,
  generation: revision,
  requestId: id,
});
export type FileContext = z.infer<typeof fileContextSchema>;
const context = fileContextSchema.shape;
export const fileLocationSchema = z
  .strictObject({
    line: revision.min(1),
    endLine: revision.min(1).optional(),
    contextBefore: z.number().int().min(0).max(20).optional(),
  })
  .refine((location) => location.endLine === undefined || location.endLine >= location.line);
export type FileLocation = z.infer<typeof fileLocationSchema>;
const externalFileApplicationSchema = z.enum(['file-manager', 'vscode']);
export type ExternalFileApplication = z.infer<typeof externalFileApplicationSchema>;
export type FileExternalOpenIcons = Partial<Record<ExternalFileApplication, string>>;
export const fileRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('openView'),
    workspaceId: id,
    sessionId: id.optional(),
    generation: revision,
    requestId: id,
  }),
  z.strictObject({
    type: z.literal('ackSnapshot'),
    ...context,
    initialSnapshotId: id,
    initialSequence: revision,
  }),
  z.strictObject({
    type: z.literal('syncSubscriptions'),
    ...context,
    subscriptionRevision: revision,
    directories: z
      .array(relativePathSchema)
      .max(FILE_LIMITS.subscriptionPaths)
      .refine(
        (paths) =>
          paths.reduce((size, path) => size + new TextEncoder().encode(path).length, 0) <=
          FILE_LIMITS.subscriptionBytes,
      )
      .refine((paths) => paths[0] === '.' && new Set(paths).size === paths.length),
  }),
  z.strictObject({
    type: z.literal('listDirectory'),
    ...context,
    relativePath: relativePathSchema,
    refresh: z.boolean().optional(),
  }),
  z
    .strictObject({
      type: z.literal('readPreview'),
      ...context,
      relativePath: relativePathSchema,
      cursor: id.optional(),
      location: fileLocationSchema.optional(),
    })
    .refine((input) => !(input.cursor && input.location)),
  z.strictObject({ type: z.literal('highlightPreview'), ...context, previewId: id }),
  z.strictObject({
    type: z.literal('openExternally'),
    ...context,
    relativePath: relativePathSchema,
    application: externalFileApplicationSchema,
  }),
  z.strictObject({
    type: z.literal('searchFiles'),
    ...context,
    query: z.string().trim().min(1).max(256),
    scope: relativePathSchema.optional(),
    refresh: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('cancelRequest'), ...context, targetRequestId: id }),
  z.strictObject({ type: z.literal('disposeView'), ...context }),
]);
export type FileRequest = z.infer<typeof fileRequestSchema>;
export type FileCall<K extends FileRequest['type']> = Extract<FileRequest, { type: K }>;
export const fileErrorCodeSchema = z.enum([
  'image-too-large',
  'image-invalid',
  'invalid-input',
  'workspace-unselected',
  'workspace-unavailable',
  'workspace-changed',
  'path-denied',
  'entry-missing',
  'permission-denied',
  'not-regular-file',
  'version-changed',
  'invalid-cursor',
  'cancelled',
  'timeout',
  'view-closed',
  'stale-generation',
  'backend-restarted',
  'io-failed',
  'external-app-unavailable',
  'external-open-failed',
]);
export type FileErrorCode = z.infer<typeof fileErrorCodeSchema>;
export class FileBrowserError extends Error {
  readonly code: FileErrorCode;
  constructor(code: FileErrorCode) {
    super(code);
    this.code = code;
    this.name = 'FileBrowserError';
  }
}
export type FileReply<T> =
  { ok: true; value: T } | { ok: false; error: { code: FileErrorCode; retryable: boolean } };
export const watchStatusSchema = z.strictObject({
  relativePath: relativePathSchema,
  watchState: z.enum(['watched', 'snapshot-only', 'error']),
  reason: z
    .enum([
      'network',
      'limit',
      'initializing',
      'ready-timeout',
      'policy',
      'permission',
      'io',
      'overflow',
    ])
    .optional(),
  subscriptionRevision: revision,
  statusRevision: revision,
});
export type WatchStatus = z.infer<typeof watchStatusSchema>;
export const directoryEntrySchema = z.strictObject({
  relativePath: relativePathSchema,
  name: z.string().max(32768),
  kind: z.enum(['directory', 'file', 'symlink', 'unknown']),
});
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>;
export interface DirectorySnapshot {
  snapshotId: string;
  relativePath: string;
  sourceRevision: number;
  baseSequence: number;
  watchStatus: WatchStatus;
  kind: 'complete' | 'too-large';
  entries: DirectoryEntry[];
  totalCount?: number;
  observedCount?: number;
  limitReason?: string;
  stale: boolean;
}
export interface OpenFileView {
  backendEpoch: string;
  viewId: string;
  generation: number;
  requestId: string;
  initialSnapshotId: string;
  initialSequence: number;
  rootSnapshot: DirectorySnapshot;
}
interface PreviewBase {
  previewId: string;
  fileVersion: string;
  relativePath: string;
  size: number;
}
export const previewLocationSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('located'),
      requestedLine: revision.min(1),
      requestedEndLine: revision.min(1).optional(),
      resolvedStartLine: revision.min(1),
      resolvedEndLine: revision.min(1),
      rangeComplete: z.boolean(),
    })
    .refine((location) => {
      const end = location.requestedEndLine ?? location.requestedLine;
      return (
        end >= location.requestedLine &&
        location.resolvedStartLine === location.requestedLine &&
        location.resolvedEndLine >= location.resolvedStartLine &&
        location.resolvedEndLine <= end &&
        location.rangeComplete === (location.resolvedEndLine === end)
      );
    }),
  z.strictObject({
    kind: z.literal('line-out-of-range'),
    requestedLine: revision.min(1),
    totalLines: revision,
  }),
  z.strictObject({
    kind: z.literal('seek-limited'),
    requestedLine: revision.min(1),
    reason: z.enum(['byte-budget', 'scan-time-budget', 'queue-timeout']),
  }),
]);
export type PreviewLocation = z.infer<typeof previewLocationSchema>;
export type PreviewResult = PreviewBase &
  (
    | {
        kind: 'image';
        image: PreviewImage;
        /** 原图尺寸；预览可能已被归一化缩小，读图工具的源图限制要按这套数值判断。 */
        source: { width: number; height: number };
      }
    | {
        kind: 'text' | 'truncated';
        content: string;
        startLine: number;
        lineCount: number;
        location?: PreviewLocation;
        nextCursor?: string;
        reason?: 'lines' | 'bytes' | 'long-line' | 'scan-limit';
        encoding: 'UTF-8';
        language: string;
      }
    | { kind: 'binary'; reason: 'nul' | 'control-characters' }
    | { kind: 'unsupported'; encodingHint: 'UTF-16' | 'unknown'; supportedEncodings: ['UTF-8'] }
  );
export interface HighlightToken {
  content: string;
  color?: string;
  lightColor?: string;
  offset: number;
}
export type HighlightResult =
  | {
      kind: 'highlighted';
      previewId: string;
      fileVersion: string;
      fg?: string;
      bg?: string;
      tokens: HighlightToken[][];
    }
  | { kind: 'plain'; previewId: string; fileVersion: string; reason: string };
export interface FileSearchResult {
  results: string[];
  builtAt: number;
  freshness: 'fresh' | 'stale';
  kind: 'complete' | 'partial';
  reason?: 'time-limit' | 'candidate-limit' | 'byte-limit' | 'permission' | 'io';
}
export type FileChange =
  | { type: 'directory-invalidated'; relativePath: string; sourceRevision: number; reason: string }
  | { type: 'preview-invalidated'; relativePath: string; fileVersion: string; reason: string }
  | { type: 'watch-state-changed'; watchStatus: WatchStatus }
  | { type: 'search-stale'; scopeKey: string; reason: string }
  | { type: 'resync-required' | 'view-invalidated'; reason: string };
export interface FileEvent {
  backendEpoch: string;
  viewId: string;
  generation: number;
  sequence: number;
  changes: FileChange[];
}
export interface FileResults {
  openView: OpenFileView;
  ackSnapshot: null;
  syncSubscriptions: { appliedRevision: number; watchStatuses: WatchStatus[] };
  listDirectory: DirectorySnapshot;
  readPreview: PreviewResult;
  highlightPreview: HighlightResult;
  openExternally: null;
  searchFiles: FileSearchResult;
  cancelRequest: null;
  disposeView: null;
}
export interface FilesApi {
  files: {
    getExternalOpenIcons?(): Promise<FileExternalOpenIcons>;
    /** 预加载的批量传输通道：字符串跨 contextBridge，领域对象在界面线程解析，避免逐对象冻结。 */
    requestSerialized?: (input: FileRequest) => Promise<string>;
    request<K extends FileRequest['type']>(input: FileCall<K>): Promise<FileResults[K]>;
    onEvent(listener: (event: FileEvent) => void): () => void;
  };
}

const utf8Bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
export const directorySnapshotSchema = z
  .strictObject({
    snapshotId: id,
    relativePath: relativePathSchema,
    sourceRevision: revision,
    baseSequence: revision,
    watchStatus: watchStatusSchema,
    kind: z.enum(['complete', 'too-large']),
    entries: z.array(directoryEntrySchema).max(FILE_LIMITS.directoryItems),
    totalCount: revision.optional(),
    observedCount: revision.optional(),
    limitReason: z.string().max(128).optional(),
    stale: z.boolean(),
  })
  .refine((snapshot) => snapshot.kind !== 'too-large' || snapshot.entries.length === 0)
  .refine((snapshot) => utf8Bytes(snapshot) <= 4 * 1024 * 1024);
const previewBase = {
  previewId: id,
  fileVersion: id,
  relativePath: relativePathSchema,
  size: revision,
};
const previewText = {
  ...previewBase,
  content: z.string().max(FILE_LIMITS.previewBytes),
  startLine: revision.min(1),
  lineCount: revision.max(FILE_LIMITS.previewLines),
  location: previewLocationSchema.optional(),
  nextCursor: id.optional(),
  encoding: z.literal('UTF-8'),
  language: z.string().max(32),
};
const previewReason = z.enum(['lines', 'bytes', 'long-line', 'scan-limit']);
export const previewResultSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      ...previewBase,
      kind: z.literal('image'),
      image: previewImageSchema,
      source: z.strictObject({
        width: z.number().int().positive().max(32768),
        height: z.number().int().positive().max(32768),
      }),
    }),
    z.strictObject({ ...previewText, kind: z.literal('text'), reason: previewReason.optional() }),
    z.strictObject({ ...previewText, kind: z.literal('truncated'), reason: previewReason }),
    z.strictObject({
      ...previewBase,
      kind: z.literal('binary'),
      reason: z.enum(['nul', 'control-characters']),
    }),
    z.strictObject({
      ...previewBase,
      kind: z.literal('unsupported'),
      encodingHint: z.enum(['UTF-16', 'unknown']),
      supportedEncodings: z.tuple([z.literal('UTF-8')]),
    }),
  ])
  .refine(
    (preview) =>
      utf8Bytes(preview) <=
      (preview.kind === 'image' ? 6 * 1024 * 1024 + 8192 : FILE_LIMITS.previewBytes + 8192),
  )
  .refine((preview) => {
    if (!('content' in preview)) return true;
    const count = preview.content.length
      ? preview.content.split('\n').length - Number(preview.content.endsWith('\n'))
      : 0;
    if (preview.lineCount !== count) return false;
    return (
      preview.location?.kind !== 'located' ||
      (preview.location.resolvedStartLine >= preview.startLine &&
        preview.location.resolvedEndLine - preview.startLine < count)
    );
  });
const highlightBase = { previewId: id, fileVersion: id };
const highlightColor = z.string().regex(/^#[\da-f]{6}(?:[\da-f]{2})?$/i);
export const highlightResultSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      ...highlightBase,
      kind: z.literal('highlighted'),
      fg: highlightColor.optional(),
      bg: highlightColor.optional(),
      tokens: z
        .array(
          z
            .array(
              z.strictObject({
                content: z.string().max(FILE_LIMITS.highlightBytes),
                offset: revision,
                color: highlightColor.optional(),
                lightColor: highlightColor.optional(),
              }),
            )
            .max(FILE_LIMITS.highlightTokens),
        )
        .max(FILE_LIMITS.highlightLines)
        .refine(
          (lines) =>
            lines.reduce((count, line) => count + line.length, 0) <= FILE_LIMITS.highlightTokens,
        ),
    }),
    z.strictObject({ ...highlightBase, kind: z.literal('plain'), reason: z.string().max(128) }),
  ])
  .refine((result) => utf8Bytes(result) <= FILE_LIMITS.highlightOutputBytes + 8192);
export const fileSearchResultSchema = z
  .strictObject({
    results: z.array(relativePathSchema).max(200),
    builtAt: revision,
    freshness: z.enum(['fresh', 'stale']),
    kind: z.enum(['complete', 'partial']),
    reason: z.enum(['time-limit', 'candidate-limit', 'byte-limit', 'permission', 'io']).optional(),
  })
  .refine((result) => result.kind !== 'partial' || result.reason !== undefined)
  .refine((result) => utf8Bytes(result) <= 256 * 1024);
export const fileResultSchemas = {
  openView: z
    .strictObject({
      ...fileContextSchema.shape,
      initialSnapshotId: id,
      initialSequence: revision,
      rootSnapshot: directorySnapshotSchema,
    })
    .refine((result) => utf8Bytes(result) <= 4 * 1024 * 1024),
  ackSnapshot: z.null(),
  syncSubscriptions: z
    .strictObject({
      appliedRevision: revision,
      watchStatuses: z.array(watchStatusSchema).max(FILE_LIMITS.subscriptionPaths),
    })
    .refine((result) => utf8Bytes(result) <= 512 * 1024),
  listDirectory: directorySnapshotSchema,
  readPreview: previewResultSchema,
  highlightPreview: highlightResultSchema,
  openExternally: z.null(),
  searchFiles: fileSearchResultSchema,
  cancelRequest: z.null(),
  disposeView: z.null(),
} as const;
export const fileEventSchema = z
  .strictObject({
    backendEpoch: id,
    viewId: id,
    generation: revision,
    sequence: revision,
    changes: z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({
            type: z.literal('directory-invalidated'),
            relativePath: relativePathSchema,
            sourceRevision: revision,
            reason: z.string().max(128),
          }),
          z.strictObject({
            type: z.literal('preview-invalidated'),
            relativePath: relativePathSchema,
            fileVersion: id,
            reason: z.string().max(128),
          }),
          z.strictObject({
            type: z.literal('watch-state-changed'),
            watchStatus: watchStatusSchema,
          }),
          z.strictObject({
            type: z.literal('search-stale'),
            scopeKey: relativePathSchema,
            reason: z.string().max(128),
          }),
          z.strictObject({ type: z.literal('resync-required'), reason: z.string().max(128) }),
          z.strictObject({ type: z.literal('view-invalidated'), reason: z.string().max(128) }),
        ]),
      )
      .max(256),
  })
  .refine((event) => utf8Bytes(event) <= 256 * 1024 + 1024);

/** 同时用于同步响应、目录快照和事件，防止同代次的 initializing 回滚 watched。 */
export function isNewerWatchStatus(
  next: WatchStatus,
  previous: WatchStatus | undefined,
  appliedRevision: number,
): boolean {
  if (next.subscriptionRevision < appliedRevision) return false;
  return (
    !previous ||
    next.subscriptionRevision > previous.subscriptionRevision ||
    (next.subscriptionRevision === previous.subscriptionRevision &&
      next.statusRevision > previous.statusRevision)
  );
}

export function selectSubscriptionPaths(expanded: Iterable<string>, activeFile?: string): string[] {
  const paths = new Set<string>(['.']);
  if (activeFile) {
    const parts = activeFile.split('/');
    parts.pop();
    for (let index = 1; index <= parts.length; index++) paths.add(parts.slice(0, index).join('/'));
  }
  const sorted = [...expanded].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const path of sorted) paths.add(path);
  let bytes = 0;
  const selected: string[] = [];
  const encoder = new TextEncoder();
  for (const path of paths) {
    // 同时为 JSON 转义留预算，特殊名称不能让正常同步越过主进程的信封上限。
    const length = encoder.encode(JSON.stringify(path)).length + 1;
    if (selected.length >= FILE_LIMITS.subscriptionPaths) break;
    if (bytes + length > FILE_LIMITS.subscriptionBytes) continue;
    bytes += length;
    selected.push(path);
  }
  return selected;
}
