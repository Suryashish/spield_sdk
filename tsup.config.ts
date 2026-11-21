import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', advanced: 'src/advanced.ts', wallets: 'src/wallets/index.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: true, // one shared chunk, so error classes are identical across the root, /advanced and /wallets
  target: 'es2022',
});
