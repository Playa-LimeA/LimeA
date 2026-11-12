import type { ToolScope } from '../../harness/ports/tool.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { FileSearchError } from '../../harness/ports/file-search.ts';
import { resolveSearchTarget } from '../../infrastructure/filesystem/search-path.ts';
import { isWithinGrant } from '../files/workspace-rules.ts';
import {
  resolveWorkspaceFile,
  resolveWorkspaceTarget,
} from '../../infrastructure/filesystem/workspace-path.ts';
import type { BuiltinToolInput, ToolName } from '../../shared/contracts/tools/tool.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ApproveTarget } from './tool-approval.ts';

type FileRun = Pick<RunRecord, 'runId' | 'sessionId' | 'permissionMode'>;

export async function authorizeFileSearch(
  store: Pick<ConversationStore, 'listRunScopes'>,
  run: FileRun,
  name: 'Glob' | 'Grep',
  input: BuiltinToolInput,
  base: ToolScope,
  approve: ApproveTarget,
): Promise<ToolScope> {
  if (!('pattern' in input)) throw new FileSearchError('search-invalid-pattern');
  const inputPath = input.path ?? '.';
  const target = await resolveSearchTarget(
    inputPath,
    { ...base, fullAccess: true },
    name === 'Glob',
  );
  let automatic = run.permissionMode === 'full';
  if (!automatic) {
    try {
      await resolveSearchTarget(inputPath, base, name === 'Glob');
      automatic = true;
    } catch (error) {
      if (!(error instanceof FileSearchError) || error.code !== 'search-path-denied') throw error;
      const scopes = await store.listRunScopes(run.runId);
      automatic = scopes.some((scope) =>
        scope.kind === 'directory'
          ? isWithinGrant(scope.path, target.path)
          : scope.kind === 'file' && scope.path === target.path && target.kind === 'file',
      );
    }
  }
  await approve({ path: target.path, automatic, kind: target.kind, accessMode: 'read' });
  return {
    ...base,
    approvedSearchPath: target.path,
    ...(run.permissionMode === 'full' ? { fullAccess: true } : {}),
  };
}

export function createFileAuthorization(
  store: Pick<ConversationStore, 'listRunScopes' | 'getLatestReadSnapshot'>,
  resolveImagePath?: (referenceId: string, sessionId: string) => Promise<string>,
) {
  const grants = new Map<string, Set<string>>();
  async function writeTarget(run: FileRun, root: string, input: string) {
    if (run.permissionMode === 'full')
      return {
        path: (await resolveWorkspaceTarget(root, input, { fullAccess: true })).path,
        automatic: true,
      };
    try {
      const { path } = await resolveWorkspaceTarget(root, input);
      return { path, automatic: run.permissionMode !== 'request' };
    } catch (error) {
      if (!(error instanceof FileReadError) || error.code !== 'file-write-path-denied') throw error;
    }
    const { path } = await resolveWorkspaceTarget(root, input, { fullAccess: true });
    const scopes = await store.listRunScopes(run.runId);
    const automatic =
      grants.get(run.runId)?.has('write:' + path) ||
      scopes.some(
        (scope) =>
          scope.accessMode === 'write' &&
          ((scope.kind === 'file' && scope.path === path) ||
            (scope.kind === 'directory' && isWithinGrant(scope.path, path))),
      );
    return { path, automatic };
  }
  async function readTarget(run: FileRun, root: string, input: string) {
    if (run.permissionMode === 'full')
      return {
        path: await resolveWorkspaceFile(root, input, { fullAccess: true }),
        automatic: true,
      };
    try {
      return { path: await resolveWorkspaceFile(root, input), automatic: true };
    } catch (error) {
      if (!(error instanceof FileReadError) || error.code !== 'read-path-denied') throw error;
    }
    const path = await resolveWorkspaceFile(root, input, { fullAccess: true });
    const scopes = await store.listRunScopes(run.runId);
    const automatic =
      grants.get(run.runId)?.has('read:' + path) ||
      scopes.some((scope) => scope.kind === 'directory' && isWithinGrant(scope.path, path));
    return { path, automatic };
  }
  return {
    async authorize(
      run: FileRun,
      name: ToolName,
      input: BuiltinToolInput,
      base: ToolScope,
      approve: ApproveTarget,
    ): Promise<ToolScope> {
      const imageReference =
        name === 'ReadImage' && 'image_ref_id' in input ? input.image_ref_id : undefined;
      const filePath =
        imageReference && resolveImagePath
          ? await resolveImagePath(imageReference, run.sessionId)
          : 'file_path' in input
            ? input.file_path
            : undefined;
      if (!filePath) throw new FileReadError('read-invalid-input');
      const isMutation = name === 'Edit' || name === 'Write';
      const { path, automatic } = isMutation
        ? await writeTarget(run, base.workspaceRoot, filePath)
        : await readTarget(run, base.workspaceRoot, filePath);
      const latestReadSnapshot = isMutation
        ? await confirmToolWrite(() =>
            store.getLatestReadSnapshot({ sessionId: run.sessionId, filePath: path }),
          )
        : undefined;
      if (name === 'Edit' && !latestReadSnapshot) throw new FileReadError('file-read-required');
      await approve({ path, automatic, kind: 'file', accessMode: isMutation ? 'write' : 'read' });
      const allowed = grants.get(run.runId) ?? new Set<string>();
      allowed.add(`${isMutation ? 'write' : 'read'}:${path}`);
      grants.set(run.runId, allowed);
      return {
        ...base,
        approvedFile: path,
        ...(isMutation && latestReadSnapshot !== undefined ? { latestReadSnapshot } : {}),
        ...(run.permissionMode === 'full' ? { fullAccess: true } : { allowedFiles: [path] }),
      };
    },
    release(runId: string) {
      grants.delete(runId);
    },
  };
}
