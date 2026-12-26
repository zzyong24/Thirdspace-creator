import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// T-1503。每次准备独立内存库，无持久化目录。每次 run 之后计时外须 await check(value)。
// 取号单测复刻对应仓储查询，省略事务和父锁。其他三项走契约客户端、Zod、真实 transport、
// service 和仓储。未模拟 HTTP、浏览器和另行装配的业务回调。
export async function prepare({base, require, root}) {
  const load = file => import(pathToFileURL(require.resolve(join(root, file))).href);
  const {createDb, projects, eq, and, desc} = await load("backend/src/index.ts");
  const {artifactVersions: V, artifacts: A} = await load("backend/src/schema/artifacts.ts");
  const {createArtifactRepository} = await load("backend/src/modules/artifacts/artifacts.repository.ts");
  const {createArtifactsService} = await load("backend/src/modules/artifacts/artifacts.service.ts");
  const {createArtifactsTransport} = await load("backend/src/modules/artifacts/artifacts.transport.ts");
  const {createClient, ENDPOINTS} = await load("contract/src/index.ts");
  const {db, client} = await createDb();
  const close = () => client.close();
  try {
    const ctx = {userId:"audit-owner",accountId:"audit-account",requestId:"memory",source:"user"};
    const now = () => "2026-12-26T00:00:00.000Z";
    let seq = 0;
    const nextId = prefix => prefix + "-" + (++seq);
    await db.insert(projects).values({
      id:"p",userId:ctx.userId,accountId:ctx.accountId,title:"稿件样本",brief:"",creationMode:"guided",
      status:"active",currentStage:"script",startedAt:now(),createdAt:now(),updatedAt:now(),
    });
    const repo = createArtifactRepository(db,{...ctx,now,nextId});
    const service = createArtifactsService({db,now,nextId});
    const transport = createArtifactsTransport(() => service);
    const api = createClient(ENDPOINTS,transport,ctx);
    const template = await service.createArtifact(ctx,{projectId:"p",title:"样本",artifactType:"master_script",stage:"script"});
    const n = 500, pointer = 250, artifactId = "draft0500";
    const params = {artifactId};
    const suffix = i => String(i).padStart(4,"0");
    const key = i => artifactId + ":" + suffix(i);
    let seed = 1325827;
    const text = Array.from({length:2000}, () =>
      String.fromCharCode(0x4e00 + ((seed = (seed * 48271) % 2147483647) % 4000))).join("");
    const content = label => {
      const contentText = text + label;
      return {
        contentText,
        contentData:{html:"<p>" + contentText + "</p>",sections:[{id:"s1",heading:"",body:contentText,type:"body"}]},
        changeSummary:"编辑脚本",
      };
    };
    const metadata = i => ({id:key(i),versionNumber:i,changeSummary:"编辑脚本",createdAt:now()});
    const row = i => ({...metadata(i),artifactId,...content(suffix(i)),createdByType:"user",aiTaskId:null});
    const anchor = key(pointer);
    await repo.seedArtifacts([{...template,id:artifactId,currentVersionId:anchor}]);
    for (let offset=0; offset<n; offset+=25)
      await repo.seedVersions(Array.from({length:25},(_,i) => row(offset+i+1)));
    await client.exec("ANALYZE artifact_versions");

    const get = () => api.getArtifact({params,query:undefined,body:undefined});
    const list = () => api.listArtifactVersions({params,query:{page:1,pageSize:100},body:undefined});
    const exact = (versionId, includeIndex) => api.getArtifactVersion({
      params:{artifactId,versionId},query:includeIndex ? {includeIndex:true} : {},body:undefined,
    });
    const expectedCurrent = row(pointer);
    const expectedIndex = Array.from({length:n},(_,i) => metadata(i+1));
    const selectHistory = async () => (await db.select().from(V)
      .where(eq(V.artifactId,artifactId)).orderBy(desc(V.versionNumber)))[0].versionNumber + 1;
    const selectNumber = async () => (await db.select({versionNumber:V.versionNumber}).from(V)
      .where(eq(V.artifactId,artifactId)).orderBy(desc(V.versionNumber)).limit(1))[0].versionNumber + 1;
    async function read(includeIndex) {
      const {currentVersionId} = await get();
      if (!base) return exact(currentVersionId,includeIndex);
      const history = await list();
      const current = history.find(version => version.id === currentVersionId);
      if (!includeIndex) return current;
      return {...current,versionIndex:history.map(({id,versionNumber,changeSummary,createdAt}) =>
        ({id,versionNumber,changeSummary,createdAt}))};
    }

    const startSeq = seq;
    const writeContent = content("wait00");
    const writeBody = {expectedCurrentVersionId:anchor,...writeContent};
    const cases = [
      {id:"t1503-next-number-500",run:base ? selectHistory : selectNumber,check:value=>assert.equal(value,n+1)},
      {id:"t1503-current-500",run:()=>read(false),check:value=>assert.deepEqual(value,expectedCurrent)},
      {id:"t1503-current-index-500",run:()=>read(true),
        check:value=>assert.deepEqual(value,{...expectedCurrent,versionIndex:expectedIndex})},
      {
        id:"t1503-save-500",
        run:()=>api.createArtifactVersion({params,query:undefined,body:writeBody}),
        async check(saved) {
          assert.deepEqual(saved,{
            ...writeContent,id:"artifactversion-"+(startSeq+1),artifactId,versionNumber:n+1,
            createdByType:"user",aiTaskId:null,createdAt:now(),
          });
          const stored = await get();
          assert.equal(stored.currentVersionId,saved.id);
          const actual = await repo.getVersion(saved.id);
          assert.equal(actual.artifactId,artifactId);
          assert.deepEqual(actual.contentData,writeContent.contentData);
          assert.equal(actual.contentText,writeContent.contentText);
          // 只复位本次内存样本新增的第 501 版，保持两端每次写入的版本、时钟、正文和基点相同。
          await db.transaction(async tx => {
            const restored = await tx.update(A).set({
              currentVersionId:anchor,origin:template.origin,updatedAt:template.updatedAt,
            }).where(and(eq(A.id,artifactId),eq(A.currentVersionId,saved.id))).returning({id:A.id});
            assert.equal(restored.length,1);
            const removed = await tx.delete(V)
              .where(and(eq(V.artifactId,artifactId),eq(V.id,saved.id),eq(V.versionNumber,n+1)))
              .returning({id:V.id});
            assert.equal(removed.length,1);
          });
          seq=startSeq;
          assert.equal((await get()).currentVersionId,anchor);
        },
      },
    ];
    return {cases,close};
  } catch(error) {
    await close();
    throw error;
  }
}
