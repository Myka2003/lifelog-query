import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../lib/server.js';
import { createPool } from '../lib/pool.js';

const media =
  "SELECT DISTINCT to_char(local_date,'YYYY') AS y FROM media.consume WHERE deleted_at IS NULL ORDER BY y DESC;";
const env = { QUERY_TOKEN: 'test', DATABASE_URL: 'postgres://unit.invalid/db' };
const job = (id = 'A') => ({
  method: 'POST',
  headers: { authorization: 'Bearer test' },
  body: JSON.stringify({ queries: [{ rawSql: media, refId: id }] }),
});
async function start(t, query, opts = {}) {
  const { server, shutdown } = createApp({ ...env, ...opts }, () => ({ query }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}/api`, shutdown, server };
}

test('32 callers share one fetch, including different refIds; auth first; liveness is shallow', async (t) => {
  let calls = 0;
  const { base } = await start(t, async () => {
    calls++;
    await sleep(35);
    return [{ year: 2026 }];
  });
  await fetch(base + '/health');
  assert.equal(calls, 0);
  await Promise.all(
    Array.from({ length: 32 }, async (_, i) => {
      const id = 'r' + i;
      const r = await fetch(base + '/ds/query', job(id));
      const b = await r.json();
      assert.equal(b.results[id].frames[0].schema.refId, id);
    }),
  );
  assert.equal(calls, 1);
  assert.equal((await fetch(base + '/ds/query', { ...job(), headers: {} })).status, 401);
  assert.equal((await fetch(base + '/ds/query', job())).status, 200);
  assert.equal(calls, 1);
});

test('bounds distinct work and queued jobs; overflow fails fast, failed results are not reused', async () => {
  let active = 0,
    peak = 0,
    failed = 0;
  const load = createPool(
    async (s) => {
      peak = Math.max(peak, ++active);
      await sleep(15);
      active--;
      if (s === 'err') {
        failed++;
        throw Error('fail');
      }
      return [s];
    },
    { parallel: 2, queued: 1 },
  );
  const first = ['a', 'b', 'c'].map((k) => load(k));
  await assert.rejects(load('d'), { code: 'BUSY' });
  await Promise.all(first);
  assert.equal(peak, 2);
  await assert.rejects(load('err'));
  await assert.rejects(load('err'));
  assert.equal(failed, 2);
});

test('TTL and byte budget evict entries; one cancelled subscriber does not kill another', async () => {
  let time = 0,
    n = 0;
  const load = createPool(
    async (k, signal) => {
      n++;
      await sleep(2);
      signal.throwIfAborted();
      return k;
    },
    { ttl: 10, bytes: 4, now: () => time },
  );
  const ac = new AbortController();
  const a = load('a', ac.signal),
    b = load('a');
  ac.abort();
  await assert.rejects(a);
  assert.equal(await b, 'a');
  assert.equal(n, 1);
  await load('b');
  await load('a');
  assert.equal(n, 3);
  time += 11;
  await load('a');
  assert.equal(n, 4);
  await load('oversize');
  await load('oversize');
  assert.equal(n, 6);
});

test('timeout aborts database fetch; cancelling the only requester propagates', async (t) => {
  let aborts = 0;
  const { base } = await start(
    t,
    (_q, _args, { fetchOptions: { signal } }) =>
      new Promise((_, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            aborts++;
            reject(signal.reason);
          },
          { once: true },
        ),
      ),
    { QUERY_TIMEOUT_MS: '180' },
  );
  assert.equal((await fetch(base + '/ds/query', job())).status, 504);
  const ctrl = new AbortController();
  const p = fetch(base + '/ds/query', { ...job(), signal: ctrl.signal });
  await sleep(40);
  ctrl.abort();
  await assert.rejects(p);
  await sleep(30);
  assert.equal(aborts, 2);
});

test('drain finishes active request, then closes, with no dependency on new queries', async (t) => {
  const go = Promise.withResolvers();
  const { base, shutdown, server } = await start(t, async () => {
    go.resolve();
    await sleep(45);
    return [{ ok: true }];
  });
  const r = fetch(base + '/ds/query', job());
  await go.promise;
  const stopping = shutdown();
  assert.equal((await r).status, 200);
  await stopping;
  assert.equal(server.listening, false);
});

test('a stuck fetch is cancelled at the drain deadline, and shutdown is idempotent', async (t) => {
  const started = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const { base, shutdown } = await start(
    t,
    (_sql, _args, { fetchOptions: { signal } }) => {
      started.resolve();
      return new Promise((_, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            cancelled.resolve();
            reject(signal.reason);
          },
          { once: true },
        ),
      );
    },
    { DRAIN_MS: '80' },
  );
  const request = fetch(base + '/ds/query', job()).catch(() => null);
  await started.promise;
  const drain = shutdown();
  assert.equal(shutdown(), drain);
  await drain;
  await cancelled.promise;
  assert.notEqual((await request)?.status, 200);
});

test('at the admission limit, health stays available and overflow returns 503', async (t) => {
  const go = Promise.withResolvers(),
    release = Promise.withResolvers();
  const { base } = await start(
    t,
    async () => {
      go.resolve();
      await release.promise;
      return [];
    },
    { MAX_REQUESTS: '1' },
  );
  const first = fetch(base + '/ds/query', job());
  await go.promise;
  try {
    assert.equal((await fetch(base + '/health')).status, 200);
    assert.equal((await fetch(base + '/ds/query', job())).status, 503);
  } finally {
    release.resolve();
    await first;
  }
});
