import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The client lives in web/; the server serves the build from dist/ at the repo root.
export default defineConfig({
  root: fileURLToPath(new URL('./web', import.meta.url)),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    // CSP is script-src 'self': no inline scripts, no data: URLs for modules
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    // the CodeMirror chunk (loaded only when an editor opens) is ~630 kB; served locally, never over the network
    chunkSizeWarningLimit: 700,
  },
});
