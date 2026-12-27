import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Локальная модель зрения (LM Studio) — через прокси, чтобы не включать CORS на сервере модели.
const lmstudio = {
  '/lmstudio': {
    target: process.env.LMSTUDIO_URL ?? 'http://127.0.0.1:1234',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/lmstudio/, ''),
  },
};

export default defineConfig({
  // Относительные пути: сборка работает и в корне сайта, и в подпапке (GitHub Pages — /el_prot/).
  base: './',
  plugins: [react()],
  server: { proxy: lmstudio },
  preview: { proxy: lmstudio },
});
