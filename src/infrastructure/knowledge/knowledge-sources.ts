import type { KnowledgeSources } from '../../application/ports/knowledge-sources.ts';
import {
  KNOWLEDGE_PDF_EXTRACTOR,
  parseKnowledgePdf,
  type KnowledgePdfOptions,
} from './pdf-parser.ts';
import {
  copyKnowledgeSource,
  inspectApprovedSource,
  scanKnowledgeDirectoryPage,
  sourceFailureCode,
} from './source-io.ts';
import {
  KNOWLEDGE_TEXT_PARSER_VERSION,
  parseKnowledgeText,
  splitKnowledgeText,
} from './text-parser.ts';

/** 实现应用层 `KnowledgeSources` 端口；PDF 工作线程与资源路径在装配时绑定。 */
export function createKnowledgeSources(pdf?: KnowledgePdfOptions): KnowledgeSources {
  return {
    textParserVersion: KNOWLEDGE_TEXT_PARSER_VERSION,
    pdfExtractor: KNOWLEDGE_PDF_EXTRACTOR,
    inspectApproved: inspectApprovedSource,
    scanDirectoryPage: scanKnowledgeDirectoryPage,
    copy: copyKnowledgeSource,
    failureCode: sourceFailureCode,
    parseText: parseKnowledgeText,
    splitText: splitKnowledgeText,
    parsePdf: (bytes, onPage, signal) => parseKnowledgePdf(bytes, onPage, signal, pdf),
  };
}
