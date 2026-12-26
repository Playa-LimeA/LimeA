import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  characterDeclaredFiles,
  characterExampleFiles,
} from '../../shared/contracts/character-library.ts';
import {
  CHARACTER_MARKET_COMMUNITY_FILES,
  CHARACTER_MARKET_ROOTS,
  characterMarketCatalogSchema,
  type CharacterMarketSource,
  characterMarketCommunitySchema,
  characterMarketCommentsSchema,
  characterMarketLikesSchema,
  type CharacterMarketLikesInput,
  type CharacterMarketCommentsInput,
  characterMarketInstallSchema,
  type CharacterMarketInstall,
} from '../../shared/contracts/character-market.ts';
import {
  CHARACTER_CARD_MAX_BYTES,
  inspectCharacterFiles,
  readCharacterArchive,
} from '../../infrastructure/filesystem/character-card.ts';
import type { createCharacterLibraryService } from './character-library-service.ts';
import type { createCharacterWorkService } from './character-work-service.ts';
import {
  CharacterMarketSelectionChanged,
  createCharacterMarketCommunity,
} from './character-market-community.ts';
import { createGitCodeMarketCommunity } from './character-market-gitcode-community.ts';
import {
  CharacterMarketError,
  fetchMarketResponse,
  readMarketResponse as readResponse,
} from './character-market-http.ts';
import { createPositionTemplateMarket } from './position-template-market.ts';

const CATALOG_LIMIT = 1024 * 1024;
const TIMEOUT = 20_000;

type Library = Pick<ReturnType<typeof createCharacterLibraryService>, 'request' | 'importNewBytes'>;
/** 只把 http(s) 地址交给系统浏览器，避免角色卡携带其他协议的链接。 */
function authorHomepage(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}
export function createCharacterMarketService(options: {
  library: Library;
  fetch?: typeof fetch;
  now?: () => number;
  cacheDirectory?: string;
  works?: ReturnType<typeof createCharacterWorkService>;
  /** 每次操作开始时读取当前来源；读取失败按 GitHub 处理。 */
  source?: () => Promise<CharacterMarketSource>;
}) {
  const fetcher = options.fetch ?? fetch;
  const community = createCharacterMarketCommunity(options);
  const gitcodeCommunity = createGitCodeMarketCommunity(options);
  async function resolveSource(): Promise<{ source: CharacterMarketSource; root: string }> {
    const source = (await options.source?.().catch(() => 'github' as const)) ?? 'github';
    return { source, root: CHARACTER_MARKET_ROOTS[source] };
  }
  async function selectedIssue(
    input: CharacterMarketInstall,
    source: CharacterMarketSource,
    root: string,
  ) {
    return community.resolveIssue(
      input,
      async () => {
        const data = await catalog(root);
        const item = data.works
          .find((work) => work.id === input.workId)
          ?.characters.find((character) => character.id === input.characterId);
        if (!item || item.sha256 !== input.sha256) throw new CharacterMarketSelectionChanged();
        return issueFor(root, source, item.id);
      },
      source,
    );
  }
  async function download(
    root: string,
    path: string,
    maxBytes: number,
    missingIsEmpty = false,
  ): Promise<Buffer | null> {
    const response = await fetchMarketResponse(fetcher, new URL(path, root), {
      signal: AbortSignal.timeout(TIMEOUT),
      redirect: 'error',
    });
    if (response.status === 404 && missingIsEmpty) return null;
    return readResponse(response, maxBytes);
  }
  async function catalog(root: string) {
    const bytes = await download(root, 'catalog.json', CATALOG_LIMIT, true);
    if (!bytes) return { version: 1 as const, works: [] };
    return characterMarketCatalogSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
  }
  async function issueFor(
    root: string,
    source: CharacterMarketSource,
    characterId: string,
  ): Promise<number | null> {
    const bytes = await download(
      root,
      CHARACTER_MARKET_COMMUNITY_FILES[source],
      CATALOG_LIMIT,
      true,
    );
    if (!bytes) return null;
    const index = characterMarketCommunitySchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
    return Object.hasOwn(index.issues, characterId) ? (index.issues[characterId] ?? null) : null;
  }
  async function card(raw: CharacterMarketInstall) {
    const input = characterMarketInstallSchema.parse(raw);
    const { source, root } = await resolveSource();
    const data = await catalog(root);
    const item = data.works
      .find((work) => work.id === input.workId)
      ?.characters.find((character) => character.id === input.characterId);
    if (!item || item.sha256 !== input.sha256)
      throw new CharacterMarketError('character-market-changed', '商店内容已变化，请刷新后重试');
    const bytes = await download(root, item.archive, CHARACTER_CARD_MAX_BYTES);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== item.sha256)
      throw new CharacterMarketError(
        'character-market-invalid-data',
        '角色卡校验失败，请刷新后重试',
      );
    const inspected = await inspectCharacterFiles(await readCharacterArchive(bytes));
    if (inspected.manifest.id !== item.id || inspected.manifest.name !== item.name)
      throw new CharacterMarketError('character-market-invalid-data', '角色卡与商店清单不一致');
    return { bytes, inspected, item, root, source };
  }
  return {
    positions: createPositionTemplateMarket({
      root: async () => (await resolveSource()).root,
      download,
    }),
    async list() {
      const [data, local, registry] = await Promise.all([
        resolveSource().then(({ root }) => catalog(root)),
        options.library.request({ type: 'list' }),
        options.works?.registry(true),
      ]);
      const installed = new Set(local.map((item) => item.characterId));
      return data.works
        .filter((work) => work.characters.length)
        .map((work) => ({
          id: work.id,
          name: work.name,
          ...(registry?.works.find((item) => item.id === work.id)?.icon
            ? { iconSha256: registry.works.find((item) => item.id === work.id)!.icon!.sha256 }
            : {}),
          characters: work.characters.map(({ id, name, description, sha256, cover }) => ({
            id,
            name,
            description,
            sha256,
            ...(cover ? { coverSha256: cover.sha256 } : {}),
            installed: installed.has(
              `card:${createHash('sha256').update(id).digest('hex').slice(0, 32)}`,
            ),
          })),
        }));
    },
    async likes(raw: CharacterMarketLikesInput) {
      const input = characterMarketLikesSchema.parse(raw);
      const { source, root } = await resolveSource();
      if (source === 'gitcode') return null;
      const issueNumber = await selectedIssue(input, source, root);
      return issueNumber ? community.likes(issueNumber, input.refresh) : null;
    },
    async comments(raw: CharacterMarketCommentsInput) {
      const input = characterMarketCommentsSchema.parse(raw);
      const { source, root } = await resolveSource();
      const issueNumber = await selectedIssue(input, source, root);
      if (!issueNumber)
        return { configured: false, issueNumber: null, comments: [], hasNext: false };
      return source === 'gitcode'
        ? gitcodeCommunity.comments(issueNumber, input.page)
        : community.comments(issueNumber, input.page);
    },
    async detail(raw: CharacterMarketInstall) {
      const { inspected, item, root, source } = await card(raw);
      const { manifest, summary, runtime } = inspected;
      // 议题映射不可用时仍显示角色资料；评论区会单独提示读取失败。
      const issueNumber = await issueFor(root, source, item.id).catch(() => null);
      return {
        name: manifest.name,
        description: manifest.description,
        version: manifest.version,
        issueNumber,
        communitySource: source,
        author: manifest.author?.name ?? null,
        authorUrl: authorHomepage(manifest.author?.url),
        tags: manifest.tags,
        worldbookEntryCount: runtime.worldbook.length,
        worldbookFileCount: characterDeclaredFiles(manifest).filter(
          (file) => file.role === 'worldbook',
        ).length,
        exampleFileCount:
          characterExampleFiles(manifest).length +
          manifest.files.filter((file) => file.role === 'voiceExamples').length,
        avatar: summary.avatar?.kind === 'image' ? summary.avatar.dataUrl : null,
        cover: summary.cover,
      };
    },
    async cover(raw: CharacterMarketInstall) {
      const input = characterMarketInstallSchema.parse(raw);
      const { root } = await resolveSource();
      const data = await catalog(root);
      const item = data.works
        .find((work) => work.id === input.workId)
        ?.characters.find((character) => character.id === input.characterId);
      if (!item?.cover || item.cover.sha256 !== input.sha256) return null;
      const bytes = await download(root, item.cover.path, 1024 * 1024);
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== item.cover.sha256)
        return null;
      const image = sharp(bytes, { limitInputPixels: 32 * 1024 * 1024, animated: false });
      const metadata = await image.metadata();
      if (metadata.format !== 'webp' || (metadata.pages ?? 1) > 1) return null;
      const preview = await image
        .rotate()
        .resize(240, 320, { fit: 'cover' })
        .webp({ quality: 82 })
        .toBuffer();
      return `data:image/webp;base64,${preview.toString('base64')}`;
    },
    async install(raw: CharacterMarketInstall) {
      const { bytes } = await card(raw);
      return options.library.importNewBytes(bytes);
    },
  };
}
