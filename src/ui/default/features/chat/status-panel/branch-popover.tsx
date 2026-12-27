import { ScrapbookIcon } from '../../../components/scrapbook-icon';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronRight, GitBranch, GitFork, Plus, Search } from 'lucide-react';
import type { GitBranchActions, GitGraphActions } from './git-actions-types';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { CreateBranchDialog } from './create-branch-dialog';
import { gitErrorMessage, gitErrorText } from './git-error';
import { GitGraphDialog } from './git-graph-dialog';
import type { StatusGitInfo } from './status-panel-placeholder';

/**
 * 「当前分支」入口：点开是分支浮层，可以搜索、检出、新建。
 *
 * 只列本地分支。远端分支要先 fetch，且没配 upstream 时会进 detached HEAD，
 * 这些属于分支管理的范畴，不在状态面板里顺手做。
 */
export function BranchEntry({
  actions,
  container,
  git,
  graphActions,
  workspaceRoot,
}: {
  actions: GitBranchActions;
  container?: HTMLElement | null | undefined;
  git: StatusGitInfo;
  graphActions?: GitGraphActions | null | undefined;
  workspaceRoot: string;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await actions.list(workspaceRoot);
      setBranches(result.branches);
      if (result.errorCode) setError(gitErrorText(t, result.errorCode));
    } catch {
      setBranches([]);
    } finally {
      setLoading(false);
    }
  }, [actions, t, workspaceRoot]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    void load();
  }, [open, load]);

  const switchTo = useCallback(
    async (branch: string, create: boolean) => {
      if (pending) return;
      setPending(true);
      setError(null);
      try {
        const result = await actions.switch({ workspaceRoot, branch, create });
        actions.onStatus(result.status);
        if (!result.ok) {
          setError(gitErrorMessage(t, result));
          return;
        }
        setOpen(false);
        setQuery('');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setPending(false);
      }
    },
    [actions, pending, t, workspaceRoot],
  );

  const handler = query.trim().toLowerCase();
  const visible = handler
    ? branches.filter((branch) => branch.toLowerCase().includes(handler))
    : branches;

  return (
    <>
      <Popover
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setError(null);
        }}
        open={open}
      >
        <PopoverTrigger asChild>
          <button
            className="session-status-row session-status-row-button"
            title={git.branch || t('chat.statusPanel.detached')}
            type="button"
          >
            <ScrapbookIcon
              name="git-branch"
              fallback={GitBranch}
              className="session-status-row-icon"
              aria-hidden="true"
            />
            <span className="session-status-row-label">{t('chat.statusPanel.branch')}</span>
            <span className="session-status-row-value">
              <span className="session-status-branch">
                {git.branch || t('chat.statusPanel.detached')}
              </span>
              {git.ahead > 0 && (
                <span
                  className="session-status-muted"
                  title={t('chat.statusPanel.ahead', { count: git.ahead })}
                >
                  ↑{git.ahead}
                </span>
              )}
              {git.behind > 0 && (
                <span
                  className="session-status-muted"
                  title={t('chat.statusPanel.behind', { count: git.behind })}
                >
                  ↓{git.behind}
                </span>
              )}
            </span>
            <ChevronRight className="session-status-row-chevron" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="session-status-branch-popover"
          container={container}
          side="left"
          sideOffset={8}
        >
          <div className="session-status-branch-search">
            <Search className="session-status-row-icon" aria-hidden="true" />
            <input
              className="session-status-branch-input"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('chat.statusPanel.branchSearchPlaceholder')}
              value={query}
            />
          </div>

          <p className="session-status-branch-section">{t('chat.statusPanel.branchesLabel')}</p>

          <div className="session-status-branch-list" role="listbox" aria-busy={loading}>
            {visible.map((branch) => {
              const current = branch === git.branch;
              return (
                <button
                  aria-selected={current}
                  className="session-status-branch-item"
                  data-current={current}
                  disabled={pending}
                  key={branch}
                  onClick={() => void switchTo(branch, false)}
                  role="option"
                  type="button"
                >
                  <ScrapbookIcon
                    name="git-branch"
                    fallback={GitBranch}
                    className="session-status-row-icon"
                    aria-hidden="true"
                  />
                  <span className="session-status-branch-item-body">
                    <span className="session-status-branch-item-name">{branch}</span>
                    {current && git.files > 0 && (
                      <span className="session-status-branch-item-meta">
                        {t('chat.statusPanel.branchDirtyFiles', { count: git.files })}
                      </span>
                    )}
                  </span>
                  {current && <Check className="session-status-row-icon" aria-hidden="true" />}
                </button>
              );
            })}
            {!loading && visible.length === 0 && !error && (
              <p className="session-status-branch-empty">{t('chat.statusPanel.branchEmpty')}</p>
            )}
          </div>

          {error && (
            <p className="session-status-commit-error" role="alert">
              {error}
            </p>
          )}

          <button
            className="session-status-branch-create-trigger"
            onClick={() => {
              setOpen(false);
              setCreateOpen(true);
            }}
            type="button"
          >
            <Plus className="session-status-row-icon" aria-hidden="true" />
            <span>{t('chat.statusPanel.createAndCheckout')}</span>
          </button>
          {graphActions && (
            <button
              className="session-status-branch-footer-action"
              onClick={() => {
                setOpen(false);
                setGraphOpen(true);
              }}
              type="button"
            >
              <GitFork className="session-status-row-icon" aria-hidden="true" />
              <span>{t('chat.statusPanel.graphTitle')}</span>
            </button>
          )}
        </PopoverContent>
      </Popover>
      <CreateBranchDialog
        actions={actions}
        container={container}
        onClose={() => setCreateOpen(false)}
        open={createOpen}
        workspaceRoot={workspaceRoot}
      />
      {graphActions && (
        <GitGraphDialog
          actions={graphActions}
          container={container}
          onClose={() => setGraphOpen(false)}
          open={graphOpen}
          workspaceRoot={workspaceRoot}
        />
      )}
    </>
  );
}
