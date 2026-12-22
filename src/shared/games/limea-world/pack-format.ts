// 文件头仅用于已校验的资源，不能由包自己决定摘要、脚本权限或兼容版本。
export const packMagic = 'LIMEAW01';
export const headerSize = packMagic.length + 4;
export type PackIdentity = { bytes: number; sha256: string };

const mediaTypes = new Map([
  ['mp4', 'video/mp4'],
  ['m4a', 'audio/mp4'],
  ['svg', 'image/svg+xml'],
  ['webp', 'image/webp'],
  ['jpg', 'image/jpeg'],
  ['png', 'image/png'],
]);

export function packHeader(files: [string, number][]) {
  const manifest = new TextEncoder().encode(JSON.stringify(files));
  const bytes = new Uint8Array(headerSize + manifest.byteLength);
  bytes.set(new TextEncoder().encode(packMagic));
  new DataView(bytes.buffer).setUint32(packMagic.length, manifest.byteLength, true);
  bytes.set(manifest, headerSize);
  return bytes;
}

export async function openPack(source: Blob, expected: PackIdentity) {
  if (source.size !== expected.bytes || source.size < headerSize)
    throw new Error('Incorrect pack size');
  // 只读一次用户选择的文件。校验后，解析与保存都使用这一份快照。
  const buffer = await source.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  const hex = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
  if (hex !== expected.sha256) throw new Error('Incorrect pack hash');
  const text = new TextDecoder('utf-8', { fatal: true });
  if (text.decode(new Uint8Array(buffer, 0, packMagic.length)) !== packMagic)
    throw new Error('Incorrect pack format');
  const length = new DataView(buffer).getUint32(packMagic.length, true);
  const directory: unknown = JSON.parse(text.decode(new Uint8Array(buffer, headerSize, length)));
  if (!Array.isArray(directory)) throw new Error('Invalid pack directory');
  let offset = headerSize + length;
  const data = new Blob([buffer]);
  const files = new Map<string, Blob>();
  for (const row of directory) {
    if (!Array.isArray(row) || row.length !== 2) throw new Error('Invalid pack entry');
    const [path, size] = row;
    if (
      typeof path !== 'string' ||
      !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:[a-z]+|mp4|m4a)$/.test(path) ||
      files.has(path) ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > buffer.byteLength - offset
    ) {
      throw new Error('Invalid pack entry');
    }
    const type = mediaTypes.get(path.slice(path.lastIndexOf('.') + 1)) ?? '';
    files.set(path, data.slice(offset, offset + size, type));
    offset += size;
  }
  if (offset !== buffer.byteLength) throw new Error('Missing pack entries');
  return { data, files };
}
