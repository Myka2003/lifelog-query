// Only reviewed daily/collection projections; IDs never enter SQL.
export const archiveSQL = Object.freeze({
  "media": "SELECT id,kind,title,original,year,creator,platform,url,cov,events,lists FROM serving.archive_media ORDER BY id",
  "sport": "SELECT id,kind,day,pos,meters,seconds,hr,peak,kcal,sig,samples,basis FROM serving.archive_sport ORDER BY pos",
  "engineering": "SELECT id,kind,title,summary,language,day,url,related FROM serving.archive_engineering ORDER BY day DESC NULLS LAST,title"
});
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const archivePaths = new RegExp('^/archive/v1/(media|sport|engineering)/(preview|index|'+uuid.source.slice(1,-1)+')$');
const title = {media:'文娱记录',sport:'运动记录',engineering:'工程作品'};
const mediums = {film:'影视',music:'音乐',game:'游戏',book:'读书',series:'剧集'};
const modes = {project:'项目',repository:'仓库'};
const order = (a,b) => (b.day||'').localeCompare(a.day||'') || (a.pos||0)-(b.pos||0);
const short = (x,n=64) => x && x.length>n ? x.slice(0,n)+'…' : x;
const compact = a => a.filter(Boolean).join(' · ');
const asset = url => /^\/assets\/covers\/(film|game|music|book)\/\d+\.(jpg|png)$/.test(url) ? url : undefined;
function rows(frame) {
  const cols=frame.data.values, fields=frame.schema.fields;
  return (cols[0]??[]).map((_,i)=>Object.fromEntries(fields.map(({name},j)=>[name,cols[j][i]])));
}
function media(r,lists) {
  const {id,kind,events}=r;
  const date=events[0]?.[0], score=events[0]?.[1];
  const item={id,kind,label:mediums[kind],title:String(r.title),cover:asset(r.cov),day:date,score,
    dates:events.map(e=>e[0]),scores:events.map(e=>e[1]),meta:r.year,by:compact([r.creator,r.platform]),
    reviewed:events.some(e=>e[2])||undefined,memberships:[]};
  const links=[];
  for (const [list,label,rank] of r.lists) {
    if(!uuid.test(list))throw Error('invalid public list');
    if(!lists.has(list)) lists.set(list,{id:list,title:label||item.label,rows:[]});
    lists.get(list).rows.push({rank,id,cover:item.cover});
    item.memberships.push([list,rank]);links.push({list,title:label,meta:'#'+rank});
  }
  const timeline=events.map(([day,score,text])=>({day,score,text}));
  return {item,detail:{...item,links,timeline,subtitle:r.original,section:'我的记录',
    url:/^https:\/\/(movie|music|book|www)\.douban\.com\//.test(r.url)?r.url:undefined}};
}
function sport(r) {
  const {id,kind,day,meters,seconds,hr,peak,kcal,sig}=r;
  if(sig && !/^M\d+,\d+(L\d+,\d+)+$/.test(sig))throw Error('invalid signature');
  if(!Array.isArray(r.samples)||r.samples.length>64||r.samples.some(a=>a.length!==5||a.some(v=>v!==null&&!Number.isFinite(v))))throw Error('invalid samples');
  const dist=meters>0 ? (meters/1000).toFixed(2)+' km' : null;
  const duration=seconds>0 ? (seconds<60?seconds+' 秒':Math.round(seconds/60)+' 分钟') : null;
  const observed=r.basis==='observed',matched=observed||r.basis==='linked_observed';
  const heartbeat=hr>0?(observed?'采样 ':'')+hr+' bpm':null;
  const item={id,kind,label:kind,title:kind,day,sig,pos:r.pos,meta:compact([dist,duration,heartbeat])};
  const metrics=[['距离',dist],['时长',duration],[observed?'采样均值':'平均心率',hr>0 && hr+' bpm'],
    [observed?'采样峰值':'最高心率',peak>0 && peak+' bpm'],['消耗',kcal>0 && kcal+' kcal'],
    ['心率摘要',(r.basis==='linked'||r.basis==='linked_observed')&&'关联运动记录'],
    ['心率曲线',matched&&'按分钟匹配']].filter(x=>x[1]);
  return {item,detail:{...item,metrics,series:[0,1,2,3,4].map(i=>r.samples.map(a=>a[i]))}};
}
function engineering(r) {
  const {id,kind,title,day,language,summary}=r;
  const links=r.related.map(([id,title])=>({id,title}));
  const item={id,kind,title,day,label:modes[kind],blurb:short(summary),meta:kind==='repository'?(language?.trim()||'未标注'):links.length+' 个仓库'};
  return {item,detail:{...item,links,section:kind==='project'?'关联仓库':'所属项目',text:summary,
    url:/^https:\/\/github\.com\/Myka2003\/[a-z0-9_-]+$/i.test(r.url)?r.url:undefined}};
}
// Derive only from the complete visible frames, never from a preview slice or a second database read.
const columns = (rows,n) => Array.from({length:n},(_,i)=>rows.map(r=>r[i]));
const path = fields => '?'+new URLSearchParams(fields);
function insights(domain,items,tabs,reviews,preview) {
  if(domain==='media') {
    const counts=new Map();
    let total=0;
    for(const i of items) {
      total+=i.dates.length;
      counts.set(i.kind,(counts.get(i.kind)||0)+i.dates.length);
    }
    const all={library:1,events:1};
    return {
      metrics:columns([
        ['累计记录',total,'次',path(all)],
        ['影视观看',counts.get('film')||0,'次',path({...all,kind:'film'})],
        ['评价过的作品',reviews.length,'',path({library:1,reviews:1})]
      ],4),
      distribution:columns(tabs.map(t=>[t.label,counts.get(t.id),path({...all,kind:t.id}),Object.keys(mediums).indexOf(t.id)]),4)
    };
  }
  if(domain==='sport') {
    const days=new Set(items.map(i=>i.day).filter(Boolean));
    const tones=new Map(['跑步','室内跑步','力量训练','椭圆机','步行','骑行','徒步','登阶'].map((k,i)=>[k,i]));
    const groups=tabs.filter(t=>t.id).sort((a,b)=>b.total-a.total);
    return {
      metrics:columns([
        ['累计运动',items.length,'场',path({library:1})],['运动天数',days.size,'天',''],['运动类型',groups.length,'种','']
      ],4),
      distribution:columns(groups.map((t,i)=>[t.label,t.total,path({library:1,kind:t.id}),tones.get(t.id)??i%8]),4)
    };
  }
  const repos=items.filter(i=>i.kind==='repository'),counts=new Map();
  for(const i of repos) counts.set(i.meta,(counts.get(i.meta)||0)+1);
  const palette=new Map(Object.entries({JavaScript:2,CSS:4,Rust:6,TypeScript:1,HTML:3,Nix:5,PLpgSQL:0,Python:7}));
  const langs=[...counts].sort(([a,x],[b,y])=>y-x||a.localeCompare(b,'en'));
  return {
    // Legacy cols remains intact until the old web is retired. The new wall has no inline bars.
    wall:[[domain],[{...preview,highlights:[]}]],
    distribution:columns(langs.map(([language,n],i)=>[language,n,path({library:1,kind:'repository',language}),palette.get(language)??i%8]),4),
    ranking:columns(repos.slice(0,4).map(i=>[i.title,i.day,i.meta,path({item:i.id})]),4)
  };
}
export function buildArchive(frames) {
  const result=new Map();
  for (const [domain,sql] of Object.entries(archiveSQL)) {
    const base='/archive/v1/'+domain+'/';
    const items=[], reviews=[], lists=new Map(), highlights=[];
    for (const row of rows(frames.get(sql))) {
      const {item,detail}={media,sport,engineering}[domain](row,lists);
      if(!uuid.test(item.id)||result.has(base+item.id))throw Error('invalid public key');
      result.set(base+item.id,JSON.stringify(detail));items.push(item);
      const review=detail.timeline?.find(e=>e.text);
      if(review) reviews.push({...item,day:review.day,score:review.score,blurb:short(review.text)});
    }
    items.sort(order);
    const groups=[...lists.values()].sort((a,b)=>a.title.localeCompare(b.title,'zh-CN')).map(({id,title,rows})=>({id,title,total:rows.length,covers:rows.sort((a,b)=>a.rank-b.rank).filter(x=>x.cover).slice(0,5).map(x=>x.cover)}));
    if(domain==='media') {
      highlights.push({label:'最近评价',mode:'reviews',rows:reviews.sort(order).slice(0,3)},
        {label:'我的列表',mode:'lists',rows:groups.slice(0,3)});
    }
    if(domain==='engineering') {
      const repos=items.filter(i=>i.kind==='repository');
      const counts=new Map();
      for(const i of repos)counts.set(i.meta,(counts.get(i.meta)||0)+1);
      highlights.push({label:'最近创建',mode:'rows',rows:repos.slice(0,4)},
        {label:'仓库主语言',mode:'bars',rows:[...counts].sort((a,b)=>b[1]-a[1]).slice(0,5)});
    }
    const kinds=domain==='media'?mediums:domain==='engineering'?modes:Object.fromEntries(items.map(i=>[i.kind,i.label]));
    const tabs=Object.entries(kinds).map(([id,label])=>{
      const rows=items.filter(i=>i.kind===id);return {id,label,total:rows.length,items:rows.slice(0,domain==='media'?8:6)};
    }).filter(t=>t.total);
    if(domain==='sport')tabs.unshift({id:'',label:'全部',total:items.length,items:items.slice(0,6)});
    const preview={title:title[domain],total:items.length,tabs,highlights,groups};
    result.set(base+'preview',JSON.stringify({cols:[[domain],[preview]],...insights(domain,items,tabs,reviews,preview)}));
    result.set(base+'index',JSON.stringify({items,groups}));
  }
  return result;
}
