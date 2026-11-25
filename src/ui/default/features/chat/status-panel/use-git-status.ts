import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../../shared/contracts/app';
import type { GitStatusSummary } from '../../../../../shared/contracts/git';
import {
  placeholderSessionStatus,
  type SessionStatusData,
  type StatusTodo,
} from './status-panel-placeholder';
import { toStatusGitInfo } from './status-git-info';

/**
 * 把 git 快照映射成面板要的形状。
 *
 * 三种情况都要区分：没有 git / 不在仓库里 -> 整个 Git 分区不出现；
 * 在仓库里但工作区干净     -> 分区保留，但「更改」行不出现。
 */
export { toStatusGitInfo } from './status-git-info';

/** 组装面板数据：git 与待办用真实值，终端、浏览器与子智能体由调用方提供。 */
export function buildSessionStatus(
  git: GitStatusSummary | null,
  todos: StatusTodo[],
): SessionStatusData {
  return { ...placeholderSessionStatus, git: toStatusGitInfo(git), todos, subagents: [] };
}

/**
 * 读取当前会话工作区的 git 快照。
 *
 * 只在面板打开时查询：打开、切换会话、窗口重新获得焦点时各刷新一次。
 * 结果连同所属工作区一起存，切换工作区时立即视为“还没数据”，
 * 既不会短暂显示上一个仓库的分支，也避免用清空状态去打断正在进行的请求。
 */
export function useGitStatus(
  services: DesktopApi,
  workspaceRoot: string | null,
  enabled: boolean,
  sessionId?: string | undefined,
): {
  status: GitStatusSummary | null;
  refresh: () => Promise<void>;
  apply: (status: GitStatusSummary) => void;
} {
  const [entry, setEntry] = useState<{ key: string; status: GitStatusSummary } | null>(null);
  const key = JSON.stringify([workspaceRoot, sessionId]);
  const requestId = useRef(0);
  const keyRef = useRef(key);
  keyRef.current = key;

  const refresh = useCallback(async () => {
    if (!workspaceRoot) return;
    const current = ++requestId.current;
    try {
      const next = await services.getGitStatus(workspaceRoot, sessionId);
      // 只接受最后一次请求的结果，避免切会话时旧响应覆盖新仓库。
      if (current === requestId.current && keyRef.current === key) setEntry({ key, status: next });
    } catch {
      // 读取失败保持上一次结果，面板照旧展示。
    }
  }, [services, workspaceRoot, sessionId, key]);

  useEffect(() => {
    if (!enabled || !workspaceRoot) return;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [enabled, workspaceRoot, refresh]);

  /** 提交/推送会带回最新快照，直接落进来，不必再发一次查询。 */
  const apply = useCallback(
    (next: GitStatusSummary) => {
      if (workspaceRoot) setEntry({ key, status: next });
    },
    [workspaceRoot, key],
  );

  return {
    apply,
    refresh,
    status: entry?.key === key ? entry.status : null,
  };
}
