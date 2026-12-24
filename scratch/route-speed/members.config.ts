import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['scratch/route-speed/new-members.test.ts'], environment: 'node', testTimeout: 60_000, pool: 'forks' } });
