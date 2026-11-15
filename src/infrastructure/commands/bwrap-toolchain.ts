import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { posix } from 'node:path';

// 从 PATH 推导工作区外工具链的只读挂载，规则见 docs/commands/sandbox-linux-design.md §4.1：
// 已知布局优先挂完整安装前缀；未识别时只挂该目录本身，不按 bin 目录名向上扩大。

export interface ToolchainFs {
  realpath(path: string): Promise<string | null>;
  kind(path: string): Promise<'file' | 'directory' | 'symlink' | null>;
  list(path: string): Promise<string[]>;
  read(path: string): Promise<string | null>;
}

export const nodeToolchainFs: ToolchainFs = {
  realpath: (path) => realpath(path).catch(() => null),
  async kind(path) {
    const info = await lstat(path).catch(() => null);
    if (!info) return null;
    if (info.isSymbolicLink()) return 'symlink';
    return info.isDirectory() ? 'directory' : 'file';
  },
  list: (path) => readdir(path).catch(() => []),
  read: (path) => readFile(path, 'utf8').catch(() => null),
};

const LIST_LIMIT = 256;
const within = (parent: string, child: string) =>
  child === parent || child.startsWith(parent === '/' ? '/' : parent + '/');

export interface ToolchainInput {
  path: readonly string[];
  home: string;
  workspace: string;
  environment: Readonly<Record<string, string | undefined>>;
  systemDirectories: readonly string[];
  /** 不作为工具链挂载、也不扫描的位置，如 WSL 中的 Windows 盘（见 windowsDriveMounts）。 */
  excluded?: readonly string[];
}

export async function toolchainMounts(input: ToolchainInput, fs: ToolchainFs = nodeToolchainFs) {
  const env = (name: string, fallback: string) => input.environment[name] || fallback;
  const roots = {
    nvm: env('NVM_DIR', posix.join(input.home, '.nvm')),
    fnm: env('FNM_DIR', posix.join(input.home, '.local/share/fnm')),
    volta: env('VOLTA_HOME', posix.join(input.home, '.volta')),
    pyenv: env('PYENV_ROOT', posix.join(input.home, '.pyenv')),
    cargo: env('CARGO_HOME', posix.join(input.home, '.cargo')),
    rustup: env('RUSTUP_HOME', posix.join(input.home, '.rustup')),
  };
  const mounts = new Set<string>();
  const excluded = (path: string) => (input.excluded ?? []).some((dir) => within(dir, path));
  const covered = (path: string) =>
    input.systemDirectories.some((dir) => within(dir, path)) ||
    within(input.workspace, path) ||
    excluded(path);
  const add = (path: string) => {
    // 不挂家目录本身或其上层；系统目录与工作区本来已在挂载表中。
    if (within(path, input.home) || covered(path)) return false;
    mounts.add(path);
    return true;
  };
  const isDir = async (path: string) => (await fs.kind(path)) === 'directory';
  /** 已知布局：返回需要挂载的目录；未识别返回 null。 */
  const layout = async (dir: string): Promise<string[] | null> => {
    const prefix = posix.basename(dir) === 'bin' ? posix.dirname(dir) : null;
    const under = (root: string, pattern: RegExp) =>
      within(root, dir) && pattern.test(posix.relative(root, dir));
    if (prefix && under(roots.nvm, /^versions\/node\/[^/]+\/bin$/)) return [prefix];
    if (prefix && under(roots.fnm, /^node-versions\/[^/]+\/installation\/bin$/)) return [prefix];
    if (within(roots.volta, dir)) return [roots.volta];
    if (within(roots.pyenv, dir)) return [roots.pyenv];
    if (dir === posix.join(roots.cargo, 'bin'))
      return [roots.cargo, ...((await isDir(roots.rustup)) ? [roots.rustup] : [])];
    if (prefix) {
      const config = await fs.read(posix.join(prefix, 'pyvenv.cfg'));
      if (config !== null) {
        const home = /^\s*home\s*=\s*(.+?)\s*$/m.exec(config)?.[1];
        const base = home ? await fs.realpath(home) : null;
        const extra = base ? ((await layout(base)) ?? [base]) : [];
        return [prefix, ...extra];
      }
      if (
        (await fs.kind(posix.join(prefix, 'bin/go'))) === 'file' &&
        (await isDir(posix.join(prefix, 'pkg/tool')))
      )
        return [prefix];
    }
    return null;
  };
  for (const entry of input.path) {
    if (!posix.isAbsolute(entry) || excluded(entry)) continue;
    const dir = await fs.realpath(entry);
    if (!dir || covered(dir) || !(await isDir(dir))) continue;
    const known = await layout(dir);
    if (known) {
      known.forEach(add);
      continue;
    }
    if (!add(dir)) continue;
    // 未识别目录里的符号链接可能指向别处的安装；目标命中已知布局时挂其前缀，否则只挂目标文件本身。
    for (const name of (await fs.list(dir)).slice(0, LIST_LIMIT)) {
      const link = posix.join(dir, name);
      if ((await fs.kind(link)) !== 'symlink') continue;
      const target = await fs.realpath(link);
      if (!target || within(dir, target) || covered(target)) continue;
      const targetLayout = await layout(posix.dirname(target));
      if (targetLayout) targetLayout.forEach(add);
      else add(target);
    }
  }
  return [...mounts];
}

/**
 * 系统目录在宿主上的实际形态：不存在的跳过。`linkable` 中的顶层目录若是符号链接（如 /bin → usr/bin）
 * 在沙箱内照样建链接；其余条目（如 /etc/resolv.conf → /run/...）按目标内容只读挂载，避免链接悬空。
 */
export async function systemEntries(paths: readonly string[], linkable: readonly string[]) {
  const entries: { path: string; symlink?: string }[] = [];
  for (const path of paths) {
    const info = await lstat(path).catch(() => null);
    if (!info || !(await stat(path).catch(() => null))) continue;
    if (info.isSymbolicLink() && linkable.includes(path))
      entries.push({ path, symlink: await readlink(path) });
    else entries.push({ path });
  }
  return entries;
}

/**
 * WSL 挂载的 Windows 盘（drvfs/9p）。WSL 默认把 Windows 的 PATH 追加进来，这些目录不是 Linux 工具链，
 * 挂进受限沙箱会免审批开放 Windows 侧目录；扫描它们也很慢。需要时照常走目录审批。
 */
export async function windowsDriveMounts(mounts = '/proc/mounts'): Promise<string[]> {
  const text = await readFile(mounts, 'utf8').catch(() => '');
  return (
    text
      .split('\n')
      .map((line) => line.split(' '))
      .filter((fields) => fields[2] === '9p' || fields[2] === 'drvfs')
      // /proc/mounts 把挂载点中的空格转义为 \040。
      .map((fields) => fields[1]!.replaceAll('\\040', ' '))
      .filter((path) => path.startsWith('/') && path !== '/')
  );
}
