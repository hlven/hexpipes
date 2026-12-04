import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    // Presets are read from packages/mcp-server/pipes, outside this app's root.
    fs: { allow: ['../..'] },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
