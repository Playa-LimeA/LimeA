import { createHash, randomUUID } from 'node:crypto';
import { join, isAbsolute } from 'node:path';
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import {
  optionalPacks,
  packChunkSize,
  packVersions,
  type OptionalPack,
  type PackStatus,
  type PackVersion,
} from '../../shared/games/optional-packs.ts';

interface Index {
  parent: string;
  hashes: string[];
}
function missing(e: unknown) {
  return (e as NodeJS.ErrnoException).code === 'ENOENT';
}
async function regular(path: string) {
  const entry = await lstat(path).catch((e) => {
    if (!missing(e)) throw e;
    return undefined;
  });
  if (entry && (!entry.isFile() || entry.nlink !== 1)) throw Error('Not a private resource file');
  return entry?.size ?? 0;
}
async function fingerprint(file: FileHandle) {
  const { dev, ino, size, mtimeNs, ctimeNs } = await file.stat({ bigint: true });
  return [dev, ino, size, mtimeNs, ctimeNs].join('/');
}
async function matches(file: FileHandle, target: PackVersion, signal?: AbortSignal) {
  if ((await file.stat()).size !== target.bytes) return false;
  const hash = createHash('sha256');
  const buf = Buffer.allocUnsafe(packChunkSize);
  for (let pos = 0; pos < target.bytes;) {
    signal?.throwIfAborted();
    const { bytesRead } = await file.read(buf, 0, Math.min(buf.length, target.bytes - pos), pos);
    if (!bytesRead) return false;
    hash.update(buf.subarray(0, bytesRead));
    pos += bytesRead;
  }
  return hash.digest('hex') === target.sha256;
}
export async function writeChunk(file: FileHandle, bytes: Uint8Array, offset: number) {
  for (let n = 0; n < bytes.byteLength;) {
    const { bytesWritten } = await file.write(bytes, n, bytes.byteLength - n, offset + n);
    if (!bytesWritten) throw Error('Short disk write');
    n += bytesWritten;
  }
}

// Indexes are private to the application profile. A selected folder contains only a
// profile-specific child. Neither filenames nor filesystem paths are accepted over IPC.
export class PackLibrary {
  private readonly base: string;
  private readonly profile: string;
  private readonly verified = new Map<string, string>();
  constructor(root: string) {
    this.base = join(root, 'game-resources');
    this.profile = createHash('sha256').update(root).digest('hex').slice(0, 12);
  }
  private meta(key: OptionalPack) {
    return join(this.base, key + '.json');
  }
  private folder(key: OptionalPack, index: Index) {
    return index.parent
      ? join(index.parent, 'LimeA-' + key + '-' + this.profile)
      : join(this.base, key);
  }
  private async index(key: OptionalPack): Promise<Index> {
    const data = await readFile(this.meta(key), 'utf8').catch((e) => {
      if (!missing(e)) throw e;
      return undefined;
    });
    if (data === undefined) return { parent: '', hashes: [] };
    const index: Index = JSON.parse(data);
    if (
      typeof index.parent !== 'string' ||
      (index.parent && !isAbsolute(index.parent)) ||
      !Array.isArray(index.hashes) ||
      index.hashes.length > 2 ||
      index.hashes.some((h) => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h))
    )
      throw Error('Invalid game pack index');
    return index;
  }
  private async save(key: OptionalPack, index: Index) {
    await mkdir(this.base, { recursive: true });
    const path = this.meta(key),
      temp = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify(index), { flag: 'wx', flush: true });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
  }
  private async directory(key: OptionalPack, index: Index, create = false) {
    const folder = this.folder(key, index);
    if (create) {
      if (!index.parent) await mkdir(this.base, { recursive: true });
      await mkdir(folder).catch((e) => {
        if (e.code !== 'EEXIST') throw e;
      });
    }
    const d = await lstat(folder).catch((e) => {
      if (!missing(e)) throw e;
      return undefined;
    });
    if (d && !d.isDirectory()) throw Error('Invalid resource directory');
    return folder;
  }
  private version(key: OptionalPack, hash: string) {
    const target = packVersions[key].find((v) => v.sha256 === hash);
    if (!target) throw Error('Unknown game resource version');
    return target;
  }
  async status(key: OptionalPack): Promise<PackStatus> {
    const index = await this.index(key),
      directory = await this.directory(key, index);
    const target = optionalPacks[key];
    const size = await regular(join(directory, target.sha256 + '.part'));
    const installed = index.hashes
      .map((h) => this.version(key, h))
      .map(({ bytes, sha256 }) => ({ bytes, sha256 }));
    return { directory, installed, partial: size <= target.bytes ? size : 0 };
  }
  async choose(key: OptionalPack, choose: () => Promise<string | undefined>) {
    const current = await this.status(key);
    if (current.installed.length || current.partial) throw Error('Pack already stored');
    const parent = await choose();
    if (!parent) return;
    const index = { parent: await realpath(parent), hashes: [] };
    await this.directory(key, index, true);
    await this.save(key, index);
  }
  async discard(key: OptionalPack) {
    const dir = await this.directory(key, await this.index(key));
    await rm(join(dir, optionalPacks[key].sha256 + '.part'), { force: true });
  }
  async remove(key: OptionalPack) {
    const index = await this.index(key);
    const dir = await this.directory(key, index);
    for (const { sha256 } of packVersions[key]) {
      for (const suffix of ['.part', '.import', '.pack']) {
        const path = join(dir, sha256 + suffix);
        await rm(path, { force: true });
        this.verified.delete(path);
      }
    }
    await this.save(key, { ...index, hashes: [] });
  }
  async staging(key: OptionalPack, hash: string, local = false) {
    const target = this.version(key, hash);
    const index = await this.index(key),
      folder = await this.directory(key, index, true);
    const path = join(folder, hash + (local ? '.import' : '.part'));
    const size = await regular(path);
    const resume = size > 0 && size <= target.bytes;
    if (!resume) await rm(path, { force: true });
    const file = await open(path, resume ? 'r+' : 'wx+');
    return { file, target, offset: resume ? size : 0 };
  }
  // Publish only an exact release. Failures before index replacement leave the old
  // version usable. Keep a previous distinct release for offline rollback.
  async commit(key: OptionalPack, hash: string, local: boolean, signal?: AbortSignal) {
    const target = this.version(key, hash);
    const index = await this.index(key),
      dir = await this.directory(key, index);
    const src = join(dir, hash + (local ? '.import' : '.part')),
      dest = join(dir, hash + '.pack');
    if ((await regular(src)) !== target.bytes) throw Error('Incomplete resource');
    const file = await open(src, 'r');
    let valid: boolean;
    try {
      const before = await fingerprint(file);
      valid = (await matches(file, target, signal)) && before === (await fingerprint(file));
    } finally {
      await file.close();
    }
    signal?.throwIfAborted();
    if (!valid) {
      await rm(src, { force: true });
      throw Error('Incorrect game resource hash');
    }
    await rename(src, dest);
    this.verified.delete(dest);
    const hashes = [hash, ...index.hashes.filter((h) => h !== hash)].slice(0, 2);
    await this.save(key, { ...index, hashes });
    for (const previous of index.hashes.filter((h) => !hashes.includes(h))) {
      await rm(join(dir, previous + '.pack'), { force: true }).catch(() => {});
    }
    if (local) await this.discard(key).catch(() => {});
  }
  private async access(key: OptionalPack, hash: string, start?: number, length?: number) {
    const index = await this.index(key),
      target = this.version(key, hash);
    if (!index.hashes.includes(hash)) throw Error('Not installed');
    const path = join(await this.directory(key, index), hash + '.pack');
    if ((await regular(path)) !== target.bytes) throw Error('Damaged resource file');
    const file = await open(path, 'r');
    try {
      const stamp = await fingerprint(file);
      if (start === undefined || this.verified.get(path) !== stamp) {
        if (!(await matches(file, target)) || stamp !== (await fingerprint(file)))
          throw Error('Damaged resource data');
        this.verified.set(path, stamp);
      }
      if (start === undefined) return;
      if (!length || length > packChunkSize || start < 0 || start + length > target.bytes)
        throw Error('Invalid resource slice');
      const output = new Uint8Array(length);
      for (let n = 0; n < length;) {
        const { bytesRead } = await file.read(output, n, length - n, start + n);
        if (!bytesRead) throw Error('Truncated resource');
        n += bytesRead;
      }
      if (stamp !== (await fingerprint(file))) throw Error('Resource changed');
      return output.buffer;
    } finally {
      await file.close();
    }
  }
  async verify(key: OptionalPack) {
    const [active] = (await this.index(key)).hashes;
    if (!active) return false;
    try {
      await this.access(key, active);
      return true;
    } catch {
      return false;
    }
  }
  async read(key: OptionalPack, hash: string, start: number, length: number) {
    const bytes = await this.access(key, hash, start, length);
    if (!bytes) throw Error('Missing resource');
    return bytes;
  }
  async upload(key: OptionalPack, hash: string, offset: number, bytes: ArrayBuffer) {
    const { file, target, offset: cursor } = await this.staging(key, hash, true);
    const end = offset + bytes.byteLength;
    try {
      if ((offset && offset !== cursor) || end > target.bytes)
        throw Error('Incorrect import offset');
      if (!offset) await file.truncate(0);
      await writeChunk(file, new Uint8Array(bytes), offset);
      if (end === target.bytes) await file.sync();
    } finally {
      await file.close();
    }
    if (end === target.bytes) await this.commit(key, hash, true);
    return end === target.bytes;
  }
}
