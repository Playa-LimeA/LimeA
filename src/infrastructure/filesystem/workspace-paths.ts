import type { WorkspacePaths } from '../../application/ports/workspace-paths.ts';
import { resolveSearchTarget } from './search-path.ts';
import {
  canonicalWorkspace,
  resolveWorkspaceFile,
  resolveWorkspaceTarget,
} from './workspace-path.ts';

/** 实现应用层 `WorkspacePaths` 端口，原样委托现有路径核验函数。 */
export function createWorkspacePaths(): WorkspacePaths {
  return {
    canonicalWorkspace,
    resolveFile: resolveWorkspaceFile,
    resolveTarget: resolveWorkspaceTarget,
    resolveSearchTarget,
  };
}
