import { defineConfig } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

// 固定端口，避开官网开发服务占用的 5173。
export default defineConfig({
  plugins: [cloudflare()],
  // 预检也交给 Worker 校验来源并返回允许携带 Cookie 的响应头。
  server: { port: 8787, strictPort: true, cors: false },
});
