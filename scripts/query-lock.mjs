// Review the SQL diff first. Emit a candidate lock on stdout, never update it at runtime.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
if (!root) throw Error('Usage: node scripts/query-lock.mjs <site/config/pages> [--check]');
const publicSQL = new Set();
function keys(page) {
  const src = readFileSync(join(root, `${page}.yml`), 'utf8');
  const rows = [...src.matchAll(/^ +rawSql: +(.+)$/gm)];
  if (!rows.length || rows.length !== (src.match(/\brawSql:/g) || []).length) throw Error(`Invalid ${page} queries`);
  return [...new Set(rows.map(([, raw]) => {
    const q = JSON.parse(raw).trim();
    if (!/^(SELECT|WITH)\b/i.test(q) || q.replace(/;$/, '').includes(';')) throw Error('Expected a single read query');
    if (page === 'media') publicSQL.add(q);
    return createHash('sha256').update(q).digest('hex');
  }))].sort();
}
const policy = { public: keys('media'), localOnly: [] };
const named = JSON.parse(readFileSync(new URL('../named-queries.json',import.meta.url),'utf8'));
const health = readFileSync(join(root,'health.yml'),'utf8');
const ids = [...health.matchAll(/^ +queryId: +([a-z.]+)$/gm)].map(m=>m[1]);
if (health.includes('rawSql:') || JSON.stringify(ids.sort()) !== JSON.stringify(Object.keys(named).sort()))
  throw Error('Health must use the reviewed named views exactly once');
if (policy.localOnly.some(key => policy.public.includes(key))) throw Error('Public and private query overlap');
const result = JSON.stringify(policy, null, 2) + '\n';
if (process.argv.includes('--check') || process.argv.includes('--public-manifest')) {
  if (result !== readFileSync(new URL('../queries.lock.json', import.meta.url), 'utf8')) throw Error('Query lock mismatch');
  if (process.argv.includes('--public-manifest')) process.stdout.write(JSON.stringify([...publicSQL]) + '\n');
  else console.log(`Approved statements: ${policy.public.length} media, ${ids.length} named, ${policy.localOnly.length} loopback only`);
} else process.stdout.write(result);
