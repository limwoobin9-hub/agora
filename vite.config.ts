import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist/client',
    rollupOptions: { output: { manualChunks(id) {
      if (id.includes('/node_modules/katex/')) return 'math';
      if (id.includes('/node_modules/highlight.js/') || id.includes('/node_modules/lowlight/')) return 'syntax';
    } } },
  },
});
