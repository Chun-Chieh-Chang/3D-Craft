import { defineConfig } from 'vitest/config';

/**
 * Corpus exporter for `npm run verify:usd-brep`.
 * Kept separate from default `npm test` because it writes `.brep` artifacts for the external SMLib probe.
 */
export default defineConfig({
  test: {
    include: ['tests/acceptance/usd-brep-corpus.acceptance.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
