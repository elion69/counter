import { defineConfig } from 'vite';

// './' so the same build works at elion69.github.io/counter/ and locally.
export default defineConfig({
  base: './',
  server: { host: '0.0.0.0', port: 43124, strictPort: true, allowedHosts: true },
  preview: { host: '0.0.0.0', port: 43124, strictPort: true, allowedHosts: true },
  build: { target: 'es2022', sourcemap: false },
});
