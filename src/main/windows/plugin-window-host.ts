import { BrowserWindow, session } from 'electron';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { inspectPlugin } from '../../plugins/backend/plugin-host';
import { readPluginFile } from '../plugins/plugin-resources';
import type { PluginWindowBinding } from '../../shared/contracts/plugin-windows';
import type { WindowPlacement } from './window-placement';

const policy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; media-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const shell =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body,#app{height:100%;margin:0}body{background:Canvas;color:CanvasText;font:14px system-ui}</style></head><body><main id="app"></main><script type="module" src="./plugin-window.js"></script></body></html>';

export function createPluginWindowHost(
  binding: PluginWindowBinding,
  placement: WindowPlacement,
  origin: string,
  live: () => boolean,
  icon: Electron.NativeImage,
) {
  const partition = session.fromPartition('plugin-window-' + new URL(origin).hostname, {
    cache: false,
  });
  const { descriptor } = binding;
  const protocol = 'limea-plugin-window';
  const win = new BrowserWindow({
    show: false,
    frame: true,
    autoHideMenuBar: true,
    icon,
    title: `${binding.name} · ${descriptor.title} — LimeA`,
    ...placement.bounds,
    minWidth: placement.minWidth,
    minHeight: placement.minHeight,
    resizable: descriptor.resizable,
    maximizable: descriptor.resizable,
    fullscreenable: false,
    webPreferences: {
      session: partition,
      preload: join(__dirname, '../preload/plugin-window.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      devTools: false,
      disableDialogs: true,
      webSecurity: true,
    },
  });
  function dispose() {
    partition.protocol.unhandle(protocol);
    partition.removeListener('will-download', deny);
    partition.setPermissionCheckHandler(null);
    partition.setPermissionRequestHandler(null);
  }
  function deny(event: { preventDefault(): void }) {
    event.preventDefault();
  }
  try {
    win.setMenu(null);
    win.on('page-title-updated', deny);
    const contents = win.webContents;
    contents.on('will-navigate', deny);
    contents.on('will-frame-navigate', deny);
    contents.on('will-redirect', deny);
    contents.on('will-attach-webview', deny);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    partition.setPermissionCheckHandler(() => false);
    partition.setPermissionRequestHandler((_sender, _permission, callback) => callback(false));
    partition.on('will-download', deny);
    // Verify the package once per opening, then compare every served file with its pinned digest.
    let inspection: ReturnType<typeof inspectPlugin> | undefined;
    partition.protocol.handle(protocol, async (request) => {
      const denyResponse = () => new Response(null, { status: 403 });
      try {
        const url = new URL(request.url);
        if (
          !live() ||
          !request.url.startsWith(origin + '/') ||
          url.search ||
          url.hash ||
          !['GET', 'HEAD'].includes(request.method)
        )
          return denyResponse();
        const serve = (body: string | Uint8Array<ArrayBuffer>, type: string) =>
          live()
            ? new Response(request.method === 'HEAD' ? null : body, {
                headers: {
                  'Content-Security-Policy': policy,
                  'Content-Type': type,
                  'Cache-Control': 'no-store',
                  'X-Content-Type-Options': 'nosniff',
                },
              })
            : denyResponse();
        if (url.pathname === '/host/index.html') return serve(shell, 'text/html; charset=utf-8');
        if (url.pathname === '/host/plugin-window.js')
          return serve(await readFile(join(__dirname, 'plugin-window.mjs')), 'text/javascript');
        if (!url.pathname.startsWith('/plugin/')) return denyResponse();
        const name = decodeURIComponent(url.pathname.slice('/plugin/'.length));
        if (
          !name ||
          name.startsWith('__data__/') ||
          name.includes('\\') ||
          name.includes(':') ||
          name.split('/').some((p) => !p || p === '.' || p === '..')
        )
          return denyResponse();
        const checked = await (inspection ??= inspectPlugin(binding.directory));
        if (
          !live() ||
          checked.digest !== binding.digest ||
          checked.manifest.id !== binding.pluginId ||
          (name !== descriptor.entry &&
            !('resources' in checked.manifest && checked.manifest.resources.includes(name)))
        )
          return denyResponse();
        const file = await readPluginFile(checked, name);
        return file ? serve(file.bytes, file.type) : denyResponse();
      } catch {
        return denyResponse();
      }
    });
    return { window: win, dispose };
  } catch (error) {
    win.destroy();
    dispose();
    throw error;
  }
}
