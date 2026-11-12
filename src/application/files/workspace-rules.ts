import { isAbsolute, relative } from 'node:path';

// 授权范围沿用两种分隔符的上跳检查；工作区路径自身按本机分隔符解析。
export function isWithinGrant(root: string, path: string) {
  const child = relative(root, path);
  return (
    child === '' ||
    (!isAbsolute(child) && child !== '..' && !child.startsWith('..\\') && !child.startsWith('../'))
  );
}

/** 路径等值判断：Windows 不区分大小写，其余平台按字节比较。 */
export function pathsMatch(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
