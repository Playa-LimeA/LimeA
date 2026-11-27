import { createHash } from 'node:crypto';
import { readBoundedArchive, safeArchivePath } from './bounded-archive.ts';
import { ZipFile } from 'yazl';
import sharp from 'sharp';
import { parseDocument } from 'yaml';
import {
  characterManifestSchema,
  characterDeclaredFiles,
  characterImageReferencePaths,
  characterWork,
  type CharacterDocument,
  type CharacterManifest,
  type CharacterRuntime,
  type CharacterSummary,
} from '../../shared/contracts/character-library.ts';
import { parseWorldbook } from '../../application/characters/worldbook.ts';

export const CHARACTER_CARD_MAX_BYTES = 32 * 1024 * 1024;
const MAX_EXPANDED = 64 * 1024 * 1024;
export const CHARACTER_CARD_MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 256;
export function safeCharacterPath(path: string): string {
  return safeArchivePath(path, '角色卡');
}
export async function readCharacterArchive(bytes: Uint8Array): Promise<Map<string, Buffer>> {
  return readBoundedArchive(bytes, {
    label: '角色卡',
    maxBytes: CHARACTER_CARD_MAX_BYTES,
    maxExpanded: MAX_EXPANDED,
    maxFile: CHARACTER_CARD_MAX_FILE_BYTES,
    maxEntries: MAX_ENTRIES,
  });
}
export async function writeCharacterArchive(files: Map<string, Buffer>): Promise<Buffer> {
  if (files.size > MAX_ENTRIES) throw new Error('角色卡文件数量超限');
  let expanded = 0;
  for (const bytes of files.values()) {
    if (bytes.length > CHARACTER_CARD_MAX_FILE_BYTES) throw new Error('角色卡单个文件大小超限');
    expanded += bytes.length;
  }
  if (expanded > MAX_EXPANDED) throw new Error('角色卡解压后总大小超限');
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
export function readCharacterManifest(files: ReadonlyMap<string, Buffer>): CharacterManifest {
  const rawManifest = files.get('character.json');
  if (!rawManifest) throw new Error('角色卡根目录缺少 character.json');
  const manifestText = readCharacterText(rawManifest, 'character.json');
  const parsedManifest: unknown = JSON.parse(manifestText);
  // Reuse the existing syntax parser to reject duplicate keys, including escaped spellings.
  const uniqueDocument = parseDocument(manifestText, { uniqueKeys: true, schema: 'json' });
  if (uniqueDocument.errors.length) throw new Error('character.json 包含重复或无效的字段');
  return characterManifestSchema.parse(parsedManifest);
}
export async function inspectCharacterFiles(
  files: Map<string, Buffer>,
  revision = 1,
): Promise<{
  manifest: CharacterManifest;
  runtime: CharacterRuntime;
  summary: CharacterSummary;
  texts: Record<string, string>;
  referenceImages: CharacterDocument['referenceImages'];
}> {
  const manifest = readCharacterManifest(files);
  const referencePaths = characterImageReferencePaths(manifest);
  const runtime: CharacterRuntime = {
    worldbook: [],
    imageReferencePaths: referencePaths,
    ...(manifest.prompts || manifest.files.some((file) => file.role === 'fixed')
      ? { fixedPrompts: [] }
      : {}),
  };
  const texts = Object.create(null) as Record<string, string>;
  const roles = new Set<string>();
  const paths = new Set<string>();
  const referencePreviews = new Map<string, CharacterDocument['referenceImages'][number]>();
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
      if (referencePaths.includes(file.path)) {
        const preview = await image
          .rotate()
          .resize(160, 160, { fit: 'inside', withoutEnlargement: true })
          .webp()
          .toBuffer();
        referencePreviews.set(file.path, {
          path: file.path,
          name: file.description || file.path.split('/').at(-1)!,
          preview: `data:image/webp;base64,${preview.toString('base64')}`,
        });
      }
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
    referenceImages: referencePaths.map((path) => referencePreviews.get(path)!),
    summary: {
      characterId: `card:${createHash('sha256').update(manifest.id).digest('hex').slice(0, 32)}`,
      revision,
      name: manifest.name,
      description: manifest.description,
      version: manifest.version,
      ...(characterWork(manifest) ? { work: characterWork(manifest)! } : {}),
      avatar,
      cover,
      builtin: false,
    },
  };
}
