import { open, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { LRUCache } from 'lru-cache';
import {
  BLANK_CHARACTER_ID,
  CHARACTER_IMAGE_REFERENCE_EXTENSION,
  CHARACTER_IMAGE_REFERENCE_LIMIT,
  characterImageReferencePaths,
  characterLibraryRequestSchema,
  characterImageInputSchema,
  type CharacterImageInput,
  type CharacterDocument,
  type CharacterLibraryRequest,
  type CharacterLibraryResults,
  type CharacterManifest,
  type CharacterReference,
} from '../../shared/contracts/character-library.ts';
import type {
  CharacterLibraryStore,
  StoredCharacterRevision,
} from '../../application/ports/character-library-store.ts';
import type { CharacterSettingsView } from '../../shared/contracts/characters.ts';
import {
  CHARACTER_CARD_MAX_BYTES,
  CHARACTER_CARD_MAX_FILE_BYTES,
  inspectCharacterFiles,
  readCharacterArchive,
  readCharacterManifest,
  safeCharacterPath,
  writeCharacterArchive,
} from '../../infrastructure/filesystem/character-card.ts';

export function createCharacterLibraryService(options: {
  store: CharacterLibraryStore;
  legacy: () => Promise<CharacterSettingsView>;
  onDeleted?: (characterId: string) => void;
  onChanged?: (characterId: string) => void;
}) {
  const legacyReferencePaths = new LRUCache<string, string[], CharacterReference>({
    max: 64,
    async fetchMethod(_key, _previous, { context }) {
      const stored = await options.store.getCharacterRevision(context);
      if (!stored) return [];
      if (stored.runtime.imageReferencePaths) return stored.runtime.imageReferencePaths;
      const files = await readCharacterArchive(stored.archive);
      return characterImageReferencePaths(readCharacterManifest(files));
    },
  });
  const readBounded = async (path: string, limit: number) => {
    const file = await open(path, 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit)
        throw new Error(`文件必须小于 ${Math.floor(limit / 1024 / 1024)} MiB`);
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const read = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!read.bytesRead) throw new Error('文件读取不完整');
        offset += read.bytesRead;
      }
      return bytes;
    } finally {
      await file.close();
    }
  };
  const toDocument = (
    stored: StoredCharacterRevision,
    inspected: Awaited<ReturnType<typeof inspectCharacterFiles>>,
  ): CharacterDocument => ({
    ...stored.summary,
    manifest: inspected.manifest,
    texts: inspected.texts,
    entryCount: stored.runtime.worldbook.length,
    referenceImages: inspected.referenceImages,
  });
  const document = async (stored: StoredCharacterRevision) =>
    toDocument(
      stored,
      await inspectCharacterFiles(
        await readCharacterArchive(stored.archive),
        stored.summary.revision,
      ),
    );
  const get = async (characterId: string) => {
    const stored = await options.store.getCharacterRevision({ characterId });
    if (!stored) throw new Error('角色不存在');
    return stored;
  };
  const getEditable = async (input: { characterId: string; expectedRevision: number }) => {
    const current = await get(input.characterId);
    if (current.summary.builtin) throw new Error('内置角色不可编辑');
    if (current.summary.revision !== input.expectedRevision)
      throw new Error('角色版本已变化，请重新加载');
    return current;
  };
  const saveRevision = async (
    current: StoredCharacterRevision,
    files: Map<string, Buffer>,
    manifest: CharacterManifest,
  ) => {
    files.set('character.json', Buffer.from(JSON.stringify(manifest, null, 2)));
    const expectedRevision = current.summary.revision;
    const next = await inspectCharacterFiles(files, expectedRevision + 1);
    const stored = {
      summary: { ...next.summary, characterId: current.summary.characterId },
      runtime: next.runtime,
      archive: await writeCharacterArchive(files),
    };
    await options.store.saveCharacterRevision({ ...stored, expectedRevision });
    options.onChanged?.(stored.summary.characterId);
    return toDocument(stored, next);
  };
  const importBytes = async (bytes: Uint8Array, mustBeNew = false) => {
    const files = await readCharacterArchive(bytes);
    const inspected = await inspectCharacterFiles(files);
    const current = await options.store.getCharacterRevision({
      characterId: inspected.summary.characterId,
    });
    if (current && mustBeNew) throw new Error('角色已安装，请在角色管理中查看');
    if (current && Buffer.from(current.archive).equals(Buffer.from(bytes)))
      return document(current);
    const revision = (current?.summary.revision ?? 0) + 1;
    const stored = {
      summary: { ...inspected.summary, revision },
      runtime: inspected.runtime,
      archive: bytes,
    };
    await options.store.saveCharacterRevision({ ...stored, expectedRevision: revision - 1 });
    options.onChanged?.(stored.summary.characterId);
    return toDocument(stored, inspected);
  };
  return {
    async initialize() {
      if ((await options.store.listCharacters()).length) return;
      const legacy = await options.legacy();
      const seed = async (
        characterId: string,
        name: string,
        prompts: { soul?: string; voiceExamples?: string },
        builtin: boolean,
        avatar: StoredCharacterRevision['summary']['avatar'],
      ): Promise<StoredCharacterRevision> => {
        const files = new Map<string, Buffer>();
        const manifest: CharacterManifest = {
          format: 'limea-character',
          formatVersion: 1,
          id: characterId.replace(':', '.'),
          version: '1.0.0',
          name,
          description:
            characterId === BLANK_CHARACTER_ID
              ? '空白助手，无角色人设与世界书'
              : '从旧版配置保留的自定义角色',
          tags: [],
          files: [],
          extensions: {},
        };
        for (const role of ['soul', 'voiceExamples'] as const) {
          if (!prompts[role]) continue;
          const path = `prompts/${role}.md`;
          files.set(path, Buffer.from(prompts[role]));
          manifest.files.push({ path, role });
        }
        if (avatar?.kind === 'image') {
          files.set('assets/avatar.png', Buffer.from(avatar.dataUrl.split(',')[1]!, 'base64'));
          manifest.files.push({ path: 'assets/avatar.png', role: 'avatar' });
        }
        files.set('character.json', Buffer.from(JSON.stringify(manifest, null, 2)));
        const inspected = await inspectCharacterFiles(files);
        return {
          archive: await writeCharacterArchive(files),
          runtime: inspected.runtime,
          summary: {
            ...inspected.summary,
            characterId: builtin ? characterId : inspected.summary.characterId,
            builtin,
          },
        };
      };
      const seeds = await Promise.all([
        seed(BLANK_CHARACTER_ID, '空白助手', {}, true, null),
        ...(legacy.state.soul || legacy.state.voiceExamples
          ? [seed('legacy.custom', '自定义角色（旧版）', legacy.state, false, legacy.state.avatar)]
          : []),
      ]);
      await options.store.initializeCharacterLibrary(seeds);
    },
    async request<T extends CharacterLibraryRequest>(
      raw: T,
    ): Promise<CharacterLibraryResults[T['type']]> {
      const input = characterLibraryRequestSchema.parse(raw);
      let result: CharacterLibraryResults[keyof CharacterLibraryResults];
      switch (input.type) {
        case 'avatars':
          result = await options.store.getCharacterAvatars(input.references);
          break;
        case 'duplicate': {
          const files = await readCharacterArchive((await get(input.characterId)).archive);
          const { manifest } = await inspectCharacterFiles(files);
          manifest.id = `local.${randomUUID()}`;
          manifest.name = `${manifest.name.slice(0, 70)} 副本`;
          files.set('character.json', Buffer.from(JSON.stringify(manifest, null, 2)));
          result = await importBytes(await writeCharacterArchive(files));
          break;
        }
        case 'create': {
          const manifest: CharacterManifest = {
            format: 'limea-character',
            formatVersion: 1,
            id: `local.${randomUUID()}`,
            version: '1.0.0',
            name: input.name,
            description: '',
            tags: [],
            extensions: {},
            files: [],
            prompts: { fixed: [], worldbooks: [] },
          };
          const files = new Map(
            [...manifest.prompts!.fixed, ...manifest.prompts!.worldbooks].map((path) => [
              path,
              Buffer.from(''),
            ]),
          );
          files.set('character.json', Buffer.from(JSON.stringify(manifest, null, 2)));
          result = await importBytes(await writeCharacterArchive(files));
          break;
        }
        case 'list':
          result = await options.store.listCharacters();
          break;
        case 'get':
          result = await document(await get(input.characterId));
          break;
        case 'binding':
          result = await options.store.getConversationCharacter(input.sessionId);
          break;
        case 'upgrade':
          result = await options.store.upgradeConversationCharacter(input);
          break;
        case 'delete':
          await options.store.deleteCharacter(input.characterId);
          for (const key of legacyReferencePaths.keys())
            if (key.startsWith(`${input.characterId}\0`)) legacyReferencePaths.delete(key);
          options.onDeleted?.(input.characterId);
          options.onChanged?.(input.characterId);
          result = null;
          break;
        case 'remove-reference-image': {
          const current = await getEditable(input);
          const files = await readCharacterArchive(current.archive);
          const { manifest } = await inspectCharacterFiles(files);
          const paths = characterImageReferencePaths(manifest);
          if (!paths.includes(input.path)) throw new Error('生图参考图不存在');
          manifest.extensions[CHARACTER_IMAGE_REFERENCE_EXTENSION] = paths.filter(
            (path) => path !== input.path,
          );
          manifest.files = manifest.files.filter((file) => file.path !== input.path);
          files.delete(input.path);
          result = await saveRevision(current, files, manifest);
          break;
        }
        case 'save': {
          const current = await get(input.characterId);
          if (current.summary.builtin) throw new Error('内置角色不可编辑，请导出后修改为独立角色');
          if (current.summary.revision !== input.expectedRevision)
            throw new Error('角色版本已变化，请重新加载');
          const files = await readCharacterArchive(current.archive);
          const inspected = await inspectCharacterFiles(files);
          const newFiles = input.newFiles ?? [];
          const knownPaths = new Set([...files.keys()].map((path) => path.toLowerCase()));
          for (const file of newFiles) {
            safeCharacterPath(file.path);
            if (knownPaths.has(file.path.toLowerCase()))
              throw new Error(`角色卡文件已存在：${file.path}`);
            if (!Object.hasOwn(input.texts, file.path))
              throw new Error(`新文件缺少内容：${file.path}`);
            knownPaths.add(file.path.toLowerCase());
            if (inspected.manifest.prompts) {
              (file.kind === 'worldbook'
                ? inspected.manifest.prompts.worldbooks
                : inspected.manifest.prompts.fixed
              ).push(file.path);
            } else {
              inspected.manifest.files.push({
                path: file.path,
                role: file.kind === 'worldbook' ? 'worldbook' : 'fixed',
              });
            }
            if (file.kind === 'examples') {
              const existing = inspected.manifest.extensions['limea.dialogueExamples'];
              if (
                existing !== undefined &&
                (!Array.isArray(existing) || existing.some((path) => typeof path !== 'string'))
              )
                throw new Error('对话示例文件声明无效');
              inspected.manifest.extensions['limea.dialogueExamples'] = [
                ...(Array.isArray(existing) ? existing : []),
                file.path,
              ];
            }
            files.set(file.path, Buffer.from(input.texts[file.path]!));
          }
          for (const [path, text] of Object.entries(input.texts)) {
            if (
              !Object.hasOwn(inspected.texts, path) &&
              !newFiles.some((file) => file.path === path)
            )
              throw new Error(`不能修改未声明的文本文件：${path}`);
            if (text !== inspected.texts[path]) files.set(path, Buffer.from(text));
          }
          inspected.manifest.name = input.name;
          inspected.manifest.description = input.description;
          result = await saveRevision(current, files, inspected.manifest);
          break;
        }
      }
      return result as CharacterLibraryResults[T['type']];
    },
    importNewBytes(bytes: Uint8Array) {
      return importBytes(bytes, true);
    },
    async importFile(path: string) {
      return importBytes(await readBounded(path, CHARACTER_CARD_MAX_BYTES));
    },
    async chooseImage(raw: CharacterImageInput, paths: string[]) {
      const input = characterImageInputSchema.parse(raw);
      const current = await getEditable(input);
      const files = await readCharacterArchive(current.archive);
      const { manifest } = await inspectCharacterFiles(files);
      const references = characterImageReferencePaths(manifest);
      if (!paths.length) throw new Error('请选择图片');
      if (
        input.role === 'reference' &&
        references.length + paths.length > CHARACTER_IMAGE_REFERENCE_LIMIT
      )
        throw new Error(`最多可保存 ${CHARACTER_IMAGE_REFERENCE_LIMIT} 张生图参考图`);
      if (input.role !== 'reference' && paths.length !== 1) throw new Error('请选择一张图片');
      for (const path of paths) {
        const extension = extname(path).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.webp'].includes(extension))
          throw new Error('请选择 PNG、JPEG 或 WebP 图片');
        const assetPath = `assets/${input.role}-${randomUUID()}${extension}`;
        files.set(assetPath, await readBounded(path, CHARACTER_CARD_MAX_FILE_BYTES));
        if (input.role === 'reference') {
          manifest.files.push({ path: assetPath, role: 'gallery', description: basename(path) });
          references.push(assetPath);
        } else {
          const existing = manifest.files.find((file) => file.role === input.role);
          if (existing) {
            files.delete(existing.path);
            existing.path = assetPath;
          } else manifest.files.push({ path: assetPath, role: input.role });
        }
      }
      if (input.role === 'reference')
        manifest.extensions[CHARACTER_IMAGE_REFERENCE_EXTENSION] = references;
      return saveRevision(current, files, manifest);
    },
    async getGenerationReference(runId: string): Promise<CharacterReference | null> {
      const snapshot = await options.store.getRunCharacter(runId);
      if (snapshot.characterId === BLANK_CHARACTER_ID) return null;
      const reference = { characterId: snapshot.characterId, revision: snapshot.revision };
      // Older readers kept the archive extension without deriving its reference paths.
      const paths =
        snapshot.imageReferencePaths ??
        (await legacyReferencePaths
          .fetch(`${reference.characterId}\0${reference.revision}`, { context: reference })
          .catch(() => undefined));
      return paths?.length ? reference : null;
    },
    async loadGenerationReferences(reference: CharacterReference, limit: number) {
      const stored = await options.store.getCharacterRevision(reference);
      if (!stored) return [];
      const files = await readCharacterArchive(stored.archive);
      const paths = (
        stored.runtime.imageReferencePaths ??
        characterImageReferencePaths(readCharacterManifest(files))
      ).slice(0, limit);
      const images = paths.map((path) => files.get(path));
      return images.every((image) => image !== undefined) ? images : [];
    },
    async exportFile(characterId: string, path: string) {
      await writeFile(path, (await get(characterId)).archive);
      return true;
    },
  };
}
