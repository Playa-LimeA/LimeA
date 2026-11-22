import type { ModelTokenUsage } from './model-attempts.ts';

/** All archive identities are scoped by the real run in the repository. */
export interface ContextArchiveJob {
  jobId: string;
  sessionId: string;
  ownerRunId: string;
  generation: number;
  ruleVersion: string;
  status: 'freezing' | 'ready' | 'published';
  fromSequence: number;
  throughSequence: number;
  expectedThroughSequence: number;
  previousRootPageId: string | null;
  sourceHash: string | null;
  chunkCount: number;
  sourceBytes: number;
  pageCount: number;
  createdAt: number;
}

export interface ContextArchiveOrigin {
  messageId: string;
  sequence: number;
  runId: string;
  role: string;
  messageStatus: string;
  revision: number;
  recordId: string;
  kind:
    | 'message'
    | 'part'
    | 'tool'
    | 'interaction'
    | 'subagent-observation'
    | 'command-observation'
    | 'user-steer'
    | 'user-attachment';
  partId?: string;
  ordinal?: number;
  state?: string;
  executionId?: string;
  offset: number;
  offsetUnit: 'utf8-byte';
  totalLength: number;
}

export interface ContextArchiveChunk {
  chunkId: string;
  jobId: string;
  ordinal: number;
  text: string;
  hash: string;
  origin: ContextArchiveOrigin;
}

/** UTF-16 ranges of the immutable entity. Hash is for the entire entity. */
export interface ContextArchiveInput {
  kind: 'chunk' | 'page';
  id: string;
  hash: string;
  start: number;
  end: number;
}

export interface ContextArchivePage {
  pageId: string;
  jobId: string;
  title: string;
  level: number;
  content: string;
  hash: string;
  inputHash: string;
  inputs: ContextArchiveInput[];
  attemptId: string;
  createdAt: number;
}

export interface ContextArchiveHead {
  sessionId: string;
  jobId: string;
  rootPageId: string;
  throughSequence: number;
  revision: number;
  summary: string;
}

export interface ContextArchiveLease {
  runId: string;
  jobId: string;
  generation: number;
}

export interface ContextArchivePagePlan extends ContextArchiveLease {
  pageId: string;
  title: string;
  level: number;
  inputs: ContextArchiveInput[];
}

export type ContextArchiveQuery =
  | { action: 'list'; cursor?: string; limit?: number }
  | { action: 'search'; query: string; cursor?: string; limit?: number }
  | {
      action: 'read';
      target: 'page' | 'source';
      id: string;
      start?: number;
      maxBytes?: number;
      referencesCursor?: string;
      /** Host-selected bound; not an authority or a model-supplied scope. */
      referencesLimit?: number;
    };

export interface ContextArchiveEntry {
  id: string;
  kind: 'page' | 'source';
  title: string;
  excerpt?: string;
  level?: number;
  length: number;
}

export interface ContextArchiveQueryResult {
  action: ContextArchiveQuery['action'];
  head: Omit<ContextArchiveHead, 'sessionId' | 'summary'> | null;
  items?: ContextArchiveEntry[];
  nextCursor?: string | null;
  complete?: boolean;
  scanned?: number;
  entry?: ContextArchiveEntry;
  content?: string;
  start?: number;
  nextStart?: number | null;
  origin?: ContextArchiveOrigin;
  references?: ContextArchiveInput[];
  nextReferencesCursor?: string | null;
}

export interface ContextArchiveAttemptResult extends ContextArchiveLease {
  attemptId: string;
  content: string;
  usage?: ModelTokenUsage;
}
