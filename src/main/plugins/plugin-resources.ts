import { createHash } from 'node:crypto';
import { protocol, type Session } from 'electron';
import { readFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute, extname } from 'node:path';
import { inspectSearchPlugin } from '../../plugins/backend/search-host';
import {
  type SearchPluginRecord,
} from '../../shared/contracts/web-search';

export function registerPluginScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'limea-plugin',
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ]);
}
const types: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
export function createPluginResources(options: {
  records: () => Promise<SearchPluginRecord[]>;
  windowUrl: () => string | undefined;
}) {
  const sessions = new Set<Session>();
  return {
    register(session: Session) {
      if (sessions.has(session)) return;
      session.protocol.handle('limea-plugin', async (request) => {
        try {
          const url = new URL(request.url);
          const page = options.windowUrl();
          if (
            !page ||
            !['GET', 'HEAD'].includes(request.method) ||
            url.search ||
            url.hash ||
            !/^[a-f0-9]{64}$/.test(url.hostname)
          )
            return new Response(null, { status: 403 });
          const origin = new URL(page).origin;
          const allowedOrigins = new Set([origin, `limea-plugin://${url.hostname}`]);
          if (new URL(page).protocol === 'file:') allowedOrigins.add('file://');
          const initiator = (request as Request & { initiatorOrigin?: string }).initiatorOrigin;
          const requestOrigin = request.headers.get('Origin');
          if (
            (initiator && !allowedOrigins.has(initiator)) ||
            (requestOrigin && !allowedOrigins.has(requestOrigin))
          )
            return new Response(null, { status: 403 });
          const name = decodeURIComponent(url.pathname.slice(1));
          if (
            !name ||
            name.includes('\\') ||
            name.includes(':') ||
            name.split('/').some((p) => !p || p === '..' || p === '.')
          )
            return new Response(null, { status: 403 });
          const record = (await options.records()).find(
            (p) => p.enabled && !p.pendingUpdate && p.digest === url.hostname,
          );
          if (!record) return new Response(null, { status: 403 });
          const checked = await inspectSearchPlugin(record.directory);
          if (
            checked.digest !== record.digest ||
            JSON.stringify(checked.manifest) !== JSON.stringify(record.manifest)
          )
            return new Response(null, { status: 403 });
          const declared = new Set(
            'resources' in checked.manifest ? checked.manifest.resources : [],
          );
          if ('speech' in checked.manifest)
            for (const file of checked.manifest.speech)
              for (const path of [file.panel, file.icon]) if (path) declared.add(path);
          if (!declared.has(name)) return new Response(null, { status: 403 });
          const type = types[extname(name)];
          if (
            !type ||
            name ===
              relative(checked.root, resolve(checked.root, checked.manifest.entry)).replaceAll(
                '\\',
                '/',
              ) ||
            !checked.files.some((p) => p.replaceAll('\\', '/') === name)
          )
            return new Response(null, { status: 403 });
          const target = resolve(checked.root, name),
            child = relative(checked.root, target);
          if (!child || child.startsWith('..') || isAbsolute(child))
            return new Response(null, { status: 403 });
          const bytes = await readFile(target);
          if (createHash('sha256').update(bytes).digest('hex') !== checked.hashes[name])
            return new Response(null, { status: 403 });
          if (
            type === 'image/svg+xml' &&
            /<(?:script|foreignObject)\b|\bon\w+\s*=|(?:href|src)\s*=\s*["']\s*(?:https?:|data:|javascript:|\/\/)/i.test(
              bytes.toString('utf8'),
            )
          )
            return new Response(null, { status: 403 });
          return new Response(request.method === 'HEAD' ? null : bytes, {
            headers: {
              'Content-Type': type,
              'Content-Length': String(bytes.length),
              'Access-Control-Allow-Origin': requestOrigin ?? origin,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store',
            },
          });
        } catch {
          return new Response(null, { status: 403 });
        }
      });
      sessions.add(session);
    },
    dispose() {
      for (const session of sessions) session.protocol.unhandle('limea-plugin');
      sessions.clear();
    },
  };
}
