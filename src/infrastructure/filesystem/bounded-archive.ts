import { crc32 } from 'node:zlib';
import { fromBuffer, type Entry } from 'yauzl';

export interface ArchiveLimits {
  label: string;
  maxBytes: number;
  maxExpanded: number;
  maxFile: number;
  maxEntries: number;
}
export function safeArchivePath(path: string, label = '压缩包'): string {
  if (
    path !== path.normalize('NFC') ||
    path.length > 240 ||
    path.includes('\\') ||
    /[<>"|?*]/.test(path) ||
    [...path].some((c) => c.charCodeAt(0) < 32 || c === ':') ||
    path.startsWith('/') ||
    path
      .split('/')
      .some(
        (p) =>
          !p ||
          p === '.' ||
          p === '..' ||
          /[ .]$/.test(p) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
      )
  )
    throw new Error(`${label}路径无效：${path}`);
  return path;
}
export async function readBoundedArchive(
  bytes: Uint8Array,
  limits: ArchiveLimits,
): Promise<Map<string, Buffer>> {
  const { label, maxBytes, maxExpanded, maxFile, maxEntries } = limits;
  if (bytes.byteLength > maxBytes) throw new Error(`${label}文件超过大小限制`);
  return new Promise((resolve, reject) => {
    fromBuffer(
      Buffer.from(bytes),
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, zip) => {
        if (error || !zip) {
          reject(error ?? new Error(`${label}容器无效`));
          return;
        }
        const files = new Map<string, Buffer>();
        const paths = new Set<string>();
        let expanded = 0;
        let count = 0;
        const fail = (cause: unknown) => {
          zip.close();
          reject(cause);
        };
        zip.on('error', fail);
        zip.on('end', () => resolve(files));
        zip.on('entry', (entry: Entry) => {
          void (async () => {
            if (++count > maxEntries) throw new Error(`${label}文件数量超过限制`);
            const directory = entry.fileName.endsWith('/');
            const name = safeArchivePath(
              directory ? entry.fileName.slice(0, -1) : entry.fileName,
              label,
            );
            const key = name.toLocaleLowerCase('en-US');
            if (paths.has(key)) throw new Error(`${label}路径重复：${name}`);
            paths.add(key);
            const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
            if (
              (mode && mode !== 0x8000 && mode !== 0x4000) ||
              entry.generalPurposeBitFlag & 1 ||
              ![0, 8].includes(entry.compressionMethod)
            )
              throw new Error(`${label}包含不支持的文件类型或加密内容`);
            if (directory) {
              zip.readEntry();
              return;
            }
            if (entry.uncompressedSize > maxFile || expanded + entry.uncompressedSize > maxExpanded)
              throw new Error(`${label}解压大小超过限制`);
            const stream = await new Promise<import('node:stream').Readable>((res, rej) =>
              zip.openReadStream(entry, (err, value) => (err || !value ? rej(err) : res(value))),
            );
            const chunks: Buffer[] = [];
            let length = 0;
            for await (const raw of stream) {
              const chunk = Buffer.from(raw as Uint8Array);
              length += chunk.length;
              expanded += chunk.length;
              if (length > maxFile || expanded > maxExpanded) {
                stream.destroy();
                throw new Error(`${label}解压大小超过限制`);
              }
              chunks.push(chunk);
            }
            const content = Buffer.concat(chunks);
            if (crc32(content) !== entry.crc32) throw new Error(`${label}文件校验失败：${name}`);
            files.set(name, content);
            zip.readEntry();
          })().catch(fail);
        });
        zip.readEntry();
      },
    );
  });
}
