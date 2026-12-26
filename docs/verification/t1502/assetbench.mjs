import {strict as assert} from "node:assert";

export async function prepare({base,require,size}) {
  const {createDb} = require("@creatoros/backend");
  const {createClient,ENDPOINTS} = require("@creatoros/contract");
  const {createAssetRepository} = require("./src/modules/assets/assets.repository.ts");
  const {createAssetsService} = require("./src/modules/assets/assets.service.ts");
  const {createAssetsTransport} = require("./src/modules/assets/assets.transport.ts");
  const {createTaxonomyService, createTaxonomyRepository} = require("./src/modules/taxonomy/index.ts");
  const {collectAllPages} = require("../frontend/src/lib/complete-pagination.ts");
  const {sortAssetsByNewest} = require("../frontend/src/features/assets/assets-sort.ts");
  const {db,client} = await createDb();
  const now="2026-01-01T00:00:00.000Z";
  const deps={now:()=>now,nextId:()=>{throw Error("unexpected write")}};
  const ctx={userId:"u",requestId:"bench",source:"user",groupId:"g1"};
  const repo=createAssetRepository(db,deps);
  const service=createAssetsService(repo,async()=>{throw Error("unexpected storage")},deps);
  const taxonomy=createTaxonomyService(createTaxonomyRepository(db,deps),{
    assertEntityReadable:async(c,type,id)=>{assert.equal(type,"asset");return service.getAsset(c,id);},
    assertEntityWritable:async()=>{throw Error("只读组合");},
    readableAssetIds:(c,ids)=>service.listReadableAssetIds(c,ids),
  });
  const api=createClient(ENDPOINTS,createAssetsTransport(()=>service,{
    readAssetTags:(c,ids)=>taxonomy.listAssetTagSummaries(c,ids),
  }),ctx);
  const n=size || 20000;
  async function load(n){
   assert.ok(Number.isInteger(n)&&n>0);
   await client.exec(`delete from resource_access_grants;delete from asset_files;delete from assets;
   insert into account_groups(id,user_id,name,created_at,updated_at) values ('g1','u','目标组','${now}','${now}'),('g2','u','来源组','${now}','${now}') on conflict do nothing;
   insert into assets(id,user_id,group_id,asset_type,name,description,created_at,updated_at)
   select 'a'||lpad(i::text,7,'0'),'u','g1','image','测试素材'||i,repeat('描述',16),'${now}','${now}' from generate_series(1,${n-1}) i;
   insert into assets(id,user_id,group_id,asset_type,name,status,created_at,updated_at) values
   ('last','u','g2','image','本组收到共享','active','${now}','${now}'),
   ('blocked','u','g2','image','已撤回','active','${now}','${now}'),
   ('other','v','g1','image','其他用户','active','${now}','${now}'),
   ('trash','u','g1','image','已删除','deleted','${now}','${now}');
   insert into resource_access_grants(id,user_id,target_group_id,resource_type,resource_id,origin_group_id,migration_id,created_at,revoked_at) values
   ('permitted','u','g1','asset','last','g2','m','${now}',null),
   ('revoked','u','g1','asset','blocked','g2','m','${now}','${now}');
   update assets set current_file_id='file'||id;
   insert into asset_files(id,asset_id,version_number,storage_key,mime_type,file_size,created_at)
   select current_file_id,id,1,current_file_id,'image/png',32000,created_at from assets;
   analyze assets; analyze asset_files; analyze resource_access_grants;`);
  }
  await load(n);
  let calls=0,assetRows=0,fileRows=0,driverQueries=0,peakRss=0,peakHeap=0;
  const instrument=target=>{
    const raw=target.query.bind(target);
    target.query=async(...a)=>{
      const res=await raw(...a);
      const sql=String(a[0]);
      driverQueries++;
      if(sql.includes('from "assets"')) assetRows+=res.rows.length;
      if(sql.includes('from "asset_files"') || sql.includes('join "asset_files"')) fileRows+=res.rows.length;
      const {rss,heapUsed}=process.memoryUsage();
      peakRss=Math.max(peakRss,Math.round(rss/1024));
      peakHeap=Math.max(peakHeap,Math.round(heapUsed/1024));
      return res;
    };
  };
  instrument(client);
  const transact=client.transaction.bind(client);
  client.transaction=(fn,...args)=>transact(tx=>{instrument(tx);return fn(tx)},...args);
  const stats=()=>({calls,assetRows,fileRows,driverQueries,peakRss,peakHeap});
  const before=()=>{calls=assetRows=fileRows=driverQueries=peakRss=peakHeap=0;};
  // 同一入口采集全部 DTO，保留授权标签和逐页的真实 Zod 解析。
  const all=()=>collectAllPages({pageSize:200,getKey:r=>r.id,fetchPage:(page,pageSize)=>{
    calls++;
    return api.listAssets({query:{page,pageSize}});
  }});
  const cases=[{
    id:"assets-first-"+n,before,stats,async run(){
      if(base) {
        const rows=await all();
        const counts={image:0,video:0,audio:0,document:0,subtitle:0};
        for(const row of rows) counts[row.assetType]++;
        return {items:sortAssetsByNewest(rows).slice(0,24),total:rows.length,counts};
      }
      calls++;
      const page=await api.getAssetGallery({query:{page:1,pageSize:24,view:"all",q:""}});
      return {items:page.items,total:page.total,counts:page.typeCounts};
    },check(v) {
      assert.equal(v.total,n);
      assert.equal(v.counts.image,n);
      assert.equal(v.items.length,Math.min(24,n));
      assert.equal(v.items[0].id,"a0000001");
      assert.deepEqual(v.items[0].tags,[]);
      assert.equal(v.items[0].fileSize,32000);
      assert.equal(fileRows,base?2*n:Math.min(n,24));
    },
  },{
    id:"assets-full-"+n,before,stats,run:all,check(rows){
      assert.equal(rows.length,n);
      assert.equal(new Set(rows.map(r=>r.id)).size,n);
      assert.equal(rows.at(-1).id,"last");
      assert.equal(rows.some(x=>["other","trash","blocked"].includes(x.id)),false);
      assert.equal(fileRows,base?2*n:n);
    },
  }];
  return {cases,close:()=>client.close()};
}
