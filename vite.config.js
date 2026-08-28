import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Main Vite config: builds the dashboard (index.html → dist/).
// Background service worker is built separately via vite.background.config.js.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
  },
});
