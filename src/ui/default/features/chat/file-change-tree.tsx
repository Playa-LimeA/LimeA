import { useCallback, useMemo, useState } from 'react';
import { Search, SquareDot, SquareMinus, SquarePlus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { buildFileChangeTree, type FileChangeTreeFile } from './file-change-tree-data';
import { FileTree } from './files/file-tree';
import type { FileTreeNode } from './files/file-tree-data';

export function FileChangeTree({
  files,
  current,
  onOpen,
}: {
  files: readonly FileChangeTreeFile[];
  current: string | null;
  onOpen: (path: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [filteredCollapsed, setFilteredCollapsed] = useState({
    query: '',
    keys: new Set<string>(),
  });
  const model = useMemo(() => buildFileChangeTree(files, query), [files, query]);
  const kinds = useMemo(() => new Map(files.map((file) => [file.path, file.kind])), [files]);
  const filter = query.trim();
  const hidden = filter
    ? filteredCollapsed.query === filter
      ? filteredCollapsed.keys
      : new Set<string>()
    : collapsed;
  const expanded = new Set([...model.directories].filter((path) => !hidden.has(path)));
  const renderTrailing = useCallback(
    (entry: FileTreeNode) => {
      if (entry.kind !== 'file') return null;
      const kind = kinds.get(entry.relativePath) ?? 'unknown';
      const Icon = kind === 'added' ? SquarePlus : kind === 'deleted' ? SquareMinus : SquareDot;
      const label = t(`chat.fileChanges.kind.${kind}`);
      return (
        <span
          className="file-change-tree-status"
          data-kind={kind}
          role="img"
          aria-label={label}
          title={label}
        >
          <Icon size={13} aria-hidden="true" />
        </span>
      );
    },
    [kinds, t],
  );
  return (
    <div className="file-change-tree">
      <div className="file-change-tree-filter">
        <Search size={13} aria-hidden="true" />
        <Input
          aria-label={t('chat.fileChanges.filterFiles')}
          placeholder={t('chat.fileChanges.filterFiles')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('files.clearSearch')}
            onClick={() => setQuery('')}
          >
            <X size={12} aria-hidden="true" />
          </Button>
        )}
      </div>
      <FileTree
        nodes={model.nodes}
        expanded={expanded}
        current={current ?? ''}
        onExpandedChange={(value) => {
          const next = new Set([...model.directories].filter((path) => !value.has(path)));
          if (filter) setFilteredCollapsed({ query: filter, keys: next });
          else setCollapsed(next);
        }}
        onOpen={onOpen}
        onRetry={() => undefined}
        renderTrailing={renderTrailing}
        ariaLabel={t('chat.fileChanges.files')}
        emptyLabel={t('chat.fileChanges.noMatchingFiles')}
      />
    </div>
  );
}
