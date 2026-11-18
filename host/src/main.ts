// `drydock daemon`: run the daemon in the foreground until it is told to stop.
import { startDaemon } from './daemon.js';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

try {
  const port = arg('port');
  // the shell's dev server (vite, shell/vite.config.ts) on this port may call the API
  const webPort = arg('web-port');
  const daemon = await startDaemon({ library: arg('library'), port: port === undefined ? undefined : Number(port), webPort: webPort === undefined ? undefined : Number(webPort) });
  const stop = async () => {
    await daemon.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}
