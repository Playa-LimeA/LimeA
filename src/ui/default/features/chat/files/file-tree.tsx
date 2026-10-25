import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useTree } from '@headless-tree/react';
import {
  buildProxiedInstance,
  hotkeysCoreFeature,
  syncDataLoaderFeature,
  type ItemInstance,
} from '@headless-tree/core';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Folder, FolderOpen, Link } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FileIcon } from '../../../components/file-icon';
import { indexFileTree, type FileTreeNode } from './file-tree-data';

const FEATURES = [syncDataLoaderFeature, hotkeysCoreFeature];
interface FileTreeProps {
  nodes: FileTreeNode[];
  expanded: Set<string>;
  current: string;
  onExpandedChange: (keys: Set<string>) => void;
  onOpen: (path: string) => void;
  onRetry: (path: string) => void;
  renderTrailing?: ((entry: FileTreeNode) => ReactNode) | undefined;
  ariaLabel?: string;
  emptyLabel?: string;
}
interface TreePosition {
  top: number;
  anchor?: string | undefined;
  focused?: string | undefined;
  restoreFocus?: boolean;
}

export function FileTree(props: FileTreeProps) {
  const model = useMemo(() => indexFileTree(props.nodes), [props.nodes]);
  const history = useRef(new Set<string>());
  const position = useRef<TreePosition>({ top: 0 });
  const [instanceVersion, setInstanceVersion] = useState(0);
  // 上游实例缓存会保留历史 id。回收大批已离开模型的条目时重建实例，避免长会话无限累积。
  // 放到绘制后的独立任务，首屏不再额外遍历一次大集合。
  useEffect(() => {
    const task = setTimeout(() => {
      for (const id of model.items.keys()) history.current.add(id);
      if (history.current.size > model.items.size + 20_000) {
        history.current = new Set(model.items.keys());
        position.current.restoreFocus = !!document.activeElement?.closest('.file-tree-scroll');
        setInstanceVersion((version) => version + 1);
      }
    }, 0);
    return () => clearTimeout(task);
  }, [model]);
  return (
    <VirtualFileTree key={instanceVersion} {...props} model={model} position={position.current} />
  );
}

function VirtualFileTree({
  expanded,
  current,
  onExpandedChange,
  onOpen,
  onRetry,
  renderTrailing,
  ariaLabel,
  emptyLabel,
  model,
  position,
}: FileTreeProps & { model: ReturnType<typeof indexFileTree>; position: TreePosition }) {
  const { t } = useTranslation('shell');
  const ref = useRef<HTMLDivElement>(null);
  const expandedItems = useMemo(() => [...expanded], [expanded]);
  const scrollTo = useRef<(item: ItemInstance<FileTreeNode>) => void>(() => {});
  const tree = useTree<FileTreeNode>({
    rootItemId: '.',
    features: FEATURES,
    instanceBuilder: buildProxiedInstance,
    state: { expandedItems },
    initialState: {
      focusedItem: position.focused && model.items.has(position.focused) ? position.focused : null,
    },
    setExpandedItems: (value) =>
      onExpandedChange(new Set(typeof value === 'function' ? value(expandedItems) : value)),
    dataLoader: {
      getItem: (id) => model.items.get(id) ?? { relativePath: id, name: id, kind: 'unknown' },
      getChildren: (id) => model.children.get(id) ?? [],
    },
    getItemName: (item) => item.getItemData().name,
    isItemFolder: (item) => item.getItemData().kind === 'directory',
    onPrimaryAction: (item) => {
      const data = item.getItemData();
      if (data.placeholder) onRetry(data.placeholder);
      else if (data.kind === 'file') onOpen(data.relativePath);
    },
    scrollToItem: (item) => scrollTo.current(item),
  });
  const lastModel = useRef(model);
  useLayoutEffect(() => {
    if (lastModel.current !== model) {
      lastModel.current = model;
      tree.rebuildTree();
    }
  }, [tree, model]);
  const items = tree.getItems();
  const ids = useMemo(() => items.map((item) => item.getId()), [items]);
  const positions = useMemo(() => new Map(ids.map((id, index) => [id, index])), [ids]);
  const itemKey = useCallback((index: number) => ids[index]!, [ids]);
  const focused = tree.getState().focusedItem;
  const initialTop = useRef(
    position.anchor && positions.has(position.anchor)
      ? positions.get(position.anchor)! * 28 + (position.top % 28)
      : position.top,
  );
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 28,
    overscan: 8,
    getItemKey: itemKey,
    initialOffset: initialTop.current,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range),
        index = focused ? positions.get(focused) : undefined;
      return index != null && !indexes.includes(index)
        ? [...indexes, index].sort((a, b) => a - b)
        : indexes;
    },
  });
  scrollTo.current = (item) => {
    const index = positions.get(item.getId());
    if (index != null) virtualizer.scrollToIndex(index, { align: 'auto' });
  };
  const bind = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      tree.registerElement(element);
    },
    [tree],
  );
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = initialTop.current;
    if (position.restoreFocus) {
      position.restoreFocus = false;
      void tree.updateDomFocus();
    }
  }, [tree, position]);
  const previous = useRef(ids);
  useLayoutEffect(() => {
    const top = ref.current?.scrollTop ?? 0,
      index = Math.floor(top / 28),
      anchor = previous.current[index];
    const next = anchor == null ? undefined : positions.get(anchor);
    if (next != null && ref.current) ref.current.scrollTop = next * 28 + (top % 28);
    previous.current = ids;
  }, [ids, positions]);
  const lastRevealed = useRef(position.top > 0 ? current : '');
  useEffect(() => {
    if (current && current !== lastRevealed.current) {
      const index = positions.get(current);
      if (index != null) {
        virtualizer.scrollToIndex(index, { align: 'auto' });
        lastRevealed.current = current;
      }
    }
  }, [current, positions, virtualizer]);
  return (
    <div
      {...tree.getContainerProps(ariaLabel ?? t('files.explorer'))}
      ref={bind}
      className="file-tree file-tree-scroll"
      onScroll={(event) => {
        position.top = event.currentTarget.scrollTop;
        position.anchor = ids[Math.floor(position.top / 28)];
      }}
      onFocusCapture={(event) => {
        position.focused = (event.target as HTMLElement).closest<HTMLElement>('.file-tree-row')
          ?.dataset.key;
      }}
    >
      <div role="presentation" style={{ position: 'relative', height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => (
          <FileTreeRow
            key={row.key}
            item={items[row.index]!}
            selected={current === ids[row.index]}
            top={row.start}
            renderTrailing={renderTrailing}
          />
        ))}
      </div>
      {items.length === 0 && (
        <p className="file-tree-empty">{emptyLabel ?? t('files.emptyDirectory')}</p>
      )}
    </div>
  );
}
function FileTreeRow({
  item,
  selected,
  top,
  renderTrailing,
}: {
  item: ItemInstance<FileTreeNode>;
  selected: boolean;
  top: number;
  renderTrailing?: ((entry: FileTreeNode) => ReactNode) | undefined;
}) {
  const { t } = useTranslation('shell');
  const entry = item.getItemData(),
    isFolder = item.isFolder(),
    isExpanded = item.isExpanded(),
    level = item.getItemMeta().level;
  const props = item.getProps();
  return (
    <div
      {...props}
      className="file-tree-row"
      data-key={item.getId()}
      data-selected={selected || undefined}
      aria-selected={selected}
      onFocus={() => item.setFocused()}
      style={
        {
          position: 'absolute',
          top: 0,
          width: '100%',
          transform: `translateY(${top}px)`,
          '--tree-item-level': level + 1,
        } as CSSProperties
      }
    >
      <div className="file-tree-cell">
        <span className="file-tree-guides" aria-hidden="true">
          {Array.from({ length: level }, (_, i) => (
            <span key={i} style={{ '--guide-level': i } as CSSProperties} />
          ))}
        </span>
        {isFolder ? (
          <button
            type="button"
            tabIndex={-1}
            className="file-tree-chevron"
            aria-label={t(isExpanded ? 'files.collapseFolder' : 'files.expandFolder', {
              name: entry.name,
            })}
            onClick={(event) => {
              event.stopPropagation();
              item.setFocused();
              if (isExpanded) item.collapse();
              else item.expand();
            }}
          >
            <ChevronRight size={12} data-expanded={isExpanded} />
          </button>
        ) : (
          <span className="file-tree-chevron" />
        )}
        {isFolder ? (
          isExpanded ? (
            <FolderOpen size={15} />
          ) : (
            <Folder size={15} />
          )
        ) : entry.kind === 'symlink' ? (
          <Link size={15} />
        ) : (
          <FileIcon path={entry.relativePath} size={15} />
        )}
        <span className="file-tree-name" title={entry.placeholder ? undefined : entry.relativePath}>
          {entry.name}
        </span>
      </div>
      {renderTrailing?.(entry)}
    </div>
  );
}
