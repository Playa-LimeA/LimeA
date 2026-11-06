import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, readdir, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import {
  CHARACTER_MARKET_ROOTS,
  type CharacterMarketSource,
} from '../../shared/contracts/character-market.ts';
import {
  characterWorksSchema,
  characterWorkIconInputSchema,
  type CharacterWorks,
} from '../../shared/contracts/character-work.ts';

const EMPTY: CharacterWorks = { version: 1, works: [] };
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** 作品资料来自角色仓库；本机只保存经过校验的索引和静态图标。 */
export function createCharacterWorkService(options: {
  cacheDirectory?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** 每次下载前读取当前来源；读取失败按 GitHub 处理。 */
  source?: () => Promise<CharacterMarketSource>;
}) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  async function root() {
    const source = await options.source?.().catch(() => 'github' as const);
    return CHARACTER_MARKET_ROOTS[source ?? 'github'];
  }
  let index = EMPTY;
  let loaded: Promise<void> | undefined;
  let expires = 0;
  let pending: Promise<CharacterWorks> | undefined;
  const images = new Map<string, string>();
  const requests = new Map<string, Promise<string | null>>();
  async function cachedFile(name: string, limit: number) {
    if (!options.cacheDirectory) return null;
    const path = join(options.cacheDirectory, name);
    try {
      if ((await stat(path)).size > limit) return null;
      const bytes = await readFile(path);
      return bytes.length <= limit ? bytes : null;
    } catch {
      return null;
    }
  }
  async function save(name: string, bytes: Uint8Array) {
    if (!options.cacheDirectory) return;
    const temporary = join(options.cacheDirectory, `${randomUUID()}.tmp`);
    try {
      await mkdir(options.cacheDirectory, { recursive: true });
      await writeFile(temporary, bytes);
      await rename(temporary, join(options.cacheDirectory, name));
    } catch {
      /* 缓存写失败不阻断资料与图标显示。 */
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  async function download(path: string, limit: number) {
    const response = await fetcher(new URL(path, await root()), {
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit)
      throw new Error('作品资源读取失败');
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw new Error('作品资源超过大小限制');
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  async function registry(refresh = false): Promise<CharacterWorks> {
    loaded ??= (async () => {
      const bytes = await cachedFile('index.json', 1024 * 1024);
      if (bytes)
        try {
          index = characterWorksSchema.parse(JSON.parse(bytes.toString('utf8')));
        } catch {
          /* 损坏索引重新获取。 */
        }
    })();
    await loaded;
    if (!refresh && index.works.length) {
      if (now() >= expires && !pending) void registry(true);
      return index;
    }
    if (pending) return pending;
    if (!refresh && now() < expires) return index;
    pending = (async () => {
      try {
        const bytes = await download('works.json', 1024 * 1024);
        const next = characterWorksSchema.parse(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
        );
        await save('index.json', Buffer.from(JSON.stringify(next)));
        index = next;
        expires = now() + 5 * 60_000;
        // 更新只保留当前索引引用的原图；不涉及角色文件或数据库。
        if (options.cacheDirectory) {
          const current = new Set(
            next.works.flatMap((work) => (work.icon ? [`${work.icon.sha256}.webp`] : [])),
          );
          for (const name of await readdir(options.cacheDirectory).catch(() => [])) {
            if (/^[a-f0-9]{64}\.webp$/.test(name) && !current.has(name))
              await unlink(join(options.cacheDirectory, name)).catch(() => {});
          }
        }
        images.clear();
      } catch {
        expires = now() + 30_000;
      }
      return index;
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  }
  return {
    registry,
    async icon(raw: unknown): Promise<string | null> {
      const input = characterWorkIconInputSchema.parse(raw);
      const work = (await registry()).works.find((work) => work.id === input.workId);
      if (!work?.icon) return null;
      const { sha256, path } = work.icon;
      const cached = images.get(sha256);
      if (cached) return cached;
      const request = requests.get(sha256);
      if (request) return request;
      const task = (async () => {
        try {
          let bytes = await cachedFile(`${sha256}.webp`, 256 * 1024);
          if (!bytes || digest(bytes) !== sha256) bytes = await download(path, 256 * 1024);
          if (digest(bytes) !== sha256) return null;
          const image = sharp(bytes, { limitInputPixels: 4_000_000, animated: false });
          const metadata = await image.metadata();
          if (metadata.format !== 'webp' || (metadata.pages ?? 1) > 1) return null;
          const preview = await image.resize(128, 128, { fit: 'inside' }).webp().toBuffer();
          const result = `data:image/webp;base64,${preview.toString('base64')}`;
          if (images.size >= 500) images.delete(images.keys().next().value!);
          images.set(sha256, result);
          await save(`${sha256}.webp`, bytes);
          return result;
        } catch {
          return null;
        }
      })();
      requests.set(sha256, task);
      try {
        return await task;
      } finally {
        requests.delete(sha256);
      }
    },
  };
}
