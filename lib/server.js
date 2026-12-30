import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { authorized, frameLoader, handleDsQuery, publicManifest } from './handler.js';
import { archivePaths, archiveSQL, buildArchive } from './archive.js';
import { createSnapshot, bindPublicAssets } from './snapshot.js';

export function createApp(env, driver) {
  const host = env.HOST || '127.0.0.1';
  const profile = env.QUERY_PROFILE || 'public';
  if (!env.DATABASE_URL?.trim() || !env.QUERY_TOKEN?.trim())
    throw Error('DATABASE_URL and QUERY_TOKEN required');
  if (profile !== 'public' && !(profile === 'local' && host === '127.0.0.1'))
    throw Error('Only public profile may listen outside loopback');
  function limit(name, fallback, min, max) {
    const n = Number(env[name] ?? fallback);
    if (!Number.isInteger(n) || n < min || n > max) throw Error(`Invalid ${name}`);
    return n;
  }
  const port = limit('PORT', 18083, 1, 65535);
  const timeout = limit('QUERY_TIMEOUT_MS', 4500, 50, 30000);
  const capacity = limit('MAX_REQUESTS', 40, 1, 128);
  const grace = limit('DRAIN_MS', 10000, 50, 30000);
  const settings = {
    DATABASE_URL: env.DATABASE_URL,
    QUERY_TOKEN: env.QUERY_TOKEN,
    HOST: host,
    QUERY_PROFILE: profile,
  };
  const parallel = limit('DB_CONCURRENCY', 6, 1, 16);
  const bytes = limit('CACHE_KIB', 2048, 0, 8192) * 1024;
  const preload = env.PUBLIC_PRELOAD_FILE;
  if (preload && (profile !== 'public' || !bytes)) throw Error('Preload needs a public cache budget');
  const live = frameLoader(settings, driver, {
    parallel, bytes, ttl: preload ? 0 : limit('CACHE_TTL_MS', 30000, 0, 60000),
  });
  const mapFile = env.PUBLIC_ASSET_MAP;
  if (mapFile && !preload) throw Error('Asset maps require public preload');
  const fetchFrame = mapFile ? bindPublicAssets(live, JSON.parse(readFileSync(mapFile, 'utf8')),
    (env.PUBLIC_ASSET_FIELDS || '').split(',')) : live;
  const snapshot = preload ? createSnapshot(
    [...publicManifest(JSON.parse(readFileSync(preload, 'utf8'))), ...Object.values(archiveSQL)], fetchFrame,
    { parallel: Math.min(4, parallel), bytes,
      prepare(frames) {
        const pages=buildArchive(frames);
        // Keep only the prepared public documents, never the original archive frames.
        for (const sql of Object.values(archiveSQL)) frames.delete(sql);
        return pages;
      },
      interval: limit('PUBLIC_REFRESH_SECONDS', 3600, 900, 21600) * 1000,
      log: summary => console.log(JSON.stringify(summary)) },
  ) : null;
  const pool = snapshot?.load ?? live;
  const active = new Set();
  let draining;
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000, connectionsCheckingInterval: 1000 },
    async (req, res) => {
      function send(status, value) {
        if (res.destroyed || res.writableEnded) return;
        if (status >= 400) res.setHeader('Connection', 'close');
        if (status === 503) res.setHeader('Retry-After', '1');
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(value));
      }
      const path = req.url.split('?')[0];
      if (draining) return send(503, { message: 'draining' });
      if (req.method === 'GET' && path === '/api/health') return send(200, { status: 'ok' });
      if (req.method === 'GET' && path === '/api/ready') {
        const ready = !snapshot || snapshot.ready();
        return send(ready ? 200 : 503, { status: ready ? 'ready' : 'unavailable' });
      }
      if (req.method === 'GET' && archivePaths.test(req.url) && snapshot) {
        if (!snapshot.ready()) return send(503,{message:'unavailable'});
        const doc=snapshot.document(req.url);
        if (!doc) return send(404,{message:'not found'});
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
          'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
        return res.end(doc);
      }
      if (req.method !== 'POST' || path !== '/api/ds/query')
        return send(404, { message: 'not found' });
      if (!authorized(req, settings)) return send(401, { message: 'unauthorized' });
      if (active.size >= capacity) return send(503, { message: 'busy' });
      const controller = new AbortController();
      active.add(controller);
      const timer = setTimeout(() => {
        controller.abort(new DOMException('deadline', 'TimeoutError'));
        send(504, { message: 'timeout' });
      }, timeout);
      const release = () => {
        if (!active.delete(controller)) return;
        clearTimeout(timer);
        controller.abort();
      };
      res.once('close', release);
      res.once('finish', release);
      let body;
      try {
        const chunks = [];
        let size = 0;
        for await (const buf of req) {
          size += buf.length;
          if (size > 65536) return send(413, { message: 'payload too large' });
          chunks.push(buf);
        }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return send(400, { message: 'invalid JSON' });
      }
      if (controller.signal.aborted) return;
      const { status, json } = await handleDsQuery(
        body,
        settings,
        req,
        driver,
        pool,
        controller.signal,
      );
      send(status, json);
    },
  );
  if (snapshot) {
    server.once('listening', snapshot.refresh);
    server.once('close', snapshot.stop);
  }
  server.maxConnections = capacity + 32;
  server.keepAliveTimeout = 3000;
  function shutdown() {
    snapshot?.stop();
    draining ??= new Promise((resolve) => {
      const timer = setTimeout(() => {
        for (const c of active) c.abort();
        server.closeAllConnections();
      }, grace);
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    return draining;
  }
  return { server, host, port, shutdown };
}
