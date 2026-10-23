import type { GitChangedFile } from '../../shared/contracts/git';

/**
 * 提交时「到底暂存哪些文件」的纯计算。
 *
 * 三条约束叠在一起，顺序不能换：
 *   1. `includeUnstaged=false` 表示只提交索引里已有的内容，一个文件都不许 add；
 *   2. 给了 `paths` 就按这个白名单来，白名单之外的路径一律不碰——
 *      渲染侧因此没法把工作区里的任意文件塞进这次提交；
 *   3. 未跟踪文件必须显式 `includeUntracked=true` 才可能被暂存，
 *      即使它出现在白名单里也一样（两道门，缺一不可）。
 */

/** 一次提交最多接受多少个显式路径，防止渲染侧传进来一个巨型数组。 */
export const MAX_SELECTED_PATHS = 500;

export interface StageSelectionInput {
  includeUnstaged: boolean;
  includeUntracked?: boolean;
  paths?: string[];
}

export function selectStagingPaths(files: GitChangedFile[], input: StageSelectionInput): string[] {
  if (!input.includeUnstaged) return [];

  const whitelist = input.paths ? new Set(input.paths.slice(0, MAX_SELECTED_PATHS)) : null;

  return (
    files
      .filter((file) => (whitelist ? whitelist.has(file.path) : true))
      // 已经进索引的删除（indexStatus='D' 且工作区已无该文件）再 add 会报
      // "pathspec did not match any files" 并中断整次提交，必须跳过。
      .filter((file) => !(file.indexStatus === 'D' && file.worktreeStatus === '.'))
      // 未跟踪文件里最容易混进 .env / 凭据 / 构建产物，默认不进提交。
      .filter((file) => input.includeUntracked === true || !file.untracked)
      .map((file) => file.path)
  );
}
