import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildArchive, archivePaths, archiveSQL } from '../lib/archive.js';
const id = 'f52ed695-1695-4285-b51c-e336cbda7d01';
const list = 'dde323e6-0bb4-4230-afe5-02046420ce4c';
function make(domain,rows) {
  const names = Object.keys(rows[0]||{});
  const frames = new Map(Object.values(archiveSQL).map(sql=>[sql,{schema:{fields:[]},data:{values:[]}}]));
  frames.set(archiveSQL[domain],{schema:{fields:names.map(name=>({name}))},data:{values:names.map(n=>rows.map(r=>r[n]))}});
  return buildArchive(frames);
}
test('public projections split summary, library, and detail; only safe values',()=>{
  const data=make('media',[{id,kind:'film',title:'Story',year:2000,url:'javascript:x',cov:'https://unapproved.example/',
    events:[['2026-01-05',5,'review'],['2024-01-02',3,'before']],lists:[[list,'Best',1]],secret:'forbidden'}]);
  const read=path=>JSON.parse(data.get('/archive/v1/media/'+path));
  assert.equal(read('preview').cols[1][0].highlights.length,2);
  assert.equal(read('index').items.length,1);
  assert.equal(read('index').items[0].dates.length,2);
  assert.equal(read(id).timeline.length,2);
  assert.equal(read(id).links[0].list,list);
  assert.equal(read('index').items[0].memberships[0][1],1);
  assert.doesNotMatch(data.get('/archive/v1/media/index'),/before|review"/);
  assert.doesNotMatch([...data.values()].join(''),/forbidden|unapproved|javascript:/);
});
test('different sessions on one day have independent keys, no coordinates, curves only in detail',()=>{
  const data=make('sport',[id,list].map(id=>({id,kind:'跑步',day:'2026-01-01',meters:1800,seconds:600,
    sig:'M12,12L20,20',samples:[[1,120,6,40,0.2]],lat:17,session_id:1})));
  assert.equal(JSON.parse(data.get('/archive/v1/sport/index')).items.length,2);
  assert.deepEqual(JSON.parse(data.get('/archive/v1/sport/'+id)).series[1],[120]);
  assert.doesNotMatch(data.get('/archive/v1/sport/index'),/series|120|session_id|"lat"/);
  assert.throws(()=>make('sport',[{id},{id}]));
});
test('archive URL allowlist: no SQL, alternate spelling, raw IDs or query',()=>{
  for(const p of ['/archive/v1/media/index','/archive/v1/engineering/preview','/archive/v1/sport/'+id])assert.ok(archivePaths.test(p));
  for(const p of ['/archive/v1/media/raw','/archive/v1/sport/2','/archive/v1/media/../index','/archive/v1/sport/index?q=a','/archive/v1/media/index/']) assert.ok(!archivePaths.test(p));
  assert.equal(JSON.parse(make('media',[]).get('/archive/v1/media/index')).items.length,0);
});

test('prepared documents publish atomically, enforce the byte cap, and expire',async()=>{
  const {createSnapshot}=await import('../lib/snapshot.js');
  let now=0,next='first';
  const cache=createSnapshot(['s'],async()=>next,{bytes:18,now:()=>now,maxAge:12,prepare(frames){
    const raw=frames.get('s');frames.delete('s');return new Map([['doc',raw.repeat(2)]]);
  }});
  try {
    assert.equal(await cache.refresh(),true);assert.equal(cache.document('doc'),'firstfirst');
    next='too-large';assert.equal(await cache.refresh(),false);assert.equal(cache.document('doc'),'firstfirst');
    now=13;assert.equal(cache.document('doc'),undefined);
  } finally {cache.stop()}
});
