import type { ToolScope } from '../../harness/ports/tool.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { FileSearchError } from '../../harness/ports/file-search.ts';
import { isWithinGrant, pathsMatch } from '../files/workspace-rules.ts';
import type { WorkspacePaths } from '../ports/workspace-paths.ts';
import type { BuiltinToolInput, ToolName } from '../../shared/contracts/tools/tool.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ApproveTarget } from './tool-approval.ts';
import { resolve } from 'node:path';
import type { SkillResources } from '../skills/skill-resources.ts';

type ManagedResources = Pick<SkillResources, 'isProtected' | 'overlapsProtected' | 'readableRoot'>;
const staleSkill = '技能资源目录已失效，请在本轮重新加载技能。';

type FileRun = Pick<RunRecord, 'runId' | 'sessionId' | 'permissionMode'>;

export async function authorizeFileSearch(
  store: Pick<ConversationStore, 'listRunScopes'>,
  paths: Pick<WorkspacePaths, 'resolveSearchTarget'>,
  run: FileRun,
  name: 'Glob' | 'Grep',
  input: BuiltinToolInput,
  base: ToolScope,
  approve: ApproveTarget,
  resources?: ManagedResources,
): Promise<ToolScope> {
  if (!('pattern' in input)) throw new FileSearchError('search-invalid-pattern');
  const inputPath = input.path ?? '.';
  const requested = resolve(base.workspaceRoot, inputPath);
  const managed = resources?.isProtected(requested);
  if (managed && !(await resources?.readableRoot(run.runId, requested, base.signal)))
    throw new FileReadError('search-path-denied', staleSkill);
  const target = await paths.resolveSearchTarget(
    inputPath,
    { ...base, fullAccess: true },
    name === 'Glob',
  );
  if (managed) {
    if (!pathsMatch(requested, target.path))
      throw new FileReadError('search-path-denied', staleSkill);
    await approve({ path: target.path, automatic: true, kind: target.kind, accessMode: 'read' });
    if (!(await resources?.readableRoot(run.runId, target.path, base.signal)))
      throw new FileReadError('search-path-denied', staleSkill);
    return { ...base, approvedSearchPath: target.path };
  }
  if (resources?.overlapsProtected(target.path) || resources?.overlapsProtected(requested))
    throw new FileSearchError('search-path-denied');
  let automatic = run.permissionMode === 'full';
  if (!automatic) {
    try {
      await paths.resolveSearchTarget(inputPath, base, name === 'Glob');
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
  paths: Pick<WorkspacePaths, 'resolveFile' | 'resolveTarget'>,
  resolveImagePath?: (referenceId: string, sessionId: string) => Promise<string>,
  resources?: ManagedResources,
) {
  const grants = new Map<string, Set<string>>();
  async function writeTarget(run: FileRun, base: ToolScope, input: string) {
    const root = base.workspaceRoot;
    if (run.permissionMode === 'full')
      return {
        path: (await paths.resolveTarget(root, input, { fullAccess: true })).path,
        automatic: true,
      };
    try {
      const { path } = await paths.resolveTarget(root, input, base);
      return { path, automatic: run.permissionMode !== 'request' };
    } catch (error) {
      if (!(error instanceof FileReadError) || error.code !== 'file-write-path-denied') throw error;
    }
    const { path } = await paths.resolveTarget(root, input, { fullAccess: true });
    if (resources?.isProtected(path)) throw new FileReadError('file-write-path-denied');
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
  async function readTarget(run: FileRun, base: ToolScope, input: string) {
    const root = base.workspaceRoot;
    if (run.permissionMode === 'full')
      return {
        path: await paths.resolveFile(root, input, { fullAccess: true }),
        automatic: true,
      };
    try {
      return { path: await paths.resolveFile(root, input, base), automatic: true };
    } catch (error) {
      if (!(error instanceof FileReadError) || error.code !== 'read-path-denied') throw error;
    }
    const path = await paths.resolveFile(root, input, { fullAccess: true });
    if (resources?.isProtected(path)) throw new FileReadError('read-path-denied');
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
      const requested = resolve(base.workspaceRoot, filePath);
      if (resources?.isProtected(requested)) {
        if (isMutation) throw new FileReadError('file-write-path-denied');
        if (!(await resources.readableRoot(run.runId, requested, base.signal)))
          throw new FileReadError('read-path-denied', staleSkill);
        const path = await paths.resolveFile(base.workspaceRoot, filePath, { fullAccess: true });
        if (!pathsMatch(requested, path)) throw new FileReadError('read-path-denied', staleSkill);
        await approve({ path, automatic: true, kind: 'file', accessMode: 'read' });
        if (!(await resources.readableRoot(run.runId, path, base.signal)))
          throw new FileReadError('read-path-denied', staleSkill);
        return { ...base, approvedFile: path, allowedFiles: [path] };
      }
      const { path, automatic } = isMutation
        ? await writeTarget(run, base, filePath)
        : await readTarget(run, base, filePath);
      if (resources?.isProtected(path))
        throw new FileReadError(isMutation ? 'file-write-path-denied' : 'read-path-denied');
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
