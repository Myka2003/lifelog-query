import { createServer } from 'node:http';
import { handleDsQuery } from './lib/handler.js';

const port = Number(process.env.PORT || 18083);
const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const send = (status, obj) => {
    const data = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
    res.end(data);
  };
  if (req.method === 'GET' && url.pathname === '/api/health') return send(200, { status: 'ok' });
  if (req.method === 'POST' && url.pathname === '/api/ds/query') {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const { status, json } = await handleDsQuery(body, process.env, req);
      send(status, json);
    });
    return;
  }
  send(404, { message: 'not found' });
});
server.listen(port, '127.0.0.1', () => console.log(`lifelog-query local on http://127.0.0.1:${port}`));
