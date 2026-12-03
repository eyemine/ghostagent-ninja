import { defineConfig } from 'vite';

// Relative base — the dist output must work from any IPFS gateway path.
export default defineConfig({
  base: './',
  build: { target: 'esnext' },
});
