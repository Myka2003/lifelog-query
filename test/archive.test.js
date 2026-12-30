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
test('insights count every experience, no list-only work, reviews once per work',()=>{
  const data=make('media',[{id,kind:'film',events:[['2024-01-01',4,'a'],['2024-01-01',5,'b']],lists:[]},
    {id:list,kind:'book',events:[],lists:[[list,'Reading',1]]}]);
  const {metrics,distribution}=JSON.parse(data.get('/archive/v1/media/preview'));
  assert.deepEqual(metrics[1],[2,2,1]);assert.deepEqual(distribution[1],[2,0]);
  assert.equal(distribution[2][0],'?library=1&events=1&kind=film');
  assert.deepEqual(JSON.parse(make('media',[]).get('/archive/v1/media/preview')).metrics[1],[0,0,0]);
});
test('language denominator covers all repositories, not projects or only five labels',()=>{
  const rows=['C++','CSS','CSS','Swift','Rust','Go','C#','',null].map((language,i)=>({
    id:id.slice(0,-1)+i,kind:i===8?'project':'repository',language,title:'Item',day:'2025-02-02',related:[]}));
  const json=JSON.parse(make('engineering',rows).get('/archive/v1/engineering/preview'));
  const [labels,values,urls]=json.distribution;
  assert.equal(values.reduce((a,b)=>a+b,0),8);assert.equal(labels.length,7);
  assert.equal(labels[0],'CSS');assert.ok(labels.includes('未标注'));
  assert.ok(urls.includes('?library=1&kind=repository&language=C%2B%2B'));
  assert.equal(json.ranking[0].length,4);assert.equal(json.cols[1][0].highlights.length,2);
  assert.deepEqual(json.wall[1][0].highlights,[]);
});
test('two sessions on one day count twice, activity days once',()=>{
  const data=make('sport',[id,list].map(id=>({id,day:'2025-05-01',kind:'步行',samples:[]})));
  const {metrics,distribution}=JSON.parse(data.get('/archive/v1/sport/preview'));
  assert.deepEqual(metrics[1],[2,1,1]);assert.deepEqual(distribution[1],[2]);
});
test('non-GPS signals keep units, provenance and seconds when short; no private fields',()=>{
  const read=basis=>JSON.parse(make('sport',[{id,kind:'运动',day:'2025-02-02',seconds:18,hr:102,peak:119,basis,
    samples:[[0,102,null,null,null],[0.25,119,null,null,null]],raw_id:1234,sig:''}]).get('/archive/v1/sport/'+id));
  const sample=read('observed');assert.ok(sample.meta.includes('18 秒'));
  assert.ok(sample.metrics.some(([label])=>label==='采样均值'));
  assert.ok(sample.metrics.some(([label])=>label==='采样峰值'));
  assert.doesNotMatch(JSON.stringify(sample),/raw_id|最高心率|observed|session_id/);
  assert.equal(sample.series[1].length,2);
  assert.ok(read('linked_observed').metrics.some(([,v])=>v==='按分钟匹配'));
  assert.ok(read('recorded').metrics.some(([label])=>label==='平均心率'));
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
