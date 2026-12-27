import { ScrapbookIcon } from '../../../components/scrapbook-icon';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GitBranch, GitFork, GitMerge, RotateCw, X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import type { GitGraph } from '../../../../../shared/contracts/git';
import { GRAPH_ROW_HEIGHT, buildGeometry, layoutGraph } from './git-graph-layout';
import type { GitGraphActions } from './git-actions-types';
import { gitErrorText } from './git-error';

const LANE_COLORS = 6;

function laneColor(lane: number): string {
  return `var(--chart-${(lane % LANE_COLORS) + 1})`;
}

function formatDate(timestamp: number): string {
  if (!timestamp) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp * 1000));
}

/**
 * Git 图谱：表头 + 提交表 + 左侧连续车道图。
 *
 * 连线整张图只用一个 SVG，节点单独盖在上面并用背景色描边，
 * 线不会从圆点里透出来，相邻行之间也不会有拼接缝隙。
 * 弹窗固定在工作区容器里。
 */
export function GitGraphDialog({
  actions,
  container,
  onClose,
  open,
  workspaceRoot,
}: {
  actions: GitGraphActions;
  container: HTMLElement | null | undefined;
  onClose: () => void;
  open: boolean;
  workspaceRoot: string;
}) {
  const { t } = useTranslation('shell');
  const [graph, setGraph] = useState<GitGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await actions.graph(workspaceRoot);
      setGraph(next);
      if (next.errorCode) setError(gitErrorText(t, next.errorCode));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [actions, t, workspaceRoot]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const layout = useMemo(() => {
    const rows = graph ? layoutGraph(graph.commits) : [];
    return { rows, geometry: buildGeometry(rows) };
  }, [graph]);

  if (!open || !container) return null;

  const columns = 'var(--graph-column-width) minmax(0, 1fr)';

  return (
    <DialogPrimitive.Root open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Overlay className="session-status-dialog-overlay" />
        <DialogPrimitive.Content
          aria-describedby="session-status-graph-desc"
          className="session-status-graph-dialog"
          style={{ '--graph-column-width': `${layout.geometry.width}px` } as React.CSSProperties}
        >
          <header className="session-status-graph-header">
            <GitFork className="session-status-graph-header-icon" aria-hidden="true" />
            <DialogPrimitive.Title className="session-status-dialog-title">
              {t('chat.statusPanel.graphTitle')}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only" id="session-status-graph-desc">
              {t('chat.statusPanel.graphDesc')}
            </DialogPrimitive.Description>
            <div className="session-status-graph-header-actions">
              <button
                aria-label={t('chat.statusPanel.graphRefresh')}
                className="session-status-icon-button"
                onClick={() => void load()}
                title={t('chat.statusPanel.graphRefresh')}
                type="button"
              >
                <RotateCw className="size-icon-sm" aria-hidden="true" data-spinning={loading} />
              </button>
              <button
                aria-label={t('chat.statusPanel.cancel')}
                className="session-status-icon-button"
                onClick={onClose}
                title={t('chat.statusPanel.cancel')}
                type="button"
              >
                <X className="size-icon-md" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="session-status-graph-head" style={{ gridTemplateColumns: columns }}>
            <span className="session-status-graph-head-cell session-status-graph-head-graph">
              {t('chat.statusPanel.graphColumnGraph')}
            </span>
            <span className="session-status-graph-head-meta">
              <span>{t('chat.statusPanel.graphColumnDescription')}</span>
              <span>{t('chat.statusPanel.graphColumnDate')}</span>
              <span>{t('chat.statusPanel.graphColumnAuthor')}</span>
              <span>{t('chat.statusPanel.graphColumnCommit')}</span>
            </span>
          </div>

          <div className="session-status-graph-body">
            {error && (
              <p className="session-status-commit-error" role="alert">
                {error}
              </p>
            )}
            {!error && layout.rows.length === 0 && !loading && (
              <p className="session-status-graph-empty">{t('chat.statusPanel.graphEmpty')}</p>
            )}
            {layout.rows.length > 0 && (
              <div className="session-status-graph-table" style={{ gridTemplateColumns: columns }}>
                <div
                  className="session-status-graph-lanes"
                  style={{ height: layout.geometry.height }}
                >
                  <svg
                    aria-hidden="true"
                    height={layout.geometry.height}
                    viewBox={`0 0 ${layout.geometry.width} ${layout.geometry.height}`}
                    width={layout.geometry.width}
                  >
                    {layout.geometry.paths.map((path) => (
                      <path
                        className="session-status-graph-path"
                        d={path.d}
                        key={path.id}
                        stroke={laneColor(path.lane)}
                      />
                    ))}
                    {layout.geometry.nodes.map((node) => (
                      <circle
                        className="session-status-graph-node"
                        cx={node.x}
                        cy={node.y}
                        fill={laneColor(node.lane)}
                        key={node.hash}
                        r={4}
                      />
                    ))}
                  </svg>
                </div>

                <div className="session-status-graph-rows">
                  {layout.rows.map((row) => {
                    const isHead = Boolean(
                      graph?.current && row.commit.refs.includes(graph.current),
                    );
                    return (
                      <div
                        className="session-status-graph-row"
                        data-head={isHead}
                        key={row.commit.hash}
                        style={{ height: GRAPH_ROW_HEIGHT }}
                      >
                        <span className="session-status-graph-subject">
                          {isHead && (
                            <span className="session-status-graph-ref" data-head="true">
                              <ScrapbookIcon
                                name="git-branch"
                                fallback={GitBranch}
                                aria-hidden="true"
                              />
                              HEAD
                            </span>
                          )}
                          {row.commit.refs.slice(0, 3).map((ref) => (
                            <span className="session-status-graph-ref" key={ref}>
                              <ScrapbookIcon
                                name="git-branch"
                                fallback={GitBranch}
                                aria-hidden="true"
                              />
                              {ref}
                            </span>
                          ))}
                          <span className="session-status-graph-subject-text">
                            {row.commit.subject}
                          </span>
                          {row.commit.parents.length > 1 && (
                            <GitMerge
                              aria-hidden="true"
                              className="session-status-graph-merge-icon"
                            />
                          )}
                        </span>
                        <span className="session-status-graph-date">
                          {formatDate(row.commit.timestamp)}
                        </span>
                        <span className="session-status-graph-author" title={row.commit.author}>
                          {row.commit.author}
                        </span>
                        <code className="session-status-graph-hash">{row.commit.shortHash}</code>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
