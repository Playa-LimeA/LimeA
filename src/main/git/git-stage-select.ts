import type { GitChangedFile } from '../../shared/contracts/git.ts';

/**
 * 提交时「到底暂存哪些文件」的纯计算。
 *
 * 这里的所有规则都在回答同一个问题：`git commit` 提交的是**整个索引**，
 * 所以只能在 add 这一步做选择，没法假装能取消暂存。
 *
 *   1. `includeUnstaged=false` 表示只提交索引里已有的内容，一个文件都不许 add；
 *   2. 给了 `paths` 就按这个白名单来，白名单之外的路径一律不碰——
 *      渲染侧因此没法把工作区里的任意文件塞进这次提交；
 *   3. 未跟踪文件必须显式 `includeUntracked=true` 才可能被暂存，
 *      即使它出现在白名单里也一样（两道门，缺一不可）；
 *   4. 已经有索引条目的文件不再 add：`git add` 会用整个工作区版本覆盖索引，
 *      把用户在终端 `git add -p` 挑过的部分暂存冲掉。这类文件提交的是索引
 *      里那一版，未暂存的部分原样留在工作区。
 */

/** 一次提交最多接受多少个显式路径，防止渲染侧传进来一个巨型数组。 */
export const MAX_SELECTED_PATHS = 500;

export interface StageSelectionInput {
  includeUnstaged: boolean;
  includeUntracked?: boolean;
  paths?: string[];
}

/**
 * 把 IPC 传进来的白名单收干净：只留非空字符串并限长。
 *
 * 关键区别：不是数组 → `undefined`，表示按开关推导全部；
 * 空数组 → `[]`，表示一个都不暂存。两者必须分开，否则「用户一个都没勾」
 * 会被当成「没有白名单」，退化成全量提交。
 */
export function normalizeCommitPaths(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((item): item is string => typeof item === 'string' && item.length > 0)
    .slice(0, MAX_SELECTED_PATHS);
}

export function selectStagingPaths(files: GitChangedFile[], input: StageSelectionInput): string[] {
  if (!input.includeUnstaged) return [];

  const whitelist = input.paths ? new Set(input.paths.slice(0, MAX_SELECTED_PATHS)) : null;

  return (
    files
      .filter((file) => (whitelist ? whitelist.has(file.path) : true))
      // 未跟踪文件里最容易混进 .env / 凭据 / 构建产物，默认不进提交。
      .filter((file) => input.includeUntracked === true || !file.untracked)
      // '.' 是只有工作区改动、'?' 是未跟踪，这两种才需要 add；
      // 其余（M/A/D/R/C…）索引里已经有内容，再 add 会覆盖用户的部分暂存。
      .filter((file) => file.indexStatus === '.' || file.indexStatus === '?')
      .map((file) => file.path)
  );
}
