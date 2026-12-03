import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { isWithinGrant, pathsMatch } from '../files/workspace-rules.ts';
import { SkillError } from '../../shared/contracts/skills.ts';
import {
  MAX_SKILL_IMPORT_BYTES,
  MAX_SKILL_IMPORT_ENTRIES,
  MAX_SKILL_RESULT_RESOURCES,
} from './limits.ts';
import type { SkillRecord } from './types.ts';

const skillFile = 'SKILL.md';
const resourceDirectories = ['references', 'scripts', 'assets'];
const maxDepth = 32;
type Manifest = Map<string, { digest: string; executable: boolean } | null>;
type Validation = (signal: AbortSignal) => Promise<boolean>;
type Copy = {
  name: string;
  directory: string;
  manifest: Manifest;
  isCurrent: Validation;
  active: boolean;
};

export interface SkillResourceVersion {
  directory: string;
  resources: { references: string[]; scripts: string[]; assets: string[] };
}

export type SkillResources = ReturnType<typeof createSkillResources>;

export function officialSkillArchive(skill: Pick<SkillRecord, 'directory' | 'source'>) {
  return skill.source === 'official'
    ? /^(.*?[\\/][^\\/]+\.asar)[\\/]/i.exec(skill.directory)?.[1]
    : undefined;
}

export function createSkillResources(options: {
  directory: string;
  hasUnsettledCommands: (runId: string) => Promise<boolean>;
}) {
  const reservedRoot = resolve(options.directory);
  const runs = new Map<string, Set<Copy>>();
  const isProtected = (path: string) => isAbsolute(path) && isWithinGrant(reservedRoot, path);
  const overlapsProtected = (path: string) =>
    isAbsolute(path) && (isProtected(path) || isWithinGrant(path, reservedRoot));
  const runDirectory = (runId: string) => join(reservedRoot, encodeRunId(runId));

  async function isValid(copy: Copy, signal: AbortSignal) {
    try {
      signal.throwIfAborted();
      if (!(await copy.isCurrent(signal))) return false;
      const manifest = await inspectTree(copy.directory, signal);
      const valid = sameManifest(copy.manifest, manifest) && (await copy.isCurrent(signal));
      signal.throwIfAborted();
      return valid;
    } catch {
      return false;
    }
  }

  async function readableRoot(runId: string, path: string, signal: AbortSignal) {
    if (!isProtected(path)) return undefined;
    const state = runs.get(runId);
    const copy =
      state && [...state].find((item) => item.active && isWithinGrant(item.directory, path));
    if (!copy || !(await isValid(copy, signal))) return undefined;
    const actual = await realpath(path).catch(() => undefined);
    if (!actual || !pathsMatch(actual, path) || runs.get(runId) !== state || signal.aborted)
      return undefined;
    return copy.directory;
  }

  async function removeRun(runId: string) {
    if (runs.has(runId)) return;
    const directory = runDirectory(runId);
    if (!(await lstat(directory).catch(() => null))?.isDirectory()) return;
    if (await options.hasUnsettledCommands(runId)) return;
    if (!pathsMatch(await realpath(directory), directory) || runs.has(runId)) return;
    await rm(directory, { recursive: true, force: true });
  }

  async function cleanup() {
    if (!(await lstat(reservedRoot).catch(() => null))?.isDirectory()) return;
    await assertDirectory(reservedRoot);
    for (const entry of await readdir(reservedRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('run-')) continue;
      const runId = Buffer.from(entry.name.slice(4), 'base64url').toString('utf8');
      if (runId && encodeRunId(runId) === entry.name) {
        // A locked directory can be retried on the next sweep without blocking other runs.
        await removeRun(runId).catch(() => {});
      }
    }
  }

  return {
    reservedRoot,
    isProtected,
    overlapsProtected,
    readableRoot,
    async resolveCommandReadRoot(runId: string, path: string, signal: AbortSignal) {
      const root = await readableRoot(runId, path, signal);
      return root && pathsMatch(root, path) ? root : undefined;
    },
    async activeVersion(runId: string, name: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const state = runs.get(runId);
      const copy = state && [...state].find((item) => item.active && item.name === name);
      if (!copy) return undefined;
      const valid = await isValid(copy, signal);
      signal.throwIfAborted();
      if (!valid || runs.get(runId) !== state)
        throw new SkillError('skill-stale', '本轮已加载的技能资源不可用，请重新发起请求');
      return resourceVersion(copy.directory, copy.manifest);
    },
    async prepare(input: {
      runId: string;
      skill: Pick<SkillRecord, 'name' | 'directory' | 'source'>;
      expectedBodyBytes: Buffer;
      signal: AbortSignal;
      isCurrent: Validation;
      workspaceRoots: readonly string[];
    }) {
      const { signal, skill, runId, isCurrent } = input;
      if (input.workspaceRoots.length === 0 || input.workspaceRoots.some(overlapsProtected))
        return undefined;
      let state = runs.get(runId);
      if (!state) {
        state = new Set();
        runs.set(runId, state);
      }
      const parent = runDirectory(runId);
      const temporary = join(parent, `.preparing-${randomUUID()}`);
      const directory = join(parent, randomUUID());
      let createdTemporary = false;
      let moved = false;
      let published = false;
      try {
        signal.throwIfAborted();
        if (!(await isCurrent(signal))) return undefined;
        await mkdir(reservedRoot, { recursive: true, mode: 0o700 });
        await assertDirectory(reservedRoot);
        await mkdir(parent, { recursive: true, mode: 0o700 });
        await assertDirectory(parent);
        await mkdir(temporary, { mode: 0o700 });
        createdTemporary = true;
        const source = await realpath(skill.directory);
        if (!pathsMatch(source, skill.directory) || overlapsProtected(source)) return undefined;
        const asar = Boolean(officialSkillArchive(skill));
        const manifest = await inspectTree(source, signal, {
          selected: true,
          asar,
          copyTo: temporary,
        });
        if (manifest.get(skillFile)?.digest !== digest(input.expectedBodyBytes)) return undefined;
        const checked = await inspectTree(source, signal, { selected: true, asar });
        const copied = await inspectTree(temporary, signal);
        if (!sameManifest(manifest, checked) || !sameManifest(manifest, copied)) return undefined;
        if (!(await isCurrent(signal)) || runs.get(runId) !== state) return undefined;
        signal.throwIfAborted();
        await rename(temporary, directory);
        moved = true;
        if (runs.get(runId) !== state || signal.aborted) return undefined;
        state.add({ name: skill.name, directory, manifest, isCurrent, active: false });
        published = true;
        return resourceVersion(directory, manifest);
      } catch {
        if (signal.aborted) throw signal.reason;
        return undefined;
      } finally {
        if (!published) {
          const abandoned = moved ? directory : createdTemporary ? temporary : undefined;
          if (abandoned)
            await assertDirectory(abandoned)
              .then(() => rm(abandoned, { recursive: true, force: true }))
              .catch(() => {});
        }
      }
    },
    async activate(runId: string, directory: string, signal = new AbortController().signal) {
      const state = runs.get(runId);
      const copy = state && [...state].find((item) => pathsMatch(item.directory, directory));
      if (
        !state ||
        !copy ||
        !(await isValid(copy, signal)) ||
        runs.get(runId) !== state ||
        signal.aborted ||
        [...state].some((item) => item !== copy && item.active && item.name === copy.name)
      )
        return false;
      copy.active = true;
      return true;
    },
    async release(runId: string) {
      runs.delete(runId);
      if (!(await lstat(reservedRoot).catch(() => null))?.isDirectory()) return;
      await assertDirectory(reservedRoot);
      await removeRun(runId);
    },
    cleanup,
  };
}

function encodeRunId(runId: string) {
  return `run-${Buffer.from(runId).toString('base64url')}`;
}

function digest(data: Buffer) {
  return createHash('sha256').update(data).digest('hex');
}

function resourceVersion(directory: string, manifest: Manifest): SkillResourceVersion {
  const files = [...manifest].flatMap(([path, entry]) => (entry ? [path] : []));
  const names = (folder: string) =>
    files
      .filter((path) => dirname(path) === folder && !basename(path).startsWith('.'))
      .map((path) => basename(path))
      .sort()
      .slice(0, MAX_SKILL_RESULT_RESOURCES);
  return {
    directory,
    resources: {
      references: names('references'),
      scripts: names('scripts'),
      assets: names('assets'),
    },
  };
}

function sameManifest(expected: Manifest, actual: Manifest) {
  return (
    expected.size === actual.size &&
    [...expected].every(([path, entry]) => {
      const found = actual.get(path);
      return entry === null
        ? found === null
        : found?.digest === entry.digest && found.executable === entry.executable;
    })
  );
}

function sameVersion(before: Stats, after: Stats, asar = false) {
  return (
    // Electron returns a freshly generated inode on every stat of an archive entry.
    (asar || (before.dev === after.dev && before.ino === after.ino)) &&
    before.mode === after.mode &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  );
}

async function assertDirectory(path: string, asar = false) {
  const info = await lstat(path);
  if (!info.isDirectory() || (!asar && !pathsMatch(await realpath(path), path)))
    throw new Error('Skill resources directory changed');
  return info;
}

async function readStableFile(path: string, before: Stats, signal: AbortSignal, asar: boolean) {
  if (!before.isFile() || before.nlink > 1 || (!asar && !pathsMatch(await realpath(path), path)))
    throw new Error('Invalid skill resource file');
  let bytes: Buffer;
  if (asar) {
    bytes = await readFile(path, { signal });
  } else {
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const opened = await file.stat();
      if (!opened.isFile() || opened.nlink > 1 || !sameVersion(before, opened))
        throw new Error('Skill resource replaced');
      const buffer = Buffer.alloc(before.size + 1);
      let length = 0;
      while (length < buffer.length) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      bytes = buffer.subarray(0, length);
    } finally {
      await file.close();
    }
  }
  const after = await lstat(path);
  if (
    !after.isFile() ||
    after.nlink > 1 ||
    !sameVersion(before, after, asar) ||
    bytes.length !== before.size
  )
    throw new Error('Skill resource changed during read');
  return bytes;
}

async function inspectTree(
  root: string,
  signal: AbortSignal,
  options: { selected?: boolean; asar?: boolean; copyTo?: string } = {},
): Promise<Manifest> {
  const manifest: Manifest = new Map();
  let bytes = 0;
  const asar = options.asar === true;
  async function visit(folder: string, depth: number) {
    signal.throwIfAborted();
    if (depth > maxDepth) throw new Error('Skill resource tree is too deep');
    const path = join(root, folder);
    const before = await assertDirectory(path, asar);
    const names = await readdir(path);
    for (const name of names) {
      signal.throwIfAborted();
      if (!folder && options.selected && name !== skillFile && !resourceDirectories.includes(name))
        continue;
      if (manifest.size >= MAX_SKILL_IMPORT_ENTRIES) throw new Error('Too many skill resources');
      const key = join(folder, name);
      const from = join(root, key);
      const target = options.copyTo && join(options.copyTo, key);
      const info = await lstat(from);
      if (info.isDirectory()) {
        if (!folder && name === skillFile) throw new Error('Missing skill body');
        manifest.set(key, null);
        if (target) await mkdir(target, { mode: 0o700 });
        await visit(key, depth + 1);
        continue;
      }
      if (!folder && resourceDirectories.includes(name))
        throw new Error('Invalid resource directory');
      bytes += info.size;
      if (bytes > MAX_SKILL_IMPORT_BYTES) throw new Error('Skill resource tree is too large');
      const contents = await readStableFile(from, info, signal, asar);
      const executable =
        process.platform === 'linux' &&
        (info.mode & 0o100) !== 0 &&
        (!options.selected || folder === 'scripts' || folder.startsWith(`scripts${sep}`));
      manifest.set(key, { digest: digest(contents), executable });
      if (target)
        await writeFile(target, contents, { mode: executable ? 0o700 : 0o600, flag: 'wx', signal });
    }
    if (!sameVersion(before, await assertDirectory(path, asar), asar))
      throw new Error('Skill resources directory changed during walk');
  }
  await visit('', 0);
  return manifest;
}
