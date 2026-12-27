import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpCircle,
  Bot,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  FileDiff,
  GitBranch,
  Globe,
  ListChecks,
  SquareTerminal,
  X,
} from 'lucide-react';
import { ScrapbookIcon, type ScrapbookIconSpec } from '../../../components/scrapbook-icon';
import { TriangleAlert } from 'lucide-react';
import { BranchEntry } from './branch-popover';
import type { GitBranchActions, GitGraphActions } from './git-actions-types';
import { gitErrorText } from './git-error';
import { CommitEntry } from './commit-popover';
import type { GitCommitActions } from './git-actions-types';
import type { SessionStatusData } from './status-panel-placeholder';

/**
 * 会话状态面板：只读投影，回答“这轮改了什么 / 什么还在跑 / 下一步做什么”。
 * 状态来自宿主投影；已结束子任务集中到右侧历史页。
 */
export function SessionStatusPanel({
  branchActions,
  commitActions,
  graphActions,
  container,
  data,
  onClose,
  onOpenAgent,
  onOpenAgents,
  onOpenBrowser,
  onOpenTerminal,
  onOpenJob,
  workspaceRoot,
}: {
  /** 分支列举与检出能力。 */
  branchActions?: GitBranchActions | null;
  /** 提交图谱数据。 */
  graphActions?: GitGraphActions | null;
  /** git 提交/推送能力；没有仓库或没有 git 时不传，入口照常显示但不可用。 */
  commitActions?: GitCommitActions | null;
  /** 浮层要 portal 到这里，避免后续浏览器 webview 盖住。 */
  container?: HTMLElement | null;
  data: SessionStatusData;
  onClose: () => void;
  onOpenAgent?: (id: string) => void;
  onOpenAgents?: () => void;
  onOpenJob?: (executionId: string) => void;
  onOpenTerminal?: (terminalId: string) => void;
  onOpenBrowser?: (pageId: string) => void;
  workspaceRoot?: string | null;
}) {
  const { t } = useTranslation('shell');

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // 浮层/弹窗（Radix DismissableLayer）已经处理过这次 Escape，
      // 不要再把整个面板一起关掉。
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const { git, terminals, jobs, subagents, todos, browser } = data;
  const hasContent =
    Boolean(git) ||
    terminals.length > 0 ||
    jobs.length > 0 ||
    subagents.length > 0 ||
    todos.length > 0 ||
    Boolean(browser);
  if (!hasContent) return null;

  const activeSubagents = subagents.filter((item) =>
    ['queued', 'running', 'waitingApproval', 'waitingWrite', 'stopping'].includes(item.state),
  );
  const endedSubagents = subagents.length - activeSubagents.length;
  const agentHistory = endedSubagents > 0 && (
    <button
      type="button"
      className="session-status-section-trigger session-status-agent-history"
      onClick={onOpenAgents}
      disabled={!onOpenAgents}
    >
      {activeSubagents.length === 0 && (
        <ScrapbookIcon
          name="subagent"
          fallback={Bot}
          className="session-status-section-icon"
          aria-hidden="true"
        />
      )}
      <span className="session-status-section-title">{t('chat.statusPanel.subagentHistory')}</span>
      <span className="session-status-section-trailing">
        {t('chat.statusPanel.subagentEnded', { count: endedSubagents })}
      </span>
      <ChevronRight className="size-icon-xs" aria-hidden="true" />
    </button>
  );
  const doneTodos = todos.filter((item) => item.state === 'done').length;

  return (
    <aside
      aria-label={t('chat.statusPanel.title')}
      className="session-status-panel"
      id="session-status-panel"
    >
      <div className="session-status-panel-head">
        <span className="session-status-panel-title">{t('chat.statusPanel.title')}</span>
        <button
          aria-label={t('chat.statusPanel.hide')}
          className="session-status-icon-button"
          onClick={onClose}
          title={t('chat.statusPanel.hide')}
          type="button"
        >
          <X className="size-icon-sm" aria-hidden="true" />
        </button>
      </div>

      <div className="session-status-panel-body">
        {git && (
          <StatusSection
            icon={{ name: 'git-branch', fallback: GitBranch }}
            title={t('chat.statusPanel.git')}
            trailing={
              git.changes && !git.error ? (
                <DiffValue added={git.changes.added} removed={git.changes.removed} />
              ) : null
            }
          >
            {git.error ? (
              <div className="session-status-row">
                <TriangleAlert className="session-status-row-icon" aria-hidden="true" />
                <span className="session-status-row-label session-status-ellipsis">
                  {gitErrorText(t, git.error)}
                </span>
              </div>
            ) : (
              <>
                {git.changes && (
                  <button
                    className="session-status-row session-status-row-button"
                    title={t('chat.statusPanel.placeholderAction')}
                    type="button"
                  >
                    <ScrapbookIcon
                      name="review"
                      fallback={FileDiff}
                      className="session-status-row-icon"
                      aria-hidden="true"
                    />
                    <span className="session-status-row-label">
                      {t('chat.statusPanel.changes')}
                    </span>
                    <span className="session-status-row-value">
                      {t('chat.statusPanel.changedFiles', { count: git.changes.files })}
                    </span>
                    <ChevronRight className="session-status-row-chevron" aria-hidden="true" />
                  </button>
                )}
                {commitActions && workspaceRoot ? (
                  <CommitEntry
                    actions={commitActions}
                    container={container}
                    git={git}
                    workspaceRoot={workspaceRoot}
                  />
                ) : (
                  <div className="session-status-row">
                    <ArrowUpCircle className="session-status-row-icon" aria-hidden="true" />
                    <span className="session-status-row-label">
                      {t('chat.statusPanel.commitOrPush')}
                    </span>
                  </div>
                )}
                {branchActions && workspaceRoot ? (
                  <BranchEntry
                    actions={branchActions}
                    container={container}
                    git={git}
                    graphActions={graphActions}
                    workspaceRoot={workspaceRoot}
                  />
                ) : (
                  <div className="session-status-row">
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
                    </span>
                  </div>
                )}
              </>
            )}
          </StatusSection>
        )}

        {terminals.length > 0 && (
          <StatusSection
            icon={{ name: 'terminal', fallback: SquareTerminal }}
            title={t('chat.statusPanel.terminals')}
            trailing={t('chat.statusPanel.terminalCount', { count: terminals.length })}
          >
            {terminals.map((task) => (
              <button
                type="button"
                className="session-status-row w-full text-left"
                key={task.terminalId}
                onClick={() => onOpenTerminal?.(task.terminalId)}
                title={task.cwd}
              >
                <ScrapbookIcon
                  name="terminal"
                  fallback={SquareTerminal}
                  className="session-status-row-icon"
                  aria-hidden="true"
                />
                <span className="session-status-row-label session-status-ellipsis">
                  {task.title}
                </span>
                <span className="session-status-row-value">
                  {t(
                    task.status === 'running'
                      ? 'terminal.connected'
                      : `terminal.status.${task.status}`,
                  )}
                </span>
              </button>
            ))}
          </StatusSection>
        )}

        {jobs.length > 0 && (
          <StatusSection
            icon={{ name: 'terminal', fallback: SquareTerminal }}
            title={t('chat.statusPanel.jobs')}
            trailing={t('chat.statusPanel.jobCount', { count: jobs.length })}
          >
            <div className="max-h-64 overflow-y-auto">
              {[...jobs]
                .sort((a, b) => {
                  const active = (status: string) =>
                    ['prepared', 'running', 'stopping'].includes(status) ? 1 : 0;
                  return active(b.status) - active(a.status) || b.startedAt - a.startedAt;
                })
                .map((job) => (
                  <button
                    type="button"
                    className="session-status-row session-status-row-button"
                    key={job.executionId}
                    data-job-id={job.jobId}
                    disabled={!onOpenJob}
                    onClick={() => onOpenJob?.(job.executionId)}
                    title={job.command}
                  >
                    <ScrapbookIcon
                      name="terminal"
                      fallback={SquareTerminal}
                      className="session-status-row-icon"
                      aria-hidden="true"
                    />
                    <span className="session-status-row-label session-status-ellipsis">
                      {job.command}
                    </span>
                    <span className="session-status-row-value">
                      {t(`command.status.${job.status}`)}
                      {job.exitCode !== null ? ` (${job.exitCode})` : ''}
                    </span>
                    <ChevronRight className="session-status-row-chevron" aria-hidden="true" />
                  </button>
                ))}
            </div>
          </StatusSection>
        )}

        {activeSubagents.length > 0 ? (
          <StatusSection
            icon={{ name: 'subagent', fallback: Bot }}
            title={t('chat.statusPanel.subagents')}
            trailing={t('chat.statusPanel.subagentActive', { count: activeSubagents.length })}
          >
            {activeSubagents.map((agent) => (
              <button
                type="button"
                className="session-status-row w-full text-left"
                onClick={() => onOpenAgent?.(agent.id)}
                key={agent.id}
              >
                <span aria-hidden="true" className="session-status-dot" data-state={agent.state} />
                <span
                  className="session-status-row-label session-status-ellipsis"
                  title={agent.detail}
                >
                  {agent.name}
                </span>
                <span className="session-status-row-value">
                  <span className="session-status-muted">{t(`subagents.${agent.state}`)}</span>
                </span>
              </button>
            ))}
            {agentHistory}
          </StatusSection>
        ) : endedSubagents > 0 ? (
          <section className="session-status-section">{agentHistory}</section>
        ) : null}

        {todos.length > 0 && (
          <StatusSection
            icon={{ name: 'todo', fallback: ListChecks }}
            title={t('chat.statusPanel.todos')}
            trailing={t('chat.statusPanel.todoProgress', {
              done: doneTodos,
              total: todos.length,
            })}
          >
            {todos.map((todo) => (
              <div className="session-status-row" data-state={todo.state} key={todo.id}>
                <TodoIcon state={todo.state} />
                <span className="session-status-row-label session-status-ellipsis">
                  {todo.label}
                </span>
              </div>
            ))}
          </StatusSection>
        )}

        {browser && (
          <StatusSection
            icon={{ name: 'browser-control', fallback: Globe }}
            title={t('chat.statusPanel.browser')}
            trailing={t(
              browser.controlled
                ? 'chat.statusPanel.browserControlled'
                : 'chat.statusPanel.browserManual',
            )}
          >
            <button
              type="button"
              className="session-status-row session-status-row-button"
              onClick={() => onOpenBrowser?.(browser.pageId)}
              disabled={!onOpenBrowser}
              title={browser.url}
            >
              <ScrapbookIcon
                name="browser-control"
                fallback={Globe}
                className="session-status-row-icon"
                aria-hidden="true"
              />
              <span className="session-status-browser-page">
                <span className="session-status-ellipsis">
                  {browser.title || t('browser.blank')}
                </span>
                <span className="session-status-muted session-status-ellipsis">{browser.url}</span>
              </span>
              <ChevronRight className="session-status-row-chevron" aria-hidden="true" />
            </button>
          </StatusSection>
        )}
      </div>
    </aside>
  );
}

/** 右上角入口：点开 / 收起状态面板。 */
export function SessionStatusToggle({
  active,
  onToggle,
  open,
}: {
  active: boolean;
  onToggle: () => void;
  open: boolean;
}) {
  const { t } = useTranslation('shell');
  const label = t(open ? 'chat.statusPanel.hide' : 'chat.statusPanel.show');

  return (
    <button
      aria-controls="session-status-panel"
      aria-expanded={open}
      aria-label={label}
      className="session-status-toggle"
      data-active={active}
      data-open={open}
      onClick={onToggle}
      title={label}
      type="button"
    >
      <ScrapbookIcon
        name="todo"
        fallback={ListChecks}
        className="size-icon-sm"
        aria-hidden="true"
      />
      {active && !open && <span aria-hidden="true" className="session-status-toggle-dot" />}
    </button>
  );
}

function StatusSection({
  children,
  defaultOpen = true,
  icon,
  title,
  trailing,
}: {
  children: ReactNode;
  defaultOpen?: boolean;
  icon: ScrapbookIconSpec;
  title: string;
  trailing?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="session-status-section" data-open={open}>
      <button
        aria-expanded={open}
        className="session-status-section-trigger"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <ScrapbookIcon {...icon} className="session-status-section-icon" />
        <span className="session-status-section-title">{title}</span>
        {trailing ? <span className="session-status-section-trailing">{trailing}</span> : null}
        <ChevronDown className="session-status-chevron" aria-hidden="true" />
      </button>
      <div className="session-status-section-body">
        <div className="session-status-section-inner">{children}</div>
      </div>
    </section>
  );
}

function DiffValue({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="session-status-diff">
      <span className="session-status-diff-add">+{added}</span>
      <span className="session-status-diff-remove">-{removed}</span>
    </span>
  );
}

function TodoIcon({ state }: { state: 'done' | 'active' | 'pending' }) {
  if (state === 'done')
    return (
      <CircleCheck
        className="session-status-row-icon session-status-todo-done"
        aria-hidden="true"
      />
    );
  if (state === 'active')
    return (
      <CircleDot
        className="session-status-row-icon session-status-todo-active"
        aria-hidden="true"
      />
    );
  return <Circle className="session-status-row-icon" aria-hidden="true" />;
}
