import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';

// The Windows app's screens. Tauri opens index.html, so desktop.html is renamed after the build.
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'desktop-index',
      closeBundle: () => fs.existsSync('dist-desktop/desktop.html') && fs.renameSync('dist-desktop/desktop.html', 'dist-desktop/index.html'),
    },
  ],
  publicDir: false,
  build: { outDir: 'dist-desktop', emptyOutDir: true, target: 'chrome120', rollupOptions: { input: 'desktop.html' } },
  server: {
    port: 5180,
    strictPort: true,
    proxy: { '/api': 'http://localhost:4747', '/socket.io': { target: 'http://localhost:4747', ws: true } },
  },
});
