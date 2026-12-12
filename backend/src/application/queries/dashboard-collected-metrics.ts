import type {createPlatformCollectionService} from '../../modules/platform-collection';

type CollectionService=ReturnType<typeof createPlatformCollectionService>;
export type CollectedDashboardFacts=Awaited<ReturnType<CollectionService['readDashboardSummary']>>;
type Candidate=CollectedDashboardFacts['workMetrics'][number];
export type CollectedMetricKey='play_count'|'view_count'|'read_count'|'like_count'|'comment_count'|'share_count'|'favorite_count'|'follower_count';
export type CollectedMetric={platform:string;metricKey:CollectedMetricKey;scope:'work'|'account';unit:'count';window:'lifetime';value:number|null;knownCount:number;eligibleCount:number;capturedAt:string|null;observedAt:string|null;sources:string[]};
export type CoveredPublication={id:string;accountId:string;platform:string;externalId?:string|null;metricKeys:ReadonlySet<string>};
const keys:CollectedMetricKey[]=['play_count','view_count','read_count','like_count','comment_count','share_count','favorite_count'];
const time=(s:string)=>Number.isFinite(Date.parse(s))?Date.parse(s):null;
const latestTime=(values:string[])=>values.filter(v=>time(v)!==null).sort((a,b)=>time(a)!-time(b)!).at(-1)??null;
// SEMANTIC_BOUNDARY_ALLOW: 结构排序只规范协议window样本族，不做作品/创作语义匹配。
function canonical(value:unknown):string{
 if(Array.isArray(value))return `[${value.map(canonical).join(',')}]`;
 if(value&&typeof value==='object')return `{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${canonical((value as Record<string,unknown>)[k])}`).join(',')}}`;
 return JSON.stringify(value);
}
export function latestCollectedCandidate(rows:Candidate[]){
 const valid=rows.filter(r=>time(r.observedAt)!==null&&time(r.capturedAt)!==null);
 if(!valid.length)return {value:null,capturedAt:null,observedAt:null,sources:[] as string[]};
 const ordered=valid.slice().sort((a,b)=>time(b.observedAt)!-time(a.observedAt)!||time(b.capturedAt)!-time(a.capturedAt)!);
 const first=ordered[0]!,ties=ordered.filter(r=>time(r.observedAt)===time(first.observedAt)&&time(r.capturedAt)===time(first.capturedAt));
 const same=ties.every(r=>r.value===first.value&&r.availability===first.availability&&r.unit===first.unit&&canonical(r.window)===canonical(first.window));
 const value=same&&first.availability==='available'&&first.unit==='count'&&canonical(first.window)===canonical({kind:'lifetime'})&&typeof first.value==='number'&&Number.isFinite(first.value)&&first.value>=0?first.value:null;
 return {value,capturedAt:first.capturedAt,observedAt:first.observedAt,sources:[...new Set(ties.map(r=>r.source))]};
}
const identity=(...parts:unknown[])=>JSON.stringify(parts);

// SEMANTIC_BOUNDARY_ALLOW: 两端已按同一用户、组、日期与可见范围过滤。只认显式引用或数据库唯一键，不按标题配对。
function indexDashboardWorks(works:CollectedDashboardFacts['works'],covered:CoveredPublication[]){
 const byRef=new Map<string,Set<string>>(),byExternal=new Map<string,string|null>();
 const knownWorks=new Set<string>(),knownAccountIds=new Set<string>();
 for(const p of covered){
  const ref=identity('publication',p.accountId,p.platform,p.id);
  const metrics=byRef.get(ref)??new Set<string>();
  for(const key of p.metricKeys)metrics.add(key);
  byRef.set(ref,metrics);
  if(metrics.size){knownWorks.add(ref);knownAccountIds.add(p.accountId);}
  if(p.externalId?.trim()){
   const external=identity(p.accountId,p.platform,p.externalId);
   const previous=byExternal.get(external);
   byExternal.set(external,previous===undefined||previous===ref?ref:null);
  }
 }
 const catalog=new Set(byRef.keys()),workKeys=new Map<string,string>(),excluded=new Map<string,Set<string>>();
 for(const work of works){
  const refs=[work.publicationId,work.legacyPublicationId].filter((id):id is string=>!!id);
  const matches=refs.map(id=>identity('publication',work.accountId,work.platform,id)).filter(ref=>byRef.has(ref));
  // 已有引用但不在本次查询内时，不能用外部 ID 把另一条发布串进来。
  const matched=refs.length?matches[0]:work.externalId?.trim()?byExternal.get(identity(work.accountId,work.platform,work.externalId)):null;
  const key=matched??identity('work',work.id);
  catalog.add(key);
  workKeys.set(work.id,key);
  if(matched){
   const keys=new Set(matches.length?matches.flatMap(ref=>[...byRef.get(ref)!]):byRef.get(matched));
   if(keys.size)excluded.set(work.id,keys);
  }
 }
 return {excluded,workKeys,knownWorks,knownAccountIds,catalogWorkCount:catalog.size};
}
export function projectCollectedDashboard(facts:CollectedDashboardFacts,covered:CoveredPublication[]=[]){
 const {excluded,workKeys,knownWorks,knownAccountIds,catalogWorkCount}=indexDashboardWorks(facts.works,covered);
 const platforms=[...new Set([...facts.accounts.map(a=>a.platform),...facts.works.map(w=>w.platform)])];
 const metrics:CollectedMetric[]=[],families=new Map<string,Candidate[]>();
 for(const row of [...facts.workMetrics,...facts.accountMetrics]){const key=identity(row.accountId,row.platform,row.platformWorkId,row.metricKey,canonical(row.window)),family=families.get(key)??[];family.push(row);families.set(key,family);}
 const family=(accountId:string,platform:string,workId:string|null,key:string)=>families.get(identity(accountId,platform,workId,key,canonical({kind:'lifetime'})))??[];
 for(const platform of platforms){
  const works=facts.works.filter(w=>w.platform===platform);
  for(const metricKey of keys){
   const eligible=works.filter(w=>!excluded.get(w.id)?.has(metricKey));
   const selected=eligible.map(work=>latestCollectedCandidate(family(work.accountId,work.platform,work.id,metricKey)));
   const known=selected.filter(r=>r.value!==null);
   selected.forEach((r,i)=>{
    if(r.value===null)return;
    const work=eligible[i]!;
    knownAccountIds.add(work.accountId);
    knownWorks.add(workKeys.get(work.id)!);
   });
   metrics.push({platform,metricKey,scope:'work',unit:'count',window:'lifetime',value:known.length?known.reduce((n,m)=>n+m.value!,0):null,knownCount:known.length,eligibleCount:eligible.length,capturedAt:latestTime(selected.flatMap(v=>v.capturedAt?[v.capturedAt]:[])),observedAt:latestTime(selected.flatMap(v=>v.observedAt?[v.observedAt]:[])),sources:[...new Set(selected.flatMap(v=>v.sources))]});
  }
 }
 const followerFacts=facts.accounts.map(account=>({accountId:account.id,platform:account.platform,...latestCollectedCandidate(family(account.id,account.platform,null,'follower_count'))}));
 for(const platform of platforms){
  const selected=followerFacts.filter(f=>f.platform===platform),known=selected.filter(f=>f.value!==null);
  metrics.push({platform,metricKey:'follower_count',scope:'account',unit:'count',window:'lifetime',value:known.length?known.reduce((n,m)=>n+m.value!,0):null,knownCount:known.length,eligibleCount:selected.length,capturedAt:latestTime(selected.flatMap(v=>v.capturedAt?[v.capturedAt]:[])),observedAt:latestTime(selected.flatMap(v=>v.observedAt?[v.observedAt]:[])),sources:[...new Set(selected.flatMap(v=>v.sources))]});
 }
 return {accounts:facts.accounts,metrics,followerFacts,knownAccountIds:[...knownAccountIds],catalogWorkCount,knownWorkCount:knownWorks.size,unattributableWorkCount:facts.unattributableWorkCount,deduplicatedWorkCount:excluded.size};
}
