import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check, ChevronRight, GitBranch, Plus, Search } from 'lucide-react';
import type {
  GitActionResult,
  GitBranchList,
  GitStatusSummary,
  GitSwitchBranchInput,
} from '../../../../../shared/contracts/git';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import type { StatusGitInfo } from './status-panel-placeholder';

export interface GitBranchActions {
  list(workspaceRoot: string): Promise<GitBranchList>;
  switch(input: GitSwitchBranchInput): Promise<GitActionResult>;
  onStatus(status: GitStatusSummary): void;
}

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
  workspaceRoot,
}: {
  actions: GitBranchActions;
  container?: HTMLElement | null | undefined;
  git: StatusGitInfo;
  workspaceRoot: string;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await actions.list(workspaceRoot);
      setBranches(result.branches);
    } catch {
      setBranches([]);
    } finally {
      setLoading(false);
    }
  }, [actions, workspaceRoot]);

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
          setError(result.error ?? '');
          return;
        }
        setOpen(false);
        setCreating(false);
        setNewName('');
        setQuery('');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setPending(false);
      }
    },
    [actions, pending, workspaceRoot],
  );

  const handler = query.trim().toLowerCase();
  const visible = handler
    ? branches.filter((branch) => branch.toLowerCase().includes(handler))
    : branches;

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setCreating(false);
          setError(null);
        }
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <button
          className="session-status-row session-status-row-button"
          title={git.branch || t('chat.statusPanel.detached')}
          type="button"
        >
          <GitBranch className="session-status-row-icon" aria-hidden="true" />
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
        {creating ? (
          <div className="session-status-branch-create">
            <button
              aria-label={t('chat.statusPanel.createBranchBack')}
              className="session-status-icon-button"
              onClick={() => {
                setCreating(false);
                setNewName('');
                setError(null);
              }}
              title={t('chat.statusPanel.createBranchBack')}
              type="button"
            >
              <ArrowLeft className="size-icon-sm" aria-hidden="true" />
            </button>
            <input
              autoFocus
              className="session-status-branch-input"
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && newName.trim()) void switchTo(newName.trim(), true);
              }}
              placeholder={t('chat.statusPanel.newBranchPlaceholder')}
              value={newName}
            />
            <button
              className="session-status-branch-submit"
              disabled={pending || !newName.trim()}
              onClick={() => void switchTo(newName.trim(), true)}
              type="button"
            >
              {t('chat.statusPanel.createBranchAction')}
            </button>
          </div>
        ) : (
          <div className="session-status-branch-search">
            <Search className="session-status-row-icon" aria-hidden="true" />
            <input
              className="session-status-branch-input"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('chat.statusPanel.branchSearchPlaceholder')}
              value={query}
            />
          </div>
        )}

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
                <GitBranch className="session-status-row-icon" aria-hidden="true" />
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
          {!loading && visible.length === 0 && (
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
            setCreating(true);
            setError(null);
          }}
          type="button"
        >
          <Plus className="session-status-row-icon" aria-hidden="true" />
          <span>{t('chat.statusPanel.createAndCheckout')}</span>
        </button>
      </PopoverContent>
    </Popover>
  );
}
