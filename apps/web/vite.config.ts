import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import desktopConfig from '../desktop/src-tauri/tauri.conf.json' with { type: 'json' };
import { autoClose, graceFromEnv } from './dev/autoClose.ts';
import { shutdown } from './dev/shutdown.ts';
import { disassemblyBundle } from './dev/disassemblyBundle.ts';
import { gitFacts, versionLabel } from './dev/appVersion.ts';

// `npm run dev:auto` runs this with `--mode autoclose`: the dev server stops by itself 30 seconds (or `DEV_AUTO_CLOSE_SECONDS`) after the last page connected to it is gone.
export default defineConfig(({ mode }) => ({
  // GitHub Pages serves the site under /<repository>/ (ADR 0233): the Linux build of the integrity workflow sets PAGES_BASE; the dev server, the e2e runs,
  // a local build and the other systems' builds (empty) stay at /.
  base: process.env.PAGES_BASE || '/',
  define: {
    __APP_VERSION__: JSON.stringify(desktopConfig.version),
    // what is shown: the version, and how far this build is from its release (docs/versioning.md)
    __APP_BUILD__: JSON.stringify(versionLabel(desktopConfig.version, gitFacts(import.meta.dirname))),
  },
  // `shutdown()` (ADR 0135) serves the 「關閉伺服器」 button in every dev mode: it is `apply: 'serve'`, so a production build never carries it.
  plugins: [react(), shutdown(), disassemblyBundle(), ...(mode === 'autoclose' ? [autoClose({ graceSeconds: graceFromEnv(process.env.DEV_AUTO_CLOSE_SECONDS) })] : [])],
  worker: { format: 'es' },
  // The WASM packages locate their binaries via import.meta.url; pre-bundling would break that.
  optimizeDeps: { exclude: ['libcascade', '@salusoft89/planegcs'] },
  // 5173/4173 are every Vite project's defaults, so another project (or a service worker it left in the
  // browser) can answer there. Use an address of our own, and fail loudly if it is taken instead of moving.
  server: { host: '127.0.0.1', port: 5391, strictPort: true },
  preview: { host: '127.0.0.1', port: 5392, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
}));
