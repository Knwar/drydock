// A tiny app for previews: answers HTTP with what host it was asked for, and echoes on an upgraded socket.
const http = require('node:http');
const s = http.createServer((q, r) => r.end(`hello from the app at ${q.headers['x-forwarded-host']} ${q.url}`));
s.on('upgrade', (q, sock) => {
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
  sock.on('data', (d) => sock.write(d));
});
s.listen(Number(process.argv[2]), '127.0.0.1', () => console.log('listening'));
