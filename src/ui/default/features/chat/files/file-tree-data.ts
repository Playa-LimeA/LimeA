import type { DirectoryEntry } from '../../../../../shared/contracts/files';
export interface FileTreeNode extends DirectoryEntry {
  children?: FileTreeNode[];
  placeholder?: string;
}

/** 目录快照到树库同步数据源的索引；读取与监听仍归后台视图服务。 */
export function indexFileTree(nodes: FileTreeNode[]) {
  const items = new Map<string, FileTreeNode>([
    ['.', { relativePath: '.', name: '.', kind: 'directory' }],
  ]);
  const children = new Map<string, string[]>();
  function visit(parent: string, entries: FileTreeNode[]) {
    children.set(
      parent,
      entries.map((entry) => entry.relativePath),
    );
    for (const entry of entries) {
      items.set(entry.relativePath, entry);
      if (entry.children) visit(entry.relativePath, entry.children);
    }
  }
  visit('.', nodes);
  return { items, children };
}
