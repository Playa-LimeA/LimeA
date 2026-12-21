import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { chmodSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { rgPath } from '@vscode/ripgrep';
import { build } from 'vite';
import { migrationBuildGuard } from './scripts/migration-build-guard.ts';
import { worldSites } from './scripts/world-sites.ts';
import { rendererLicenseNotices } from './scripts/renderer-license-notices.ts';
import { windowsPeIdentity } from './src/infrastructure/sandbox/windows-pe-identity.ts';
import { parseUpdateTrust } from './src/main/updates/update-manifest.ts';
import {
  parseAnnouncementSources,
  type AnnouncementSources,
} from './src/main/announcements/announcement-sources.ts';

function appUpdateTrust(): string {
  const configured = process.env.LIMEA_APP_UPDATE_TRUST;
  if (!configured?.trim()) return '';
  try {
    const { publicKey, ...sources } = parseUpdateTrust(JSON.parse(configured));
    return JSON.stringify({
      publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      ...sources,
    });
  } catch {
    throw new Error('LIMEA_APP_UPDATE_TRUST 需要包含有效的更新公钥和公开发行仓配置');
  }
}

function announcementSources(): AnnouncementSources {
  const configured = process.env.LIMEA_ANNOUNCEMENT_SOURCES;
  if (!configured?.trim()) return {};
  try {
    return parseAnnouncementSources(JSON.parse(configured));
  } catch {
    throw new Error('LIMEA_ANNOUNCEMENT_SOURCES 需要包含有效的公告仓库和固定分支配置');
  }
}

function knowledgePdfResources(includeParser: boolean) {
  return {
    name: 'limea-knowledge-pdf-resources',
    generateBundle(this: {
      emitFile: (file: { type: 'asset'; fileName: string; source: Uint8Array }) => unknown;
    }) {
      const emitDirectory = (directory: string, prefix: string) => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const file = resolve(directory, entry.name);
          if (entry.isDirectory()) emitDirectory(file, `${prefix}/${entry.name}`);
          else
            this.emitFile({
              type: 'asset',
              fileName: `${prefix}/${entry.name}`,
              source: readFileSync(file),
            });
        }
      };
      for (const directory of ['cmaps', 'standard_fonts', 'wasm'])
        emitDirectory(resolve('node_modules/pdfjs-dist', directory), `pdf-resources/${directory}`);
      if (includeParser)
        for (const name of ['pdf.mjs', 'pdf.worker.mjs'])
          this.emitFile({
            type: 'asset',
            fileName: `pdf-resources/legacy/build/${name}`,
            source: readFileSync(resolve('node_modules/pdfjs-dist/legacy/build', name)),
          });
      this.emitFile({
        type: 'asset',
        fileName: 'pdf-resources/LICENSE',
        source: readFileSync(resolve('node_modules/pdfjs-dist/LICENSE')),
      });
    },
  };
}

const world = worldSites();

export default defineConfig({
  main: {
    define: {
      __LIMEA_SRT_DEPLOYER_IDENTITY__: JSON.stringify(
        process.platform === 'win32' && process.arch === 'x64'
          ? windowsPeIdentity(
              readFileSync(resolve('node_modules/.cache/limea-srt-deploy/srt-deploy.exe')),
            )
          : '',
      ),
      __LIMEA_APP_UPDATE_TRUST__: JSON.stringify(appUpdateTrust()),
      __LIMEA_ANNOUNCEMENT_SOURCES__: JSON.stringify(announcementSources()),
    },
    plugins: [
      migrationBuildGuard(),
      {
        name: 'limea-plugin-window-host',
        async generateBundle() {
          // The isolated renderer must be available without the dev server, shared chunks or a file:// fallback.
          const built = await build({
            configFile: false,
            logLevel: 'warn',
            build: {
              write: false,
              target: 'es2023',
              rolldownOptions: {
                input: resolve('src/renderer/plugin-window/index.ts'),
                output: { format: 'es', codeSplitting: false },
              },
            },
          });
          const chunks = (Array.isArray(built) ? built : [built]).flatMap((bundle) =>
            'output' in bundle ? bundle.output : [],
          );
          const chunk = chunks[0];
          if (chunks.length !== 1 || chunk?.type !== 'chunk')
            throw new Error('Unexpected plugin window bundle');
          this.emitFile({ type: 'asset', fileName: 'plugin-window.mjs', source: chunk.code });
        },
      },
      knowledgePdfResources(true),
      {
        name: 'limea-knowledge-pdf-worker',
        async generateBundle() {
          const result = await build({
            configFile: false,
            logLevel: 'warn',
            build: {
              ssr: resolve('src/infrastructure/knowledge/pdf-worker.ts'),
              write: false,
              target: 'node24',
              rolldownOptions: {
                external: (id) => id.startsWith('node:'),
                output: {
                  format: 'es',
                  entryFileNames: 'knowledge-pdf-worker.mjs',
                  codeSplitting: false,
                },
              },
            },
          });
          for (const output of Array.isArray(result) ? result : [result]) {
            if (!('output' in output)) throw new Error('Missing knowledge PDF worker bundle');
            for (const chunk of output.output) {
              if (chunk.type !== 'chunk' || chunk.fileName !== 'knowledge-pdf-worker.mjs')
                throw new Error('Unexpected knowledge PDF worker chunk');
              this.emitFile({ type: 'asset', fileName: chunk.fileName, source: chunk.code });
            }
          }
        },
      },
      {
        name: 'limea-file-highlight-worker',
        async generateBundle() {
          // 独立打包全部所需语法，线程在 ASAR 外不依赖应用的共享 chunk。
          const result = await build({
            configFile: false,
            logLevel: 'warn',
            ssr: { noExternal: true },
            build: {
              ssr: resolve('src/infrastructure/filesystem/file-highlight-worker.ts'),
              write: false,
              target: 'node24',
              rolldownOptions: {
                external: (id) => id.startsWith('node:'),
                output: {
                  format: 'cjs',
                  entryFileNames: 'highlight-worker.cjs',
                  codeSplitting: false,
                },
              },
            },
          });
          for (const output of Array.isArray(result) ? result : [result]) {
            if (!('output' in output)) throw new Error('Missing highlight worker bundle');
            for (const chunk of output.output) {
              if (chunk.type !== 'chunk' || chunk.fileName !== 'highlight-worker.cjs')
                throw new Error('Unexpected highlight worker chunk');
              this.emitFile({ type: 'asset', fileName: chunk.fileName, source: chunk.code });
            }
          }
        },
      },
      {
        name: 'limea-database-migrations',
        writeBundle() {
          if (process.platform !== 'win32')
            chmodSync(resolve('out/main/search-resources/rg'), 0o755);
        },
        generateBundle() {
          for (const file of ['system_zh.md', 'system_en.md', 'output_zh.md', 'output_en.md'])
            this.emitFile({
              type: 'asset',
              fileName: 'prompts/' + file,
              source: readFileSync(resolve('prompts', file)),
            });
          const searchBinary = readFileSync(rgPath);
          this.emitFile({
            type: 'asset',
            fileName: `search-resources/${process.platform === 'win32' ? 'rg.exe' : 'rg'}`,
            source: searchBinary,
          });
          this.emitFile({
            type: 'asset',
            fileName: 'search-resources/manifest.json',
            source: JSON.stringify({
              version: '1.18.0',
              platform: process.platform,
              arch: process.arch,
              sha256: createHash('sha256').update(searchBinary).digest('hex'),
            }),
          });
          this.emitFile({
            type: 'asset',
            fileName: 'search-resources/LICENSE',
            source: readFileSync(resolve('node_modules/@vscode/ripgrep/LICENSE')),
          });
          // 原生辅助程序单独输出；安装打包时保留在 app.asar.unpacked 中。
          for (const arch of ['x64', 'arm64']) {
            const helper = resolve(
              'node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win',
              arch,
              'srt-win.exe',
            );
            this.emitFile({
              type: 'asset',
              fileName: `sandbox-resources/srt-win/${arch}/srt-win.exe`,
              source: readFileSync(helper),
            });
          }
          const emitDirectory = (directory: string, prefix: string) => {
            for (const entry of readdirSync(directory, { withFileTypes: true })) {
              const file = resolve(directory, entry.name);
              if (entry.isDirectory()) emitDirectory(file, `${prefix}/${entry.name}`);
              else
                this.emitFile({
                  type: 'asset',
                  fileName: `${prefix}/${entry.name}`,
                  source: readFileSync(file),
                });
            }
          };
          emitDirectory(resolve('node_modules/.cache/limea-mxc/sdk'), 'sandbox-resources/mxc/sdk');
          if (existsSync(resolve('skills'))) emitDirectory(resolve('skills'), 'skill-resources');
          if (process.platform === 'win32')
            emitDirectory(
              resolve('node_modules/.cache/limea-mxc/win32-x64'),
              'sandbox-resources/mxc/native',
            );
          if (process.platform === 'win32' && process.arch === 'x64')
            this.emitFile({
              type: 'asset',
              fileName: 'sandbox-resources/srt-deploy.exe',
              source: readFileSync(resolve('node_modules/.cache/limea-srt-deploy/srt-deploy.exe')),
            });
          if (process.platform === 'win32')
            for (const file of [
              'console-launch.exe',
              'manifest.json',
              'external-agent-launch.exe',
              'external-agent-launch.json',
            ])
              this.emitFile({
                type: 'asset',
                fileName: `sandbox-resources/command-native/${file}`,
                source: readFileSync(
                  resolve('node_modules/.cache/limea-command-native/win32-x64', file),
                ),
              });
        },
      },
    ],
    build: {
      // 数据库线程需要从 ASAR 独立启动；其迁移调度依赖一同打包。
      externalizeDeps: {
        exclude: ['umzug', 'zod', '@limea/model-catalog', '@limea/search-providers'],
      },
      rolldownOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          backend: resolve('src/backend/index.ts'),
          'database-worker': resolve('src/infrastructure/database/worker.ts'),
          'plugin-database-worker': resolve('src/plugins/backend/database-worker.ts'),
          'mxc-command-host': resolve('src/infrastructure/commands/mxc-command-host.ts'),
          'windows-acl-command-host': resolve(
            'src/infrastructure/commands/windows-acl/windows-acl-command-host.ts',
          ),
          'linux-proxy-host': resolve('src/infrastructure/commands/linux-proxy-host.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
          chunkFileNames: 'chunks/[name]-[hash].cjs',
        },
      },
    },
  },
  preload: {
    build: {
      // 沙箱预加载只允许 Electron 提供的 require；其余代码打进同一文件。
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          'plugin-window': resolve('src/preload/plugin-window.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    // Keep the common Vite port available for projects launched inside our terminal.
    server: { port: 15173, strictPort: true },
    // Electron loads the renderer from file:// in packaged builds; keep chunks and icon URLs relative.
    base: './',
    // 高亮语言按需载入，避免全部语法被内联进单个 Worker。
    worker: { format: 'es', plugins: () => [rendererLicenseNotices(true)] },
    resolve: {
      alias: { '@': resolve('src') },
      dedupe: ['react', 'react-dom', 'embla-carousel-react', 'devignerui', 'motion'],
    },
    plugins: [
      world.plugin,
      knowledgePdfResources(false),
      rendererLicenseNotices(false),
      react(),
      tailwindcss(),
      {
        name: 'limea-content-security-policy',
        transformIndexHtml(_html, context) {
          // 差异高亮的本地 Oniguruma WASM 需要编译权限，不开放字符串脚本求值。
          const scripts = context.server
            ? "'self' 'unsafe-inline' 'wasm-unsafe-eval'"
            : "'self' 'wasm-unsafe-eval' " + world.hashes();
          const connections = context.server ? "'self' ws://localhost:*" : "'self'";
          return [
            {
              tag: 'meta',
              attrs: {
                'http-equiv': 'Content-Security-Policy',
                // font-src 需要 data:：KaTeX_Size3 这类伸缩定界符字体在构建时被内联为 data: URL，
                // 缺少 data: 会让浏览器拦截字体并回退到系统字体，公式尺寸不再伸展。
                content: `default-src 'self'; script-src ${scripts} limea-plugin:; style-src 'self' 'unsafe-inline' limea-plugin:; img-src 'self' data: https: limea-plugin: limea-script:; font-src 'self' data: limea-plugin:; media-src 'self' blob: limea-plugin:; connect-src ${connections} limea-plugin:; frame-src http://127.0.0.1:*; object-src 'none'; base-uri 'self'`,
              },
              injectTo: 'head-prepend',
            },
          ];
        },
      },
    ],
    build: {
      license: { fileName: 'renderer-licenses.md' },
      minify: true,
      rolldownOptions: { input: resolve('src/renderer/index.html') },
    },
  },
});
