import react from '@vitejs/plugin-react';
import { cpSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vite';

// The Ideaboard's whiteboard, built into ../ui/board and shipped with the
// package (installing a package never builds anything). Excalidraw's fonts are
// copied beside it: a package's page loads nothing from elsewhere. The CJK
// fallback font (Xiaolai, 12 MB) is left out.
const OUT = join(import.meta.dirname, '..', 'ui', 'board');
// installed beside this folder, or hoisted to the repository's node_modules
const FONTS = [join(import.meta.dirname, 'node_modules'), join(import.meta.dirname, '..', '..', '..', 'node_modules')].map((d) => join(d, '@excalidraw', 'excalidraw', 'dist', 'prod', 'fonts')).find((d) => existsSync(d)) ?? '';

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [
    react(),
    {
      name: 'excalidraw-fonts',
      closeBundle() {
        if (!existsSync(FONTS)) throw new Error(`no Excalidraw fonts at ${FONTS}`);
        for (const f of readdirSync(FONTS)) if (f !== 'Xiaolai') cpSync(join(FONTS, f), join(OUT, 'fonts', f), { recursive: true });
      },
    },
  ],
  define: { 'process.env.IS_PREACT': JSON.stringify('false') },
  build: { outDir: OUT, emptyOutDir: true, chunkSizeWarningLimit: 6000, sourcemap: false },
});
