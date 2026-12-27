import { ScrapbookIcon } from '../../../components/scrapbook-icon';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpCircle,
  ChevronRight,
  CloudUpload,
  GitBranch,
  GitCommitHorizontal,
  Lock,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import type { GitCommitActions } from './git-actions-types';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { Textarea } from '../../../components/ui/textarea';
import { isFileChecked, rowState } from './commit-selection';
import { gitErrorMessage } from './git-error';
import { sensitiveKind } from './sensitive-path';
import type { StatusGitFile, StatusGitInfo } from './status-panel-placeholder';

type Mode = 'commit' | 'commitAndPush' | 'push';

/** porcelain 的两位状态码里，展示只需要一个字母；未跟踪统一显示 U。 */
function statusLetter(file: StatusGitFile): string {
  if (file.untracked) return 'U';
  return file.status.replace(/\./g, '').charAt(0) || 'M';
}

/**
 * 「提交或推送」入口：整行可点，点开是提交浮层。
 *
 * 浮层通过 container 渲染到工作区容器里（而不是 document.body），
 * 这样后续接入浏览器 webview 时不会被原生的层盖住。
 *
 * 提交范围由文件清单决定：勾了哪些就提交哪些，未跟踪文件默认不勾——
 * 它们最容易藏着 .env 和凭据，需要先打开分组开关再看清单确认。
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
  const [includeUntracked, setIncludeUntracked] = useState(false);
  /** 用户逐个文件的勾选结果；没有记录的文件走默认值（未跟踪默认不勾）。 */
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState<Mode | null>(null);
  const [error, setError] = useState<string | null>(null);

  const trackedFiles = useMemo(
    () => git.changedFiles.filter((file) => !file.untracked),
    [git.changedFiles],
  );
  const untrackedFiles = useMemo(
    () => git.changedFiles.filter((file) => file.untracked),
    [git.changedFiles],
  );

  // 三态判定在 commit-selection.ts 里，顺序被单测锁着（staged 必须排在 includeUnstaged 前）。
  const options = { includeUnstaged, includeUntracked, overrides };
  const isChecked = (file: StatusGitFile) => isFileChecked(file, options);
  const selectedFiles = git.changedFiles.filter(isChecked);
  const selectedPaths = selectedFiles.map((file) => file.path);
  // 计数直接等于「这次会被提交的文件数」，不再分模式算——勾选集就是提交集。
  const targetCount = selectedPaths.length;
  // 头部增删也只算选中的那些；每个文件的数字已经是「提交会带走的改动」。
  const selectedDiff = selectedFiles.reduce(
    (total, file) => ({ added: total.added + file.added, removed: total.removed + file.removed }),
    { added: 0, removed: 0 },
  );
  const autoMessage = useCallback(
    () => t('chat.statusPanel.autoCommitMessage', { count: targetCount }),
    [t, targetCount],
  );

  const setFileChecked = (path: string, checked: boolean) =>
    setOverrides((prev) => ({ ...prev, [path]: checked }));

  const toggleUntrackedGroup = (next: boolean) => {
    setIncludeUntracked(next);
    setOverrides((prev) => {
      const patch = { ...prev };
      for (const file of untrackedFiles) patch[file.path] = next;
      return patch;
    });
  };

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
            includeUntracked,
            // 只提交已暂存内容时不传清单：主进程一个文件都不会 add。
            ...(includeUnstaged ? { paths: selectedPaths } : {}),
          });
          actions.onStatus(result.status);
          if (!result.ok) {
            setError(gitErrorMessage(t, result));
            return;
          }
          setMessage('');
          // 提交成功后回到安全默认值：未跟踪文件重新变成不勾选。
          setOverrides({});
          setIncludeUntracked(false);
          if (mode === 'commit') {
            setOpen(false);
            return;
          }
        }
        const pushed = await actions.push({ workspaceRoot });
        actions.onStatus(pushed.status);
        if (!pushed.ok) {
          setError(gitErrorMessage(t, pushed));
          return;
        }
        setOpen(false);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setPending(null);
      }
    },
    [
      actions,
      autoMessage,
      includeUnstaged,
      includeUntracked,
      message,
      pending,
      selectedPaths,
      t,
      workspaceRoot,
    ],
  );

  const commitDisabled = pending !== null || targetCount === 0;
  const pushDisabled = pending !== null || !git.branch;

  const renderFile = (file: StatusGitFile) => {
    const state = rowState(file, options);
    const checked = isChecked(file);
    const disabled = state !== 'selectable';
    const kind = sensitiveKind(file.path);
    const letter = statusLetter(file);
    const sensitiveText = kind
      ? t(kind === 'config' ? 'chat.statusPanel.sensitiveConfig' : 'chat.statusPanel.sensitiveFile')
      : null;
    const hint =
      state === 'locked' ? t('chat.statusPanel.stagedLocked') : (sensitiveText ?? file.path);

    return (
      <li key={file.path}>
        <label
          className="session-status-commit-file"
          data-disabled={disabled}
          data-state={state}
          data-untracked={file.untracked}
          title={hint}
        >
          <input
            checked={checked}
            disabled={disabled}
            onChange={(event) => setFileChecked(file.path, event.target.checked)}
            type="checkbox"
          />
          <span className="session-status-commit-file-status" data-status={letter}>
            {letter}
          </span>
          <span className="session-status-commit-file-body">
            <span className="session-status-commit-file-path">{file.path}</span>
            {/* 勾选了才提示：tooltip 键盘用户看不到，而「马上要提交它」才是警示有意义的时刻。 */}
            {kind && sensitiveText && checked && (
              <span className="session-status-commit-file-note" data-kind={kind}>
                {sensitiveText}
              </span>
            )}
          </span>
          {state === 'locked' && (
            <Lock className="session-status-commit-file-lock" aria-label={hint} />
          )}
          {kind && sensitiveText && (
            <TriangleAlert aria-label={sensitiveText} className="session-status-commit-file-warn" />
          )}
          {/* 未跟踪文件 git 不给 numstat，与其显示 +0 -0（假的），不如不显示。 */}
          {!file.untracked && (
            <span className="session-status-commit-file-diff">
              +{file.added} -{file.removed}
            </span>
          )}
        </label>
      </li>
    );
  };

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
          <ScrapbookIcon
            name="git-branch"
            fallback={GitBranch}
            className="session-status-row-icon"
            aria-hidden="true"
          />
          <span className="session-status-commit-branch" title={git.branch}>
            {git.branch || t('chat.statusPanel.detached')}
          </span>
          <span className="session-status-diff">
            <span className="session-status-diff-add">+{selectedDiff.added}</span>
            <span className="session-status-diff-remove">-{selectedDiff.removed}</span>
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
            {t('chat.statusPanel.changedFiles', { count: targetCount })}
          </span>
        </label>

        {git.changedFiles.length > 0 && (
          <div className="session-status-commit-scope">
            <ul
              className="session-status-commit-files"
              aria-label={t('chat.statusPanel.commitScope')}
            >
              {trackedFiles.map(renderFile)}
              {untrackedFiles.length > 0 && (
                <li className="session-status-commit-files-divider" role="presentation" />
              )}
              {untrackedFiles.map(renderFile)}
            </ul>
            {includeUnstaged && untrackedFiles.length > 0 && (
              <label className="session-status-commit-untracked">
                <input
                  checked={includeUntracked}
                  onChange={(event) => toggleUntrackedGroup(event.target.checked)}
                  type="checkbox"
                />
                <span>{t('chat.statusPanel.includeUntracked')}</span>
                <span className="session-status-commit-count">
                  {t('chat.statusPanel.untrackedCount', { count: untrackedFiles.length })}
                </span>
              </label>
            )}
          </div>
        )}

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
