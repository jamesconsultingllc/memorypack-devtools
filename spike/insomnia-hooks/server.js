'use strict';

// Local test API for the spike. Loopback only.
//   GET /api/widgets            200 MemoryPack List<WidgetDto>   (mapped, array)
//   GET /api/widgets?empty=1    200 MemoryPack empty list        (mapped, array)
//   GET /api/widgets/{id}       200 MemoryPack WidgetDto         (mapped, single)
//   GET /api/malformed/{id}     200 MemoryPack, truncated bytes  (mapped, must fail safe)
//   GET /api/unmapped           200 MemoryPack WidgetDto         (not in route map)
//   GET /api/json               200 application/json
//   GET /api/error              500 MemoryPack bytes             (non-2xx)
// Any route: ?delay=<ms> delays the response (for concurrency checks).

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 5099);
const fixtures = name => fs.readFileSync(path.join(__dirname, 'fixtures', name));
const MP = 'application/x-memorypack';

function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': body.length });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const delay = Math.min(Number(url.searchParams.get('delay') || 0), 10000);
  setTimeout(() => {
    const p = url.pathname;
    if (req.method !== 'GET') return send(res, 405, 'text/plain', Buffer.from('method not allowed'));
    if (p === '/api/widgets') return send(res, 200, MP, fixtures(url.searchParams.get('empty') ? 'empty.bin' : 'widgets.bin'));
    if (/^\/api\/widgets\/[^/]+$/.test(p)) return send(res, 200, MP, fixtures('widget.bin'));
    if (/^\/api\/malformed\/[^/]+$/.test(p)) return send(res, 200, MP, fixtures('widget.bin').subarray(0, 20));
    if (p === '/api/unmapped') return send(res, 200, MP, fixtures('widget.bin'));
    if (p === '/api/json') return send(res, 200, 'application/json', Buffer.from(JSON.stringify({ hello: 'json' })));
    if (p === '/api/error') return send(res, 500, MP, fixtures('widget.bin'));
    return send(res, 404, 'text/plain', Buffer.from('not found'));
  }, delay);
});

server.listen(PORT, '127.0.0.1', () => console.log(`spike server on http://127.0.0.1:${PORT}`));
module.exports = server;
