import type { FileTreeNode } from './files/file-tree-data';

export interface FileChangeTreeFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';
}

export interface FileChangeTreeData {
  nodes: FileTreeNode[];
  directories: Set<string>;
  ancestors: Map<string, string[]>;
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** 只从本轮记录建树；叶节点保留原路径，绝不查询当前磁盘。 */
export function buildFileChangeTree(
  files: readonly FileChangeTreeFile[],
  query = '',
): FileChangeTreeData {
  const nodes: FileTreeNode[] = [];
  const directories = new Map<string, FileTreeNode>();
  const ancestors = new Map<string, string[]>();
  const filter = query.trim().replaceAll('\\', '/').toLocaleLowerCase();
  for (const { path } of new Map(files.map((file) => [file.path, file])).values()) {
    const normalized = path.replaceAll('\\', '/');
    if (filter && !normalized.toLocaleLowerCase().includes(filter)) continue;
    const parts = normalized.split('/').filter((part) => part !== '' && part !== '.');
    const name = parts.pop() ?? path;
    const parents: string[] = [];
    let children = nodes;
    let prefix = normalized.startsWith('//') ? '//' : normalized.startsWith('/') ? '/' : '';
    const folder = (key: string, label: string) => {
      let node = directories.get(key);
      if (!node) {
        node = { relativePath: key, name: label, kind: 'directory', children: [] };
        directories.set(key, node);
        children.push(node);
      }
      parents.push(key);
      children = node.children!;
    };
    if (prefix === '/') folder('/', '/');
    for (const part of parts) {
      const label = prefix === '//' ? `//${part}` : part;
      prefix += `${part}/`;
      folder(prefix, label);
    }
    children.push({ relativePath: path, name, kind: 'file' });
    ancestors.set(path, parents);
  }
  const sort = (entries: FileTreeNode[]) => {
    entries.sort(
      (left, right) =>
        Number(right.kind === 'directory') - Number(left.kind === 'directory') ||
        names.compare(left.name, right.name),
    );
    for (const node of entries) if (node.children) sort(node.children);
  };
  sort(nodes);
  return { nodes, directories: new Set(directories.keys()), ancestors };
}
