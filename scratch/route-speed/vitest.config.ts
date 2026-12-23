import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['scratch/route-speed/speed.test.ts'], setupFiles: process.env.ENGINE !== 'wasm' ? ['scratch/route-speed/swap.ts'] : [], environment: 'node', testTimeout: 280_000, maxWorkers: 1, pool: 'forks' } });
