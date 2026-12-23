import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Built pages may run only their own scripts. Proving needs WebAssembly and blob workers. Connections stay open to
// https because people can set their own RPC and relayer.
const csp = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval' blob:", "worker-src 'self' blob: data:", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self' data:",
  "connect-src 'self' https: http://127.0.0.1:* http://localhost:*", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');
const lockdown = {
  name: 'lockdown', apply: 'build' as const,
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' as const },
    { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' as const },
  ],
};

export default defineConfig({
  plugins: [react(), lockdown],
  server: { fs: { allow: ['..'] } },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1500, rollupOptions: { input: ['index', 'app', 'docs', 'live'].map((n) => `${import.meta.dirname}/${n}.html`) } },
});
