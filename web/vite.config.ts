import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: { fs: { allow: ['..'] } },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1500, rollupOptions: { input: ['index', 'app', 'docs'].map((n) => `${import.meta.dirname}/${n}.html`) } },
});
