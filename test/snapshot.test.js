import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createSnapshot, bindPublicAssets } from '../lib/snapshot.js';
import { publicManifest } from '../lib/handler.js';
import { createApp } from '../lib/server.js';

const signal = AbortSignal.timeout(10000);
test('public asset rewriting only matches an exact approved URL in configured image columns', async () => {
  const src='https://bucket.example/film/1.jpg', target='/assets/covers/film/1.jpg';
  const frame={schema:{fields:[{name:'cov'},{name:'comment'}]},data:{values:[[src,src+'?v=1'],[src]]}};
  const load=bindPublicAssets(async()=>frame,{[src]:target},['cov']);
  assert.deepEqual((await load('sample',signal)).data.values,[[target,src+'?v=1'],[src]]);
  assert.equal(frame.data.values[0][0],src);
  for (const invalid of ['/assets/../x','//example.invalid/secret','/assets/secret.js','/assets/name.png?skip']) {
    assert.throws(()=>bindPublicAssets(async()=>frame,{[src]:invalid},['cov']));
  }
  assert.throws(()=>bindPublicAssets(async()=>frame,{'http://example.invalid':target},['cov']));
});
test('missing, fabricated, duplicate or local preload manifests cannot start execution', () => {
  assert.throws(() => publicManifest([]));
  assert.throws(() => publicManifest(Array(18).fill('select 1')));
  assert.throws(() => publicManifest(Array.from({length:18},(_,i) => `select ${i}`)));
  assert.throws(() => createApp({ HOST:'127.0.0.1',QUERY_PROFILE:'local',QUERY_TOKEN:'test',DATABASE_URL:'unit',PUBLIC_PRELOAD_FILE:'no' }), /public cache/);
});
test('one bounded refresh publishes all results or retains the previous generation', async t => {
  let generation=1, time=0, work=0, high=0, calls=0;
  const store=createSnapshot(['a','b','c'],async key=>{
    calls++; high=Math.max(high, ++work); await sleep(5);work--;
    if (generation===2 && key==='c') throw Error('DB unavailable');
    return generation;
  },{now:()=>time,maxAge:100,parallel:2});
  t.after(()=>store.stop());
  await assert.rejects(store.load('a',signal),{code:'BUSY'});
  const pending=store.refresh();assert.equal(pending,store.refresh());await pending;
  assert.equal(high,2);assert.equal(calls,3);assert.equal(await store.load('a',signal),1);
  generation=2; assert.equal(await store.refresh(),false);assert.equal(await store.load('a',signal),1);
  time=101;assert.equal(store.ready(),false);await assert.rejects(store.load('a',signal));
  generation=3;await store.refresh();assert.equal(await store.load('c',signal),3);
  await assert.rejects(store.load('x',signal));
});
test('over-budget, shutdown and timeout never publish incomplete frames',async()=>{
  const huge=createSnapshot(['x'],async()=> 'huge',{bytes:1});
  assert.equal(await huge.refresh(),false);assert.equal(huge.ready(),false);huge.stop();
  for(const stop of [false,true]){
    const store=createSnapshot(['x'],async (_,signal)=>sleep(300,1,{signal}),{deadline:20});
    const pending=store.refresh();if(stop)store.stop();
    assert.equal(await pending,false);assert.equal(store.ready(),false);store.stop();
  }
});
