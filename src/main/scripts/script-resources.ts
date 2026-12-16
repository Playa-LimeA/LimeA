import { readdir, readFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Session } from 'electron';

/**
 * 剧本杀图片协议 limea-script://<包摘要>/assets/<路径>。
 * 游戏中心窗口和主窗口共用默认会话，所以按请求来源放行：只接受应用自身页面发起的请求。
 * 只读已安装剧本包 assets/ 下的 WebP、PNG、JPEG，并检查文件头。设计见 mystery-script-design.md 第 5.3 节。
 */

export const SCRIPT_SCHEME = 'limea-script';

const types: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function headerMatches(type: string, bytes: Buffer): boolean {
  if (type === 'image/png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (type === 'image/jpeg') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  return (
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

const SCRIPT_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;

export function createScriptResources(options: {
  /** 剧本库根目录：<root>/<剧本标识>/<包摘要>/。 */
  root: string;
  /** 应用页面地址（主窗口或游戏中心窗口），用来判断请求来源。 */
  pageUrls: () => (string | undefined)[];
}) {
  const sessions = new Set<Session>();

  /** 按摘要找到安装目录；同一摘要只会对应一个剧本标识。 */
  async function directoryOf(digest: string): Promise<string | null> {
    for (const entry of await readdir(options.root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || !SCRIPT_ID.test(entry.name)) continue;
      const candidate = join(options.root, entry.name, digest);
      const found = await readFile(join(candidate, 'script.json')).then(
        () => true,
        () => false,
      );
      if (found) return candidate;
    }
    return null;
  }

  async function handle(request: Request): Promise<Response> {
    const deny = () => new Response(null, { status: 403 });
    try {
      const url = new URL(request.url);
      if (!['GET', 'HEAD'].includes(request.method) || url.search || url.hash) return deny();
      if (!/^[a-f0-9]{64}$/.test(url.hostname)) return deny();
      const pages = options.pageUrls().filter((page): page is string => Boolean(page));
      if (!pages.length) return deny();
      const allowed = new Set<string>();
      for (const page of pages) {
        const parsed = new URL(page);
        allowed.add(parsed.origin);
        if (parsed.protocol === 'file:') allowed.add('file://');
      }
      const initiator = (request as Request & { initiatorOrigin?: string }).initiatorOrigin;
      const origin = request.headers.get('Origin');
      if ((initiator && !allowed.has(initiator)) || (origin && !allowed.has(origin))) return deny();
      const name = decodeURIComponent(url.pathname.slice(1));
      if (
        !name.startsWith('assets/') ||
        name.includes('\\') ||
        name.includes(':') ||
        name.split('/').some((part) => !part || part === '..' || part === '.')
      )
        return deny();
      const type = types[extname(name).toLowerCase()];
      if (!type) return deny();
      const directory = await directoryOf(url.hostname);
      if (!directory) return deny();
      const target = resolve(directory, name);
      const child = relative(directory, target);
      if (!child || child.startsWith('..') || isAbsolute(child)) return deny();
      const bytes = await readFile(target);
      if (!headerMatches(type, bytes)) return deny();
      return new Response(request.method === 'HEAD' ? null : bytes, {
        headers: {
          'Content-Type': type,
          'Content-Length': String(bytes.length),
          ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
          'X-Content-Type-Options': 'nosniff',
          // 包按摘要分目录，内容不可变。
          'Cache-Control': 'private, max-age=86400, immutable',
        },
      });
    } catch {
      return deny();
    }
  }

  return {
    handle,
    register(session: Session) {
      if (sessions.has(session)) return;
      session.protocol.handle(SCRIPT_SCHEME, handle);
      sessions.add(session);
    },
    dispose() {
      for (const session of sessions) session.protocol.unhandle(SCRIPT_SCHEME);
      sessions.clear();
    },
  };
}
