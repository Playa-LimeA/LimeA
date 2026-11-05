export type KnowledgeBaseStatus = 'active' | 'disabled' | 'deleting';
export interface KnowledgeBase {
  baseId: string;
  name: string;
  purpose: string;
  language: string;
  status: KnowledgeBaseStatus;
  revision: number;
  createdAt: number;
  updatedAt: number;
}
export interface KnowledgeBinding {
  sessionId: string;
  baseId: string;
  access: 'read' | 'write';
  revoked: boolean;
  revision: number;
  updatedAt: number;
}
export interface KnowledgeSource {
  sourceId: string;
  baseId: string;
  name: string;
  currentVersionId: string | null;
  status: 'active' | 'disabled';
  createdAt: number;
  updatedAt: number;
}
export interface KnowledgeSourceVersion {
  versionId: string;
  sourceId: string;
  baseId: string;
  format: 'text' | 'markdown' | 'pdf';
  byteLength: number;
  hash: string;
  status: 'staging' | 'sealed' | 'failed';
  operationKey: string;
  fingerprint: string;
  previousVersionId?: string | null;
  originalPath: string;
  createdAt: number;
  sealedAt: number | null;
  error: string | null;
}
export interface KnowledgeExtraction {
  extractionId: string;
  versionId: string;
  baseId: string;
  extractor: string;
  encoding: string | null;
  status: 'extracting' | 'complete' | 'partial' | 'failed';
  current: boolean;
  pageCount: number | null;
  limitations: string[];
  createdAt: number;
  finishedAt: number | null;
}
export interface KnowledgeTextBlock {
  blockId: string;
  extractionId: string;
  versionId: string;
  baseId: string;
  ordinal: number;
  text: string;
  page?: number;
  startLine?: number;
  endLine?: number;
  startOffset?: number;
  endOffset?: number;
  status: 'text' | 'no-text' | 'failed';
  error?: string;
}
export interface KnowledgeManifest {
  manifestId: string;
  baseId: string;
  rootPath: string;
  rootIdentity: string;
  directoryCursors: Record<string, { directoryIdentity: string; offset: number }>;
  recursive: boolean;
  status: 'scanning' | 'scanned' | 'interrupted' | 'failed';
  revision: number;
  pendingDirectories: string[];
  error: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface KnowledgeManifestEntry {
  entryId: string;
  manifestId: string;
  baseId: string;
  path: string;
  relativePath: string;
  identity: string | null;
  byteLength: number | null;
  format: 'text' | 'markdown' | 'pdf' | null;
  status: 'pending' | 'importing' | 'imported' | 'excluded' | 'failed';
  reason: string | null;
  versionId: string | null;
  updatedAt: number;
}
export interface KnowledgeRange {
  versionId: string;
  extractionId: string;
  blockId: string;
  start: number;
  end: number;
}
export interface KnowledgeCitation extends KnowledgeRange {
  citationId: string;
  baseId: string;
  sourceId: string;
  quoteHash: string;
  quote: string;
}
export type KnowledgeTaskStatus =
  'pending' | 'active' | 'paused' | 'needs-attention' | 'completed' | 'partial' | 'cancelled';
export interface KnowledgeTask {
  taskId: string;
  baseId: string;
  sessionId: string;
  goal: string;
  status: KnowledgeTaskStatus;
  generation: number;
  inputRevision: number;
  ruleVersion: string;
  manifestIds: string[];
  versionIds: string[];
  ranges: KnowledgeRange[];
  exclusions: string[];
  runIds: string[];
  issues: string[];
  createdAt: number;
  updatedAt: number;
}
export interface KnowledgeRetrievalReceipt {
  receiptId: string;
  baseId: string;
  taskId: string | null;
  sessionId: string;
  runId: string | null;
  kind: 'source' | 'page' | 'checkpoint';
  pageRange?: { start: number; end: number; totalLength: number };
  ranges: KnowledgeRange[];
  pageId: string | null;
  revisionId: string | null;
  checkpointId: string | null;
  content: string;
  citations: KnowledgeCitation[];
  createdAt: number;
}
export interface KnowledgeDelivery {
  deliveryId: string;
  receiptId: string;
  attemptId: string;
  projectionVersion: string;
  ranges: KnowledgeRange[];
  bodyIncluded: boolean;
  createdAt: number;
}
export interface KnowledgeCheckpoint {
  checkpointId: string;
  taskId: string;
  baseId: string;
  generation: number;
  inputRevision: number;
  operationKey: string;
  fingerprint: string;
  note: string;
  ranges: KnowledgeRange[];
  receiptIds: string[];
  parentCheckpointIds: string[];
  citations: KnowledgeCitation[];
  pageIds: string[];
  noNewContentReason: string | null;
  createdAt: number;
}
export interface KnowledgePage {
  pageId: string;
  baseId: string;
  title: string;
  revisionId: string;
  maintenance: 'model' | 'human';
  stale: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface KnowledgePageRevision {
  revisionId: string;
  pageId: string;
  baseId: string;
  title: string;
  content: string;
  citations: KnowledgeCitation[];
  links: string[];
  author: 'model' | 'human';
  taskId: string | null;
  createdAt: number;
}
export interface KnowledgePageCandidate {
  pageId: string;
  expectedRevision: string | null;
  title: string;
  content: string;
  citations: KnowledgeCitation[];
  links: string[];
}
export interface KnowledgeChangeSet {
  changeSetId: string;
  baseId: string;
  taskId: string;
  generation: number;
  inputRevision: number;
  operationKey: string;
  fingerprint: string;
  status: 'draft' | 'published' | 'conflict' | 'review' | 'superseded';
  candidates: KnowledgePageCandidate[];
  revisionIds: string[];
  error: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface KnowledgeSearchHit {
  kind: 'source' | 'page' | 'checkpoint';
  id: string;
  baseId: string;
  title: string;
  excerpt: string;
  versionId?: string;
  extractionId?: string;
  blockId?: string;
  pageId?: string;
  revisionId?: string;
  checkpointId?: string;
}
export interface KnowledgeCursor {
  revision: number;
  after: string;
}
export interface KnowledgeSearchResult {
  items: KnowledgeSearchHit[];
  nextCursor: KnowledgeCursor | null;
  complete: boolean;
  scanned: number;
  revision: number;
}
export interface KnowledgePageResult<T> {
  items: T[];
  nextCursor: string | null;
}
export interface KnowledgeTaskFinish {
  task: KnowledgeTask;
  issues: string[];
  uncovered: KnowledgeRange[];
}
export interface KnowledgeDeleteImpact {
  baseId: string;
  sources: number;
  pages: number;
  humanPages: number;
  tasks: number;
  byteLength: number;
}
