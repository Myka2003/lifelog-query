import { neon } from '@neondatabase/serverless';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPool } from './pool.js';
import { archiveSQL } from './archive.js';
const typed = new Set(Object.values(archiveSQL));

// Reviewed SQL only. Never generate the policy from incoming requests or at startup.
const policy = JSON.parse(readFileSync(new URL('../queries.lock.json', import.meta.url), 'utf8'));
const published = new Set(policy.public);
const localOnly = new Set(policy.localOnly);
const named = new Map(Object.entries(JSON.parse(readFileSync(new URL('../named-queries.json', import.meta.url), 'utf8'))));

function timingEq(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function authorized(req, env) {
  const expected = env.QUERY_TOKEN;
  if (!expected?.trim()) return false;
  const header = req.headers?.authorization || req.headers?.Authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  return !!m && timingEq(m[1].trim(), expected);
}

function permitted(text, env) {
  const key = createHash('sha256').update(text).digest('hex');
  return (
    published.has(key) ||
    (env.QUERY_PROFILE === 'local' && env.HOST === '127.0.0.1' && localOnly.has(key))
  );
}

// Check the entire deployment manifest BEFORE allowing any database work.
export function publicManifest(statements) {
  if (!Array.isArray(statements) || statements.length !== published.size ||
      new Set(statements).size !== published.size ||
      statements.some(text => typeof text !== 'string' || !permitted(text, {QUERY_PROFILE: 'public'}))) {
    throw Error('Public preload manifest does not match query policy');
  }
  // Only the legacy media SQL comes from a deployment file. Named projections ship with the service.
  return Object.freeze([...new Set([...statements, ...named.values()])]);
}

function conv(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.length < 16) return Number(v);
  return v;
}

function toFrame(rows, convert = conv) {
  if (!rows || rows.length === 0) {
    return { schema: { fields: [] }, data: { values: [] } };
  }
  const names = Object.keys(rows[0]);
  const columns = names.map(() => []);
  for (const row of rows) {
    names.forEach((n, i) => columns[i].push(convert(row[n])));
  }
  const fields = names.map((n, i) => {
    let type = 'string';
    for (const v of columns[i]) {
      if (v !== null) {
        type = typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string';
        break;
      }
    }
    return { name: n, type };
  });
  return { schema: { fields }, data: { values: columns } };
}

export function frameLoader(env, driver = neon, limits) {
  let sql;
  return createPool(async (text, signal) => {
    sql ??= driver(env.DATABASE_URL);
    const rows = await sql.query(text, [], { fetchOptions: { signal } });
    signal.throwIfAborted();
    return toFrame(rows, typed.has(text) ? x => x : conv);
  }, limits);
}

export async function handleDsQuery(body, env, req, driver = neon, pool, signal) {
  if (!authorized(req || {}, env)) {
    return { status: 401, json: { message: 'unauthorized' } };
  }
  const queries = body?.queries;
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > 8) {
    return { status: 400, json: { message: 'queries required (1-8)' } };
  }
  // Check the entire batch before sending even one query to the database.
  const batch = new Map();
  for (const q of queries) {
    const id = q?.refId ?? 'A';
    const byName = q?.queryId !== undefined;
    if (
      (byName ? typeof q.queryId !== 'string' || q.rawSql !== undefined : typeof q?.rawSql !== 'string') ||
      typeof id !== 'string' ||
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id) ||
      batch.has(id)
    ) {
      return { status: 400, json: { message: 'invalid query or duplicate refId' } };
    }
    const text = byName ? named.get(q.queryId) : q.rawSql.trim();
    if (!text || (!byName && !permitted(text, env))) return { status: 403, json: { message: 'query not approved' } };
    batch.set(id, text);
  }
  const results = Object.create(null);
  try {
    const load = pool ?? frameLoader(env, driver);
    const cancel = new AbortController();
    const deadline = AbortSignal.any([signal ?? AbortSignal.timeout(8000), cancel.signal]);
    try {
      await Promise.all(
        Array.from(batch, async ([id, text]) => {
          const frame = await load(text, deadline);
          // The frame is shared by SQL; request-local metadata never enters the cache.
          results[id] = {
            status: 200,
            frames: [{ ...frame, schema: { ...frame.schema, refId: id } }],
          };
        }),
      );
    } finally {
      cancel.abort();
    }
    return { status: 200, json: { results } };
  } catch (err) {
    if (err?.code === 'BUSY') return { status: 503, json: { message: 'busy' } };
    if (err?.name === 'TimeoutError') return { status: 504, json: { message: 'timeout' } };
    // No partial results or database diagnostics in cacheable Glance content.
    return { status: 502, json: { message: 'data unavailable' } };
  }
}
