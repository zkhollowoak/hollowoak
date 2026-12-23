import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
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

/** One skill file for agents, kept in the repository and served by the site. */
const skill = {
  name: 'skill',
  configureServer: (s: any) => { s.middlewares.use('/skill.md', (_: unknown, r: any) => { r.setHeader('content-type', 'text/plain; charset=utf-8'); r.end(readFileSync(SKILL)); }); },
  generateBundle(this: any) { this.emitFile({ type: 'asset', fileName: 'skill.md', source: readFileSync(SKILL) }); },
};
const SKILL = `${import.meta.dirname}/../skills/hollowoak/SKILL.md`;

export default defineConfig({
  plugins: [react(), lockdown, skill],
  server: { fs: { allow: ['..'] } },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1500, rollupOptions: { input: ['index', 'app', 'docs', 'live', 'tools'].map((n) => `${import.meta.dirname}/${n}.html`) } },
});
