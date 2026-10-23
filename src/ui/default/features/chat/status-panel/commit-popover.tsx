import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpCircle,
  ChevronRight,
  CloudUpload,
  GitBranch,
  GitCommitHorizontal,
  Sparkles,
} from 'lucide-react';
import type {
  GitActionResult,
  GitCommitInput,
  GitPushInput,
  GitStatusSummary,
} from '../../../../../shared/contracts/git';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { Textarea } from '../../../components/ui/textarea';
import type { StatusGitInfo } from './status-panel-placeholder';

export interface GitCommitActions {
  commit(input: GitCommitInput): Promise<GitActionResult>;
  push(input: GitPushInput): Promise<GitActionResult>;
  /** 动作完成后回传最新快照，面板用它直接刷新，不再多请求一次。 */
  onStatus(status: GitStatusSummary): void;
}

type Mode = 'commit' | 'commitAndPush' | 'push';

/**
 * 「提交或推送」入口：整行可点，点开是提交浮层。
 *
 * 浮层通过 container 渲染到工作区容器里（而不是 document.body），
 * 这样后续接入浏览器 webview 时不会被原生的层盖住。
 */
export function CommitEntry({
  actions,
  container,
  git,
  workspaceRoot,
}: {
  actions: GitCommitActions;
  container?: HTMLElement | null | undefined;
  git: StatusGitInfo;
  workspaceRoot: string;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [includeUnstaged, setIncludeUnstaged] = useState(true);
  const [pending, setPending] = useState<Mode | null>(null);
  const [error, setError] = useState<string | null>(null);

  const targetCount = includeUnstaged ? git.files : git.stagedFiles;
  const autoMessage = useCallback(
    () => t('chat.statusPanel.autoCommitMessage', { count: targetCount }),
    [t, targetCount],
  );

  const run = useCallback(
    async (mode: Mode) => {
      if (pending) return;
      setError(null);
      setPending(mode);
      try {
        if (mode !== 'push') {
          const result = await actions.commit({
            workspaceRoot,
            message: message.trim() || autoMessage(),
            includeUnstaged,
          });
          actions.onStatus(result.status);
          if (!result.ok) {
            setError(result.error ?? '');
            return;
          }
          setMessage('');
          if (mode === 'commit') {
            setOpen(false);
            return;
          }
        }
        const pushed = await actions.push({ workspaceRoot });
        actions.onStatus(pushed.status);
        if (!pushed.ok) {
          setError(pushed.error ?? '');
          return;
        }
        setOpen(false);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setPending(null);
      }
    },
    [actions, autoMessage, includeUnstaged, message, pending, workspaceRoot],
  );

  const commitDisabled = pending !== null || targetCount === 0;
  const pushDisabled = pending !== null || !git.branch;

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <button
          className="session-status-row session-status-row-button"
          title={t('chat.statusPanel.commitOrPush')}
          type="button"
        >
          <ArrowUpCircle className="session-status-row-icon" aria-hidden="true" />
          <span className="session-status-row-label">{t('chat.statusPanel.commitOrPush')}</span>
          <ChevronRight className="session-status-row-chevron" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="session-status-commit-popover"
        container={container}
        side="left"
        sideOffset={8}
      >
        <div className="session-status-commit-head">
          <GitBranch className="session-status-row-icon" aria-hidden="true" />
          <span className="session-status-commit-branch" title={git.branch}>
            {git.branch || t('chat.statusPanel.detached')}
          </span>
          <span className="session-status-diff">
            <span className="session-status-diff-add">+{git.changes?.added ?? 0}</span>
            <span className="session-status-diff-remove">-{git.changes?.removed ?? 0}</span>
          </span>
        </div>

        <div className="session-status-commit-message">
          <Textarea
            className="session-status-commit-textarea"
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void run('commit');
              }
            }}
            placeholder={t('chat.statusPanel.commitMessagePlaceholder')}
            rows={4}
            value={message}
          />
          <button
            aria-label={t('chat.statusPanel.generateMessage')}
            className="session-status-icon-button session-status-commit-generate"
            onClick={() => setMessage(autoMessage())}
            title={t('chat.statusPanel.generateMessage')}
            type="button"
          >
            <Sparkles className="size-icon-sm" aria-hidden="true" />
          </button>
        </div>

        <label className="session-status-commit-include">
          <input
            checked={includeUnstaged}
            onChange={(event) => setIncludeUnstaged(event.target.checked)}
            type="checkbox"
          />
          <span>{t('chat.statusPanel.includeUnstaged')}</span>
          <span className="session-status-commit-count">
            {t('chat.statusPanel.changedFiles', { count: git.files })}
          </span>
        </label>

        {error && (
          <p className="session-status-commit-error" role="alert">
            {error}
          </p>
        )}

        <div className="session-status-commit-actions">
          <button
            className="session-status-commit-action"
            disabled={commitDisabled}
            onClick={() => void run('commit')}
            type="button"
          >
            <GitCommitHorizontal className="session-status-row-icon" aria-hidden="true" />
            <span>{t('chat.statusPanel.commitAction')}</span>
            <kbd className="session-status-commit-kbd">{t('chat.statusPanel.commitShortcut')}</kbd>
          </button>
          <button
            className="session-status-commit-action"
            disabled={commitDisabled}
            onClick={() => void run('commitAndPush')}
            type="button"
          >
            <ArrowUpCircle className="session-status-row-icon" aria-hidden="true" />
            <span>{t('chat.statusPanel.commitAndPush')}</span>
          </button>
          <button
            className="session-status-commit-action"
            disabled={pushDisabled}
            onClick={() => void run('push')}
            type="button"
          >
            <CloudUpload className="session-status-row-icon" aria-hidden="true" />
            <span>{t('chat.statusPanel.pushAction')}</span>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
