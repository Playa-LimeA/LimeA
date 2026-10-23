import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GitBranch, GitFork, RotateCw, X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import type { GitGraph } from '../../../../../shared/contracts/git';
import { GRAPH_LANE_WIDTH, GRAPH_ROW_HEIGHT, layoutGraph } from './git-graph-layout';
import type { GitGraphActions } from './git-actions-types';

const LANE_COLORS = 6;

function laneColor(lane: number): string {
  return `var(--chart-${(lane % LANE_COLORS) + 1})`;
}

function formatDate(timestamp: number): string {
  if (!timestamp) return '';
  const date = new Date(timestamp * 1000);
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${month}/${day} ${hour}:${minute}`;
}

/**
 * Git 图谱：提交列表 + 左侧车道连线。
 *
 * 数据来自 `git log --all --date-order`，连线由 `layoutGraph` 算出车道，
 * 这里只负责把车道换算成 SVG 坐标。弹窗固定在工作区容器里。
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
      setGraph(await actions.graph(workspaceRoot));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [actions, workspaceRoot]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!open || !container) return null;

  const rows = graph ? layoutGraph(graph.commits) : [];

  return (
    <DialogPrimitive.Root open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Overlay className="session-status-dialog-overlay" />
        <DialogPrimitive.Content
          aria-describedby="session-status-graph-desc"
          className="session-status-graph-dialog"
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

          <div className="session-status-graph-body">
            {error && (
              <p className="session-status-commit-error" role="alert">
                {error}
              </p>
            )}
            {!error && rows.length === 0 && !loading && (
              <p className="session-status-graph-empty">{t('chat.statusPanel.graphEmpty')}</p>
            )}
            {rows.map((row) => {
              const x = (lane: number) => lane * GRAPH_LANE_WIDTH + GRAPH_LANE_WIDTH / 2;
              const mid = GRAPH_ROW_HEIGHT / 2;
              const width = Math.max(1, row.laneCount) * GRAPH_LANE_WIDTH;
              const color = laneColor(row.lane);
              const isHead = Boolean(graph?.current && row.commit.refs.includes(graph.current));

              return (
                <div className="session-status-graph-row" data-head={isHead} key={row.commit.hash}>
                  <svg
                    aria-hidden="true"
                    className="session-status-graph-lanes"
                    height={GRAPH_ROW_HEIGHT}
                    viewBox={`0 0 ${width} ${GRAPH_ROW_HEIGHT}`}
                    width={width}
                  >
                    {row.through.map((lane) => (
                      <line
                        key={`t-${lane}`}
                        stroke={laneColor(lane)}
                        strokeWidth={1.5}
                        x1={x(lane)}
                        x2={x(lane)}
                        y1={0}
                        y2={GRAPH_ROW_HEIGHT}
                      />
                    ))}
                    {row.fromTop && (
                      <line
                        stroke={color}
                        strokeWidth={1.5}
                        x1={x(row.lane)}
                        x2={x(row.lane)}
                        y1={0}
                        y2={mid}
                      />
                    )}
                    {row.toBottom && (
                      <line
                        stroke={color}
                        strokeWidth={1.5}
                        x1={x(row.lane)}
                        x2={x(row.lane)}
                        y1={mid}
                        y2={GRAPH_ROW_HEIGHT}
                      />
                    )}
                    {row.branches.map((lane) => (
                      <path
                        d={`M ${x(row.lane)} ${mid} C ${x(row.lane)} ${mid + GRAPH_ROW_HEIGHT / 4}, ${x(
                          lane,
                        )} ${GRAPH_ROW_HEIGHT - GRAPH_ROW_HEIGHT / 4}, ${x(lane)} ${GRAPH_ROW_HEIGHT}`}
                        fill="none"
                        key={`b-${lane}`}
                        stroke={laneColor(lane)}
                        strokeWidth={1.5}
                      />
                    ))}
                    <circle cx={x(row.lane)} cy={mid} fill={color} r={isHead ? 4 : 3} />
                  </svg>

                  <span className="session-status-graph-subject" title={row.commit.subject}>
                    {row.commit.refs.length > 0 && (
                      <span className="session-status-graph-refs">
                        {row.commit.refs.slice(0, 2).map((ref) => (
                          <span className="session-status-graph-ref" key={ref}>
                            <GitBranch aria-hidden="true" />
                            {ref}
                          </span>
                        ))}
                      </span>
                    )}
                    {row.commit.subject}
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
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
