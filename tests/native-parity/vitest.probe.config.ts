import { defineConfig } from 'vitest/config';

// M2 day-1 BinTools cross-engine probe (not part of `npm test`, which runs without the Rust/OCCT
// native build; the probe requires
// `cargo build --manifest-path native/Cargo.toml -p craft-kernel --example bintools_probe` first,
// then `npx vitest run --config tests/native-parity/vitest.probe.config.ts`).
export default defineConfig({
  test: {
    include: ['tests/native-parity/**/*.probe.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
