import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base so the build works from any static host path (GitHub Pages, S3, a lab server).
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
