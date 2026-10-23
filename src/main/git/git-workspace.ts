import { resolve } from 'node:path';

/**
 * 工作区白名单的判定。
 *
 * 单独抽成纯函数：这里是安全边界，必须能脱离 Electron 单独验证
 * （`backend.request<T>` 是无限定的泛型，类型系统在这一层不提供任何保护）。
 *
 * 三个要点：
 *   1. 用 `resolve()` 折叠 `..`，否则 `E:/work/../other` 会绕过前缀判断。
 *   2. 只有 Windows 才忽略大小写；macOS/Linux 上大小写不同就是另一个目录。
 *   3. 写操作要求精确相等，读操作允许子目录（monorepo 里工作区常是仓库的子目录）。
 *
 * 注意粒度：白名单校验的是「传入的工作区路径」，而 git 命令最终跑在仓库根上。
 * 也就是说，登记 E:/proj/docs 后，提交实际作用在 E:/proj 这个仓库——
 * 语义是「允许对这个仓库动手」，不是「只允许改动 docs 目录」。
 */

export function normalizeWorkspaceRoot(
  value: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!value.trim()) return '';
  const normalized = resolve(value).replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isAllowedWorkspace(
  roots: string[],
  target: string,
  mode: 'read' | 'write',
  platform: NodeJS.Platform = process.platform,
): boolean {
  const normalizedTarget = normalizeWorkspaceRoot(target, platform);
  if (!normalizedTarget) return false;

  return roots.some((root) => {
    const base = normalizeWorkspaceRoot(root, platform);
    if (!base) return false;
    if (mode === 'write') return normalizedTarget === base;
    return normalizedTarget === base || normalizedTarget.startsWith(`${base}/`);
  });
}
