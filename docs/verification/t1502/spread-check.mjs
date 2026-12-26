// 在同一版本、先后次序和热启动内，比较相邻两次重复。用于发现需要复查的资源代价。
// 这不是另开两个相同构建的 A/A 压测。启动峰值按进程计，不能复制当成 100 个独立峰值。
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
const [root,...files]=process.argv.slice(2);
assert(files.length);
function percentile(xs,p=.5) {
  if(!xs.length)return null;
  assert(xs.every(Number.isFinite));
  return xs.toSorted((a,b)=>a-b)[Math.ceil(p*xs.length)-1];
}
function get(row,metric,side) {
  const x=row[side]??row.data;
  if(metric==='heapEndKiB')return x.end[1];
  if(metric==='rssEndKiB')return x.end[0];
  return metric.split('.').reduce((v,k)=>v?.[k],x);
}
for(const file of files) {
  const summary=JSON.parse(readFileSync(join(root,file+'-stat.json')));
  assert(summary.valid);
  const raw=readFileSync(join(root,file+'.jsonl'));
  assert.equal(createHash('sha256').update(raw).digest('hex'),summary.inputSha256);
  const rows=raw.toString('utf8').trim().split('\n').map(JSON.parse);
  for(const path of summary.paths) {
    if(path.phase==='warm')continue;
    const isModule=summary.format==='module';
    const unit=rows.filter(r=>r.phase===path.phase&&(r.id??(r.search?'gallery-search':'gallery-open'))===path.id);
    assert.equal(unit.length,path.n*(isModule?1:2));
    const metrics=isModule?['ms','cpu','rssEndKiB','heapEndKiB','extra.driverQueries']:
      ['visibleMs','actionMs','maxGap','longTotal','ThreadTimeMs','ProcessTimeMs','requests','decoded','transferred','heapEnd'];
    for(const k of metrics) {
      const s=path.metrics[k];
      if(!s||s.n!==path.n)continue;
      const rec={file,id:path.id,phase:path.phase,metric:k,n:s.n};
      for(const side of ['A','B']) {
        const selected=unit.filter(r=>isModule||r.key===side);
        const xs=selected.map(r=>get(r,k,side));
        assert.equal(percentile(xs),s[side].p50);
        const differences=[];
        const groups=Map.groupBy(selected,r=>(path.phase==='cold'?'cold':r.launch)+r.order);
        for(const vector of groups.values()) {
          const ys=vector.map(r=>get(r,k,side));
          for(let i=1;i<ys.length;i++)differences.push(Math.abs(ys[i]-ys[i-1]));
        }
        rec[side]={...s[side],deltaCount:differences.length,
          medDiff:percentile(differences),p95Diff:percentile(differences,.95)};
      }
      rec.change=s.B.p50-s.A.p50;
      rec.ratio=s.ratio;
      rec.ci=s.ci95?.p50;
      const worse=['AB','BA'].map(order=>path.byOrder[order].metrics[k]);
      rec.bothOrdersHigher=worse.every(o=>o.B.p50>o.A.p50);
      rec.largerThanTypical=rec.change>Math.max(rec.A.medDiff,rec.B.medDiff);
      rec.overlap=rec.ci ? rec.ci[1]>=1 : null;
      console.log(JSON.stringify(rec));
    }
  }
}
