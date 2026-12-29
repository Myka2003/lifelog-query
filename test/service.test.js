import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { handleDsQuery } from '../lib/handler.js';

const env = { QUERY_TOKEN: 'unit-test', DATABASE_URL: 'postgres://test:test@example.invalid/test' };
const req = { headers: { authorization: 'Bearer unit-test' } };
const media = "SELECT DISTINCT to_char(local_date,'YYYY') AS y FROM media.consume WHERE deleted_at IS NULL ORDER BY y DESC;";
const health = 'SELECT DISTINCT to_char(local_date,\'YYYY\') AS y FROM activity.session ORDER BY y DESC;';
const body = (rawSql = media) => ({ queries: [{ refId: 'A', rawSql }] });
const neverConnect = () => { throw new Error('driver should not be reached'); };
const fake = () => ({ query: async () => [{ y: '2025', label: 'x' }, { y: '2026', label: 'y' }] });

test('legacy switches cannot enable anonymous access', async () => {
  const r = await handleDsQuery({}, { ALLOW_UNAUTHENTICATED: '1' }, {}, neverConnect);
  assert.equal(r.status, 401);
  assert.equal((await handleDsQuery(body(), env, {}, neverConnect)).status, 401);
});

test('invalid requests and unknown SQL fail before database access', async () => {
  for (const payload of [{}, { queries: [null] }, { queries: Array(9).fill(body().queries[0]) },
    { queries: [{refId: '__proto__', rawSql: media}] }, { queries: [...body().queries, ...body().queries] }]) {
    assert.equal((await handleDsQuery(payload, env, req, neverConnect)).status, 400);
  }
  for (const sql of ['SELECT 1', health, `${media} SELECT 1`, media.replace('DESC', 'ASC')]) {
    assert.equal((await handleDsQuery(body(sql), env, req, neverConnect)).status, 403);
  }
  assert.equal((await handleDsQuery({ queries: [...body().queries, {refId: 'B',rawSql: health}] }, env, req, neverConnect)).status, 403);
});

test('engineering exposes the two calendar contracts only', async () => {
  for (const suffix of ['heat','years','repo','raw','heat;','']) {
    const allowed = ['heat','years'].includes(suffix);
    const queryId = 'engineering.github.' + suffix;
    const r = await handleDsQuery({queries:[{refId:'A',queryId}]},env,req,allowed ? fake : neverConnect);
    assert.equal(r.status,allowed ? 200 : 403);
  }
  for (const sql of ['SELECT * FROM serving.engineering_github_heat','SELECT * FROM engineering.repository'])
    assert.equal((await handleDsQuery(body(sql),env,req,neverConnect)).status,403);
});

test('only the seven named sports views can supply public sports frames', async () => {
  const named = queryId => ({ queries: [{refId:'A',queryId}] });
  for (const name of ['heat','years','wall','points','latest','weeks','sleep']) {
    const r = await handleDsQuery(named('sport.' + name),env,req,fake);
    assert.equal(r.status,200);
  }
  for (const name of ['sport.raw','sport.heat; DELETE', 'toString', '__proto__'])
    assert.equal((await handleDsQuery(named(name),env,req,neverConnect)).status,403);
  assert.equal((await handleDsQuery({queries:[{queryId:'sport.heat',rawSql:media}]},env,req,neverConnect)).status,400);
  assert.equal((await handleDsQuery(body('SELECT * FROM serving.sport_heat'),env,req,neverConnect)).status,403);
});

test('approved SQL keeps columnar frames; raw health access is retired on both profiles', async () => {
  const r = await handleDsQuery(body(), env, req, fake);
  assert.deepEqual(r.json.results.A.frames[0].data.values, [[2025, 2026], ['x', 'y']]);
  const local = { ...env, QUERY_PROFILE: 'local', HOST: '127.0.0.1' };
  assert.equal((await handleDsQuery(body(health), local, req, neverConnect)).status, 403);
  assert.equal((await handleDsQuery(body(health), {...local, HOST: '0.0.0.0'}, req, neverConnect)).status, 403);
});

test('database errors never echo data, credentials or SQL', async () => {
  const r = await handleDsQuery(body(), env, req, () => ({ query: async () => {throw Error('sensitive-fixture');} }));
  assert.equal(r.status, 502);
  assert.equal(JSON.stringify(r).includes('sensitive-fixture'), false);
});

test('startup requires explicit secrets and rejects private non-loopback configuration', async () => {
  const { createApp } = await import('../lib/server.js');
  for (const opts of [{}, { ...env, QUERY_TOKEN: '' }, { ...env, DATABASE_URL: '' }, { ...env, PORT: '-1' },
    { ...env, QUERY_PROFILE: 'other' }, { ...env, QUERY_PROFILE: 'local', HOST: '0.0.0.0' }]) {
    assert.throws(() => createApp(opts));
  }
});

test('HTTP probes are shallow; JSON and body limits are enforced', async t => {
  const { createApp } = await import('../lib/server.js');
  const { server, host } = createApp(env, fake);
  assert.equal(host, '127.0.0.1');
  server.listen(0, host);
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://${host}:${server.address().port}`;
  const post = (text, headers = req.headers) => fetch(`${base}/api/ds/query`, { method: 'POST', headers, body: text });
  assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), {status:'ok'});
  assert.equal((await post('{}', {})).status, 401);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post('a'.repeat(65537))).status, 413);
  assert.equal((await post(JSON.stringify(body()))).status, 200);
  assert.equal((await fetch(`${base}/other`)).status, 404);
});
