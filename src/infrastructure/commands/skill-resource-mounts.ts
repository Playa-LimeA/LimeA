import { isWithinGrant, pathsMatch } from '../../application/files/workspace-rules.ts';
import { CommandError, type CommandScope } from '../../shared/contracts/commands.ts';

export function assertSkillResourceMounts(
  resources: NonNullable<CommandScope['skillResources']>,
  mounts: readonly { source: string; target: string; mode: 'ro' | 'rw' }[],
  cwd?: string,
): void {
  const { reservedRoot, readRoots } = resources;
  const seen = new Set<string>();
  const overlaps = (path: string) =>
    isWithinGrant(reservedRoot, path) || isWithinGrant(path, reservedRoot);
  if (cwd !== undefined && overlaps(cwd))
    throw new CommandError('INVALID_SCOPE', '命令的工作目录与托管技能暂存目录冲突');
  for (const mount of mounts) {
    // Synthetic overlays can cover a target ancestor without exposing the host tree.
    if (!overlaps(mount.source) && !isWithinGrant(reservedRoot, mount.target)) continue;
    const root = readRoots.find(
      (path) => pathsMatch(path, mount.source) && pathsMatch(path, mount.target),
    );
    if (!root || mount.mode !== 'ro')
      throw new CommandError('INVALID_SCOPE', '命令的沙箱挂载与托管技能暂存目录冲突');
    seen.add(root);
  }
  if (seen.size !== readRoots.length)
    throw new CommandError('INVALID_SCOPE', '命令的沙箱计划缺少技能副本只读挂载');
}
