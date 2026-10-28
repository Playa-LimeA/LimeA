import { crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { fromBuffer, type Entry } from 'yauzl';
import { ZipFile } from 'yazl';
import sharp from 'sharp';
import { parseDocument } from 'yaml';
import {
  characterManifestSchema,
  characterDeclaredFiles,
  type CharacterManifest,
  type CharacterRuntime,
  type CharacterSummary,
} from '../../shared/contracts/character-library.ts';
import { parseWorldbook } from '../../application/characters/worldbook.ts';

export const CHARACTER_CARD_MAX_BYTES = 32 * 1024 * 1024;
const MAX_EXPANDED = 64 * 1024 * 1024;
const MAX_FILE = 16 * 1024 * 1024;
export function safeCharacterPath(path: string): string {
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
    throw new Error(`角色卡路径无效：${path}`);
  return path;
}
export async function readCharacterArchive(bytes: Uint8Array): Promise<Map<string, Buffer>> {
  if (bytes.byteLength > CHARACTER_CARD_MAX_BYTES) throw new Error('角色卡文件不能超过 32 MiB');
  return new Promise((resolve, reject) => {
    fromBuffer(
      Buffer.from(bytes),
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, zip) => {
        if (error || !zip) {
          reject(error ?? new Error('角色卡容器无效'));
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
            if (++count > 256) throw new Error('角色卡文件数量不能超过 256');
            const directory = entry.fileName.endsWith('/');
            const name = safeCharacterPath(
              directory ? entry.fileName.slice(0, -1) : entry.fileName,
            );
            const key = name.toLocaleLowerCase('en-US');
            if (paths.has(key)) throw new Error(`角色卡路径重复：${name}`);
            paths.add(key);
            const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
            if (
              (mode && mode !== 0x8000 && mode !== 0x4000) ||
              entry.generalPurposeBitFlag & 1 ||
              ![0, 8].includes(entry.compressionMethod)
            )
              throw new Error('角色卡包含不支持的文件类型或加密内容');
            if (directory) {
              zip.readEntry();
              return;
            }
            if (
              entry.uncompressedSize > MAX_FILE ||
              expanded + entry.uncompressedSize > MAX_EXPANDED
            )
              throw new Error('角色卡解压大小超过限制');
            const stream = await new Promise<import('node:stream').Readable>((res, rej) =>
              zip.openReadStream(entry, (err, value) => (err || !value ? rej(err) : res(value))),
            );
            const chunks: Buffer[] = [];
            let length = 0;
            for await (const raw of stream) {
              const chunk = Buffer.from(raw as Uint8Array);
              length += chunk.length;
              expanded += chunk.length;
              if (length > MAX_FILE || expanded > MAX_EXPANDED) {
                stream.destroy();
                throw new Error('角色卡解压大小超过限制');
              }
              chunks.push(chunk);
            }
            const content = Buffer.concat(chunks);
            if (crc32(content) !== entry.crc32) throw new Error(`角色卡文件校验失败：${name}`);
            files.set(name, content);
            zip.readEntry();
          })().catch(fail);
        });
        zip.readEntry();
      },
    );
  });
}
export async function writeCharacterArchive(files: Map<string, Buffer>): Promise<Buffer> {
  const zip = new ZipFile();
  const done = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    zip.on('error', reject);
    zip.outputStream.on('error', reject);
    zip.outputStream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > CHARACTER_CARD_MAX_BYTES) reject(new Error('角色卡文件不能超过 32 MiB'));
      else chunks.push(chunk);
    });
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
  });
  for (const [path, bytes] of files) zip.addBuffer(bytes, safeCharacterPath(path));
  zip.end();
  return done;
}
export function readCharacterText(bytes: Buffer, path: string): string {
  if (bytes.length > 1024 * 1024) throw new Error(`${path}：文本不能超过 1 MiB`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch (cause) {
    throw new Error(`${path}：文本必须使用 UTF-8 编码`, { cause });
  }
}
export async function inspectCharacterFiles(
  files: Map<string, Buffer>,
  revision = 1,
): Promise<{
  manifest: CharacterManifest;
  runtime: CharacterRuntime;
  summary: CharacterSummary;
  texts: Record<string, string>;
}> {
  const rawManifest = files.get('character.json');
  if (!rawManifest) throw new Error('角色卡根目录缺少 character.json');
  const manifestText = readCharacterText(rawManifest, 'character.json');
  const parsedManifest: unknown = JSON.parse(manifestText);
  // Reuse the existing syntax parser to reject duplicate keys, including escaped spellings.
  const uniqueDocument = parseDocument(manifestText, { uniqueKeys: true, schema: 'json' });
  if (uniqueDocument.errors.length) throw new Error('character.json 包含重复或无效的字段');
  const manifest = characterManifestSchema.parse(parsedManifest);
  const runtime: CharacterRuntime = {
    worldbook: [],
    ...(manifest.prompts || manifest.files.some((file) => file.role === 'fixed')
      ? { fixedPrompts: [] }
      : {}),
  };
  const texts = Object.create(null) as Record<string, string>;
  const roles = new Set<string>();
  const paths = new Set<string>();
  let avatar: CharacterSummary['avatar'] = null;
  let cover: string | null = null;
  const declarations = characterDeclaredFiles(manifest);
  for (const file of declarations) {
    safeCharacterPath(file.path);
    if (file.path === 'character.json' || paths.has(file.path.toLowerCase()))
      throw new Error(`角色卡文件声明重复：${file.path}`);
    paths.add(file.path.toLowerCase());
    if (roles.has(file.role) && !['fixed', 'worldbook', 'gallery'].includes(file.role))
      throw new Error(`角色卡用途只能声明一次：${file.role}`);
    roles.add(file.role);
    const bytes = files.get(file.path);
    if (!bytes) throw new Error(`角色卡缺少声明的文件：${file.path}`);
    if (['avatar', 'cover', 'gallery'].includes(file.role)) {
      const image = sharp(bytes, { limitInputPixels: 32 * 1024 * 1024, animated: false });
      const metadata = await image.metadata();
      if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1)
        throw new Error(`${file.path}：只支持静态 PNG、JPEG、WebP 图片`);
      if (file.role === 'avatar')
        avatar = {
          kind: 'image',
          dataUrl: `data:image/png;base64,${(await image.rotate().resize(192, 192, { fit: 'cover' }).png().toBuffer()).toString('base64')}`,
        };
      if (file.role === 'cover')
        cover = `data:image/webp;base64,${(await image.rotate().resize(360, 480, { fit: 'cover' }).webp({ quality: 82 }).toBuffer()).toString('base64')}`;
    } else {
      const text = readCharacterText(bytes, file.path);
      texts[file.path] = text;
      if (file.role === 'fixed') runtime.fixedPrompts!.push(text);
      else if (file.role === 'worldbook')
        runtime.worldbook.push(...parseWorldbook(text, file.path));
      else if (file.role === 'system' || file.role === 'soul' || file.role === 'voiceExamples')
        runtime[file.role] = text;
    }
  }
  if (
    [...files.keys()].some(
      (path) => path !== 'character.json' && !declarations.some((file) => file.path === path),
    )
  )
    throw new Error('角色卡包含未在 character.json 声明的文件');
  if (new Set(runtime.worldbook.map((e) => e.id)).size !== runtime.worldbook.length)
    throw new Error('世界书条目 id 必须在整张角色卡内唯一');
  return {
    manifest,
    runtime,
    texts,
    summary: {
      characterId: `card:${createHash('sha256').update(manifest.id).digest('hex').slice(0, 32)}`,
      revision,
      name: manifest.name,
      description: manifest.description,
      version: manifest.version,
      avatar,
      cover,
      builtin: false,
    },
  };
}
