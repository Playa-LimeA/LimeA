import type { StatusGitFile } from './status-panel-placeholder';

/**
 * 提交浮层里「这一行到底会不会进这次提交」的判定。
 *
 * 抽成纯函数是因为它踩过一次坑：`git commit` 提交的是**整个索引**，
 * 所以「已暂存」必须排在「没开包含未暂存」前面判断。顺序一调换，
 * 用户关掉开关后已暂存文件会被判成 excluded，提交按钮直接禁用——
 * 他连自己已经暂存好的内容都提交不了。这条顺序由单测锁着。
 */

export type RowState = 'locked' | 'excluded' | 'selectable';

export interface SelectionOptions {
  /** 「包含未暂存的更改」：关闭时一个文件都不 add。 */
  includeUnstaged: boolean;
  /** 「包含未跟踪文件」：未跟踪分组的放行开关。 */
  includeUntracked: boolean;
  /** 用户逐个文件的勾选结果；没有记录的文件走默认值。 */
  overrides?: Record<string, boolean>;
}

export function rowState(file: StatusGitFile, options: SelectionOptions): RowState {
  // 必须先判：索引里已有的内容必然被提交，取消勾选也拦不住。
  if (file.staged) return 'locked';
  if (!options.includeUnstaged) return 'excluded';
  if (file.untracked && !options.includeUntracked) return 'excluded';
  return 'selectable';
}

export function isFileChecked(file: StatusGitFile, options: SelectionOptions): boolean {
  const state = rowState(file, options);
  if (state === 'locked') return true;
  if (state === 'excluded') return false;
  // 可勾选但还没操作过：已跟踪的默认勾上，未跟踪的默认留空。
  return options.overrides?.[file.path] ?? !file.untracked;
}

/** 这次提交会带走的文件路径，顺序跟清单一致。 */
export function selectedPaths(files: StatusGitFile[], options: SelectionOptions): string[] {
  return files.filter((file) => isFileChecked(file, options)).map((file) => file.path);
}
