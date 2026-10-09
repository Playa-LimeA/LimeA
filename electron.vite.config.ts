import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: resolve('src/main/index.ts'),
        output: { format: 'cjs', entryFileNames: 'index.cjs' },
      },
    },
  },
  preload: {
    build: {
      // 沙箱预加载只允许 Electron 提供的 require；其余代码打进同一文件。
      externalizeDeps: false,
      rolldownOptions: {
        input: resolve('src/preload/index.ts'),
        output: { format: 'cjs', entryFileNames: 'index.cjs' },
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    plugins: [
      react(),
      {
        name: 'limea-content-security-policy',
        transformIndexHtml(_html, context) {
          const scripts = context.server ? "'self' 'unsafe-inline'" : "'self'";
          const connections = context.server ? "'self' ws://localhost:*" : "'self'";
          return [{
            tag: 'meta',
            attrs: {
              'http-equiv': 'Content-Security-Policy',
              content: `default-src 'self'; script-src ${scripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src ${connections}; object-src 'none'; base-uri 'self'`,
            },
            injectTo: 'head-prepend',
          }];
        },
      },
    ],
    build: {
      minify: true,
      rolldownOptions: { input: resolve('src/renderer/index.html') },
    },
  },
});
