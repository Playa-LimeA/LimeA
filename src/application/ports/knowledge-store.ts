import type {
  KnowledgeBase,
  KnowledgeBinding,
  KnowledgeSource,
  KnowledgeSourceVersion,
  KnowledgeExtraction,
  KnowledgeTextBlock,
  KnowledgeManifest,
  KnowledgeManifestEntry,
  KnowledgeTask,
  KnowledgeRetrievalReceipt,
  KnowledgeDelivery,
  KnowledgeCheckpoint,
  KnowledgePage,
  KnowledgePageRevision,
  KnowledgeChangeSet,
  KnowledgeSearchResult,
  KnowledgeCursor,
  KnowledgePageResult,
  KnowledgeTaskFinish,
  KnowledgeDeleteImpact,
} from '../../shared/contracts/knowledge.ts';
export interface KnowledgeStore {
  listKnowledgeBases(input?: {
    sessionId?: string;
    includeDisabled?: boolean;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeBase>>;
  getKnowledgeBase(baseId: string): Promise<KnowledgeBase | null>;
  saveKnowledgeBase(input: {
    base: KnowledgeBase;
    expectedRevision: number | null;
  }): Promise<KnowledgeBase>;
  getKnowledgeBinding(input: {
    sessionId: string;
    baseId: string;
  }): Promise<KnowledgeBinding | null>;
  saveKnowledgeBinding(binding: KnowledgeBinding): Promise<KnowledgeBinding>;
  saveKnowledgeManifest(input: {
    manifest: KnowledgeManifest;
    entries: KnowledgeManifestEntry[];
    expectedRevision: number | null;
  }): Promise<KnowledgeManifest>;
  getKnowledgeManifestEntry(entryId: string): Promise<KnowledgeManifestEntry | null>;
  getKnowledgeManifest(manifestId: string): Promise<KnowledgeManifest | null>;
  listKnowledgeManifests(input: {
    baseId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeManifest>>;
  listKnowledgeManifestEntries(input: {
    manifestId: string;
    cursor?: string;
    limit?: number;
    status?: KnowledgeManifestEntry['status'];
  }): Promise<KnowledgePageResult<KnowledgeManifestEntry>>;
  saveKnowledgeManifestEntry(entry: KnowledgeManifestEntry): Promise<KnowledgeManifestEntry>;
  beginKnowledgeSource(input: {
    source: KnowledgeSource;
    version: KnowledgeSourceVersion;
  }): Promise<KnowledgeSourceVersion>;
  writeKnowledgeSourceBytes(input: {
    versionId: string;
    ordinal: number;
    bytes: Uint8Array;
  }): Promise<void>;
  sealKnowledgeSource(input: {
    versionId: string;
    hash: string;
    now: number;
  }): Promise<KnowledgeSourceVersion>;
  failKnowledgeSource(input: { versionId: string; error: string; now: number }): Promise<void>;
  getKnowledgeSource(sourceId: string): Promise<KnowledgeSource | null>;
  updateKnowledgeSourceStatus(input: {
    sourceId: string;
    status: KnowledgeSource['status'];
    now: number;
  }): Promise<KnowledgeSource>;
  getKnowledgeSourceVersion(versionId: string): Promise<KnowledgeSourceVersion | null>;
  listKnowledgeSources(input: {
    baseId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeSource>>;
  listKnowledgeSourceVersions(input: {
    sourceId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeSourceVersion>>;
  readKnowledgeSourceBytes(input: {
    versionId: string;
    offset: number;
    length: number;
  }): Promise<Uint8Array>;
  saveKnowledgeExtraction(input: {
    extraction: KnowledgeExtraction;
    blocks: KnowledgeTextBlock[];
  }): Promise<KnowledgeExtraction>;
  getKnowledgeExtraction(extractionId: string): Promise<KnowledgeExtraction | null>;
  listKnowledgeExtractions(versionId: string): Promise<KnowledgeExtraction[]>;
  getKnowledgeTextBlock(blockId: string): Promise<KnowledgeTextBlock | null>;
  listKnowledgeTextBlocks(input: {
    extractionId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeTextBlock>>;
  createKnowledgeTask(task: KnowledgeTask): Promise<KnowledgeTask>;
  getKnowledgeTask(taskId: string): Promise<KnowledgeTask | null>;
  listKnowledgeTasks(input: {
    baseId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeTask>>;
  updateKnowledgeTask(input: {
    task: KnowledgeTask;
    expectedGeneration: number;
    expectedInputRevision: number;
  }): Promise<KnowledgeTask>;
  finishKnowledgeTask(input: {
    taskId: string;
    generation: number;
    now: number;
  }): Promise<KnowledgeTaskFinish>;
  saveKnowledgeReceipt(receipt: KnowledgeRetrievalReceipt): Promise<KnowledgeRetrievalReceipt>;
  getKnowledgeReceipt(receiptId: string): Promise<KnowledgeRetrievalReceipt | null>;
  listKnowledgeReceipts(input: {
    runId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeRetrievalReceipt>>;
  recordKnowledgeDelivery(delivery: KnowledgeDelivery): Promise<void>;
  saveKnowledgeCheckpoint(checkpoint: KnowledgeCheckpoint): Promise<KnowledgeCheckpoint>;
  getKnowledgeCheckpoint(checkpointId: string): Promise<KnowledgeCheckpoint | null>;
  listKnowledgeCheckpoints(input: {
    taskId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeCheckpoint>>;
  stageKnowledgeChangeSet(changeSet: KnowledgeChangeSet): Promise<KnowledgeChangeSet>;
  getKnowledgeChangeSet(changeSetId: string): Promise<KnowledgeChangeSet | null>;
  listKnowledgeChangeSets(input: {
    taskId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgeChangeSet>>;
  publishKnowledgeChangeSet(input: {
    changeSetId: string;
    approveReview?: boolean;
    now: number;
  }): Promise<KnowledgeChangeSet>;
  resolveKnowledgeCitation(
    citationId: string,
  ): Promise<import('../../shared/contracts/knowledge.ts').KnowledgeCitation | null>;
  saveKnowledgeHumanPage(input: {
    pageId: string;
    baseId: string;
    expectedRevision: string;
    title: string;
    content: string;
    citations: import('../../shared/contracts/knowledge.ts').KnowledgeCitation[];
    now: number;
  }): Promise<KnowledgePageRevision>;
  listKnowledgePages(input: {
    baseId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgePage>>;
  listKnowledgePageVersions(input: {
    pageId: string;
    cursor?: string;
    limit?: number;
  }): Promise<KnowledgePageResult<KnowledgePageRevision>>;
  readKnowledgeTextRange(input: {
    extractionId: string;
    offset: number;
    maxBytes: number;
  }): Promise<{
    text: string;
    nextOffset: number | null;
    totalChars: number;
    page?: number;
    startLine?: number;
  }>;
  getKnowledgePage(input: {
    pageId: string;
    revisionId?: string;
  }): Promise<KnowledgePageRevision | null>;
  searchKnowledge(input: {
    baseIds: string[];
    query: string;
    kinds?: ('source' | 'page' | 'checkpoint')[];
    limit?: number;
    cursor?: KnowledgeCursor;
    scanLimit?: number;
    scanBytes?: number;
    historical?: boolean;
  }): Promise<KnowledgeSearchResult>;
  rebuildKnowledgeIndex(baseId: string): Promise<void>;
  recoverKnowledge(input: {
    now: number;
  }): Promise<{ tasks: number; sources: number; manifests: number }>;
  getKnowledgeDeleteImpact(baseId: string): Promise<KnowledgeDeleteImpact>;
  deleteKnowledgeBase(input: {
    baseId: string;
    keepHumanPages: boolean;
    now: number;
  }): Promise<KnowledgeDeleteImpact>;
}
