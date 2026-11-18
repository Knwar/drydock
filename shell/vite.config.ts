import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const DAEMON = process.env.DAEMON_URL ?? 'http://127.0.0.1:7800';

// Dev: Vite serves the shell on :5190 with live reload and proxies the API
// (/rpc, /ws, /session, and packages' pages under /pkg) to the daemon; start the daemon with --web-port 5190
// so its gate accepts this origin. Build: dist/, served by the daemon at /app/.
export default defineConfig({
  root: import.meta.dirname,
  base: '/app/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    port: 5190,
    strictPort: true,
    proxy: { '^/(rpc|ws|session|pkg)': { target: DAEMON, ws: true } },
  },
});
