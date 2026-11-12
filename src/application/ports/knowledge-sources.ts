/**
 * 知识导入读取与解析来源的能力。实现负责真实路径与链接核验、身份核对、字节上限、
 * 编码识别和 PDF 工作线程；导入器只按清单编排，并把结果写入知识库存储。
 */
export type KnowledgeSourceFormat = 'text' | 'markdown' | 'pdf';

/** 来源读取与解析的失败，`code` 作为清单与提取记录中的原因。 */
export class KnowledgeSourceError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'KnowledgeSourceError';
  }
}

export interface KnowledgeInspectedSource {
  approvedPath: string;
  rootIdentity: string;
  identity: string;
  kind: 'directory' | 'file';
  byteLength: number;
  format: KnowledgeSourceFormat | undefined;
}
export interface KnowledgeScanEntry {
  relativePath: string;
  kind: 'file' | 'directory' | 'unsupported' | 'rejected' | 'failed';
  identity?: string;
  byteLength?: number;
  format?: KnowledgeSourceFormat;
  reason?: string;
}
export interface KnowledgeDirectoryCursor {
  directoryIdentity: string;
  offset: number;
}
export interface KnowledgeDirectoryPage {
  entries: KnowledgeScanEntry[];
  directoryIdentity: string;
  nextCursor?: KnowledgeDirectoryCursor;
}
export interface KnowledgeCopiedSource {
  sha256: string;
  byteLength: number;
  chunks: number;
  format: KnowledgeSourceFormat | undefined;
}
export interface KnowledgeParsedBlock {
  ordinal: number;
  text: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  page?: number;
}
export interface KnowledgeParsedText {
  extractorVersion: string;
  encoding: string;
  textLength: number;
  status: 'complete' | 'no-text';
  blocks: KnowledgeParsedBlock[];
}
export interface KnowledgePdfPage {
  page: number;
  status: 'text' | 'no-text' | 'failed';
  text: string;
  error?: string;
}
export interface KnowledgePdfResult {
  pageCount: number | null;
  status: 'complete' | 'partial' | 'failed';
  limitations: string[];
}

export interface KnowledgeSources {
  readonly textParserVersion: string;
  readonly pdfExtractor: string;
  inspectApproved(approvedPath: string): Promise<KnowledgeInspectedSource>;
  /** 一页目录扫描；调用方把这一页与目录队列和游标一起提交。 */
  scanDirectoryPage(input: {
    approvedPath: string;
    rootIdentity: string;
    relativeDirectory?: string;
    cursor?: KnowledgeDirectoryCursor;
    limit?: number;
    signal: AbortSignal;
  }): Promise<KnowledgeDirectoryPage>;
  /** 字节在返回前完成最终身份核对之前只作暂存。 */
  copy(input: {
    approvedPath: string;
    rootIdentity: string;
    relativePath?: string;
    expectedIdentity: string;
    signal: AbortSignal;
    onChunk: (chunk: Uint8Array, index: number) => Promise<void>;
  }): Promise<KnowledgeCopiedSource>;
  failureCode(error: unknown): string;
  parseText(bytes: Uint8Array): KnowledgeParsedText;
  splitText(text: string, page?: number): KnowledgeParsedBlock[];
  parsePdf(
    bytes: Uint8Array,
    onPage: (page: KnowledgePdfPage) => Promise<void>,
    signal: AbortSignal,
  ): Promise<KnowledgePdfResult>;
}
