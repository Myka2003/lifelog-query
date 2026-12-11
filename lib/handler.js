import { neon } from '@neondatabase/serverless';
import { timingSafeEqual } from 'node:crypto';

const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|truncate|copy|grant|revoke|vacuum|analyze|call|do)\b/i;

function timingEq(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function authorized(req, env) {
  const expected = env.QUERY_TOKEN || env.GRAFANA_VIEWER_TOKEN || '';
  if (!expected) return env.ALLOW_UNAUTHENTICATED === '1';
  const header = req.headers?.authorization || req.headers?.Authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  return !!m && timingEq(m[1].trim(), expected);
}

function cleanSql(raw) {
  if (typeof raw !== 'string') throw new Error('rawSql missing');
  let sql = raw.trim();
  if (sql.endsWith(';')) sql = sql.slice(0, -1).trim();
  if (sql.includes(';')) throw new Error('multiple statements not allowed');
  if (!/^(select|with)\b/i.test(sql)) throw new Error('only SELECT/WITH queries allowed');
  if (FORBIDDEN.test(sql)) throw new Error('forbidden keyword in query');
  return sql;
}

function conv(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.length < 16) return Number(v);
  return v;
}

function toFrame(refId, rows) {
  if (!rows || rows.length === 0) {
    return { schema: { refId, fields: [] }, data: { values: [] } };
  }
  const names = Object.keys(rows[0]);
  const columns = names.map(() => []);
  for (const row of rows) {
    names.forEach((n, i) => columns[i].push(conv(row[n])));
  }
  const fields = names.map((n, i) => {
    let type = 'string';
    for (const v of columns[i]) {
      if (v !== null) { type = typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string'; break; }
    }
    return { name: n, type };
  });
  return { schema: { refId, fields }, data: { values: columns } };
}

export async function handleDsQuery(body, env, req) {
  if (!authorized(req || {}, env)) {
    return { status: 401, json: { message: 'unauthorized' } };
  }
  const queries = body?.queries;
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > 8) {
    return { status: 400, json: { message: 'queries required (1-8)' } };
  }
  const url = env.DATABASE_URL;
  if (!url) return { status: 500, json: { message: 'DATABASE_URL not configured' } };
  const sql = neon(url);
  const results = {};
  for (const q of queries) {
    const refId = q.refId || 'A';
    try {
      const text = cleanSql(q.rawSql);
      const rows = await sql.query(text);
      results[refId] = { status: 200, frames: [toFrame(refId, rows)] };
    } catch (e) {
      results[refId] = { status: 400, error: { message: String(e?.message || e).slice(0, 500) }, frames: [] };
    }
  }
  return { status: 200, json: { results } };
}
