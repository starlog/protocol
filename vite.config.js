import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: Number(process.env.CLIENT_PORT || 5180),
    proxy: { '/api': `http://127.0.0.1:${process.env.PORT || 4000}` },
  },
});
