import { defineConfig } from 'vite';
import { resolve } from 'path';

// Secondary Vite config: builds the background service worker as a single bundled ES module.
// Run via: vite build --config vite.background.config.js
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false, // Don't clear the dashboard build
    lib: {
      entry: resolve(import.meta.dirname, 'src/background/index.ts'),
      name: 'background',
      fileName: 'background',
      formats: ['es'],
    },
    rollupOptions: {
      output: {
        entryFileNames: 'background.js',
        codeSplitting: false,
      },
    },
  },
});
