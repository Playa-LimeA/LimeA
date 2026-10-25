import { getFiletypeFromFileName, parsePatchFiles, type FileDiffMetadata } from '@pierre/diffs';
import type {
  FileChangeDiff,
  FileChangeDiffHunk,
} from '../../../../shared/contracts/file-change-diff';

export type FileChangeDiffPlan =
  | { kind: 'rich'; fileDiff: FileDiffMetadata }
  | { kind: 'plain'; reason: 'truncated' | 'incomplete' | 'parse' }
  | { kind: 'empty' };

function completeHunk(hunk: FileChangeDiffHunk): boolean {
  if ((hunk.oldLines > 0 && hunk.oldStart === 0) || (hunk.newLines > 0 && hunk.newStart === 0))
    return false;
  let before = 0;
  let after = 0;
  for (const line of hunk.lines) {
    if (line.includes('\n') || line.includes('\r')) return false;
    switch (line.charAt(0)) {
      case ' ':
        before++;
        after++;
        break;
      case '-':
        before++;
        break;
      case '+':
        after++;
        break;
      default:
        if (line !== '\\ No newline at end of file') return false;
    }
  }
  return before === hunk.oldLines && after === hunk.newLines;
}

/** 后台返回的是有界快照片段；不补造缺失的正文，也不修小原始范围来掩盖截断。 */
export function planFileChangeDiff(diff: FileChangeDiff): FileChangeDiffPlan {
  if (diff.truncated) return { kind: 'plain', reason: 'truncated' };
  if (diff.hunks.length === 0) return { kind: 'empty' };
  if (!diff.hunks.every(completeHunk)) return { kind: 'plain', reason: 'incomplete' };

  // 路径单独交给组件，固定的协议文件头避免特殊路径被解释成额外 patch 元数据。
  const patch = [
    'diff --git a/limea-file b/limea-file',
    '--- a/limea-file',
    '+++ b/limea-file',
    ...diff.hunks.flatMap((hunk) => [
      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      ...hunk.lines,
    ]),
    '',
  ].join('\n');
  try {
    // 严格模式拒绝不完整范围，避免解析器尝试修复后静默改变快照的含义。
    const patches = parsePatchFiles(patch, undefined, true);
    const fileDiff = patches[0]?.files[0];
    if (patches.length !== 1 || patches[0]?.files.length !== 1 || !fileDiff)
      return { kind: 'plain', reason: 'parse' };
    fileDiff.name = diff.path;
    fileDiff.lang = getFiletypeFromFileName(diff.path);
    return { kind: 'rich', fileDiff };
  } catch {
    return { kind: 'plain', reason: 'parse' };
  }
}
