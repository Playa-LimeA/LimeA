import { createContext } from 'react';
import type { ExternalFileApplication } from '../../../../shared/contracts/files.ts';
import type { FileReference } from '../../../../shared/file-reference.ts';

export type OpenFileReference = (
  reference: FileReference,
  sessionId: string,
  application?: ExternalFileApplication,
) => void;

export interface FileReferenceActions {
  onOpen(reference: FileReference, application?: ExternalFileApplication): void;
}

/** 仅聊天消息显式提供；文件内预览不隐式继承工作区根。 */
export const FileReferenceContext = createContext<FileReferenceActions | null>(null);
