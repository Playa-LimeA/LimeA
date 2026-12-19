import { createHash } from 'node:crypto';
import { protocol, type Session } from 'electron';
import { readFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute, extname } from 'node:path';
import { inspectPlugin, pluginDataDirectory } from '../../plugins/backend/plugin-host';
import {
  pluginBackgroundResource,
  pluginModelProviders,
  pluginPanels,
  pluginSettingsResource,
  pluginIconResource,
  pluginPage,
  pluginToolPresentation,
} from '../../shared/contracts/plugin-manifest';
import { type PluginRecord } from '../../shared/contracts/plugin-management';

export function registerPluginScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'limea-plugin-window',
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
    {
      scheme: 'limea-plugin',
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
    // 剧本杀图片；特权注册整个应用只能调用一次，所以并在这里。
    {
      scheme: 'limea-script',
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
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};
// __data__/ 运行时状态的放行范围：插件自己的 current.json 与图片/视频媒体。
const dataTypes: Record<string, string> = {
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
};
export async function readPluginFile(
  checked: Awaited<ReturnType<typeof inspectPlugin>>,
  name: string,
) {
  const type = types[extname(name)];
  if (
    !type ||
    name ===
      relative(checked.root, resolve(checked.root, checked.manifest.entry)).replaceAll('\\', '/') ||
    !checked.files.some((p) => p.replaceAll('\\', '/') === name)
  )
    return null;
  const target = resolve(checked.root, name),
    child = relative(checked.root, target);
  if (!child || child.startsWith('..') || isAbsolute(child)) return null;
  const bytes = await readFile(target);
  if (createHash('sha256').update(bytes).digest('hex') !== checked.hashes[name]) return null;
  if (
    type === 'image/svg+xml' &&
    /<(?:script|foreignObject)\b|\bon\w+\s*=|(?:href|src)\s*=\s*["']\s*(?:https?:|data:|javascript:|\/\/)/i.test(
      bytes.toString('utf8'),
    )
  )
    return null;

  return { bytes, type };
}
export function createPluginResources(options: {
  records: () => Promise<PluginRecord[]>;
  windowUrl: () => string | undefined;
  /** 插件数据目录的 storage 根（__data__ 运行时状态从这里服务）。 */
  storageRoot: string;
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
            (url.hash && !/^#retry-\d{1,6}$/.test(url.hash)) ||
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
          const record = (await options.records()).find((p) => p.digest === url.hostname);
          if (!record) return new Response(null, { status: 403 });
          // 管理页可读取停用或待重启插件的图标，其余脚本、模型与运行数据仍要求启用。
          if (
            (!record.enabled || record.pendingUpdate) &&
            name !== pluginIconResource(record.manifest) &&
            name !== pluginToolPresentation(record.manifest).icon &&
            name !== pluginPage(record.manifest)?.illustration
          )
            return new Response(null, { status: 403 });
          const checked = await inspectPlugin(record.directory);
          // Only the declared settings module may change its module-cache key for retry.
          if (
            url.hash &&
            name !== pluginSettingsResource(checked.manifest) &&
            name !== pluginPage(checked.manifest)?.entry
          )
            return new Response(null, { status: 403 });
          if (
            checked.digest !== record.digest ||
            JSON.stringify(checked.manifest) !== JSON.stringify(record.manifest)
          )
            return new Response(null, { status: 403 });
          // __data__/ 前缀走运行时数据目录：不校验构建摘要（数据本来可变），
          // 但仍要求插件启用且摘要一致，扩展名只放行 json 与图片/视频媒体。
          if (name.startsWith('__data__/')) {
            const rest = name.slice('__data__'.length + 1);
            const dataType = dataTypes[extname(rest)];
            if (!dataType) return new Response(null, { status: 403 });
            const dataRoot = pluginDataDirectory(options.storageRoot, checked.manifest.id);
            const dataTarget = resolve(dataRoot, rest);
            const dataChild = relative(dataRoot, dataTarget);
            if (!dataChild || dataChild.startsWith('..') || isAbsolute(dataChild))
              return new Response(null, { status: 403 });
            const dataBytes = await readFile(dataTarget);
            return new Response(request.method === 'HEAD' ? null : dataBytes, {
              headers: {
                'Content-Type': dataType,
                'Content-Length': String(dataBytes.length),
                'Access-Control-Allow-Origin': requestOrigin ?? origin,
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'no-store',
              },
            });
          }
          const declared = new Set(
            'resources' in checked.manifest ? checked.manifest.resources : [],
          );
          const settingsEntry = pluginSettingsResource(checked.manifest);
          const toolIcon = pluginToolPresentation(checked.manifest).icon;
          if (toolIcon) declared.add(toolIcon);
          if (settingsEntry) declared.add(settingsEntry);
          const pageDeclaration = pluginPage(checked.manifest);
          for (const path of [pageDeclaration?.entry, pageDeclaration?.illustration])
            if (path) declared.add(path);
          if ('speech' in checked.manifest)
            for (const file of checked.manifest.speech)
              for (const path of [file.panel, file.icon]) if (path) declared.add(path);
          const background = pluginBackgroundResource(checked.manifest);
          if (background) declared.add(background);
          for (const panel of pluginPanels(checked.manifest))
            for (const asset of [panel.entry, panel.icon]) if (asset) declared.add(asset);
          for (const modelProvider of pluginModelProviders(checked.manifest))
            if (modelProvider.icon) declared.add(modelProvider.icon);
          if (!declared.has(name)) return new Response(null, { status: 403 });
          const resource = await readPluginFile(checked, name);
          if (!resource) return new Response(null, { status: 403 });
          const { bytes, type } = resource;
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
