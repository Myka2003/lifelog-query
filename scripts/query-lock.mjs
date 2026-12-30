// Review the SQL diff first. Emit a candidate lock on stdout, never update it at runtime.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
if (!root) throw Error('Usage: node scripts/query-lock.mjs <site/config/pages> [--check]');
// Old web images still use this file during two-phase upgrades/rollback.
const legacy = JSON.parse(readFileSync(new URL('./legacy-media.json',import.meta.url),'utf8'));
const publicSQL = new Set(legacy);
const policy = { public: [...publicSQL].map(s=>createHash('sha256').update(s).digest('hex')).sort(), localOnly: [] };
const named = JSON.parse(readFileSync(new URL('../named-queries.json',import.meta.url),'utf8'));
const ids = ['sport.wall','sport.points','sport.latest']; // rollback only
for (const [page,prefix,domain] of [['health','sport.','sport'],['engineering','engineering.github.','engineering'],['media','media.','media']]) {
  const src = readFileSync(join(root,page+'.yml'),'utf8');
  const refs = [...src.matchAll(/^ +queryId: +([a-z.]+)$/gm)].map(m=>m[1]);
  if (src.includes('rawSql:') || !src.includes('/archive/v1/'+domain+'/preview') || !refs.length ||
      refs.length !== (src.match(/\bqueryId:/g)||[]).length || refs.some(id=>!id.startsWith(prefix)))
    throw Error(page+': expected named projections only');
  ids.push(...refs);
}
if (JSON.stringify(ids.sort()) !== JSON.stringify(Object.keys(named).sort())) throw Error('Named projection mismatch');
if (policy.localOnly.some(key => policy.public.includes(key))) throw Error('Public and private query overlap');
const result = JSON.stringify(policy, null, 2) + '\n';
if (process.argv.includes('--check') || process.argv.includes('--public-manifest')) {
  if (result !== readFileSync(new URL('../queries.lock.json', import.meta.url), 'utf8')) throw Error('Query lock mismatch');
  if (process.argv.includes('--public-manifest')) process.stdout.write(JSON.stringify([...publicSQL]) + '\n');
  else console.log(`Approved statements: ${policy.public.length} media, ${ids.length} named, ${policy.localOnly.length} loopback only`);
} else process.stdout.write(result);
