import { createContext } from 'react';
import type { FileReference } from '../../../../shared/file-reference.ts';

export interface FileReferenceActions {
  onOpen(reference: FileReference): void;
}

/** 仅聊天消息显式提供；文件内预览不隐式继承工作区根。 */
export const FileReferenceContext = createContext<FileReferenceActions | null>(null);
