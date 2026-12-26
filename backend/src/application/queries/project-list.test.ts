import {expect,it,vi} from "vitest";
import type {RequestContext} from "@creatoros/contract";
import {readProjectListMetricFacts} from "./project-list";

const ctx={userId:"u",accountId:"a",groupId:"g"} as RequestContext;
it("项目排序全量覆盖第4个作品和第11次发布，各端口批量读一次，过滤无关记录",async()=>{
  const refs=Array.from({length:4},(_,i)=>({projectId:"p",outputId:"o"+i}));
  const pubs=Array.from({length:11},(_,i)=>({contentOutputId:"o3",id:"pub"+i,platform:"wechatOfficial"}));
  const projects={listOutputRefsByProjects:vi.fn().mockResolvedValue([...refs,{projectId:"q",outputId:"o4"}])};
  const publishing={listPublicationsByOutputIds:vi.fn().mockResolvedValue([...pubs,{contentOutputId:"o4",id:"other"}])};
  const analytics={listLatestSnapshotsByPublicationIds:vi.fn().mockResolvedValue([
    {publicationId:"pub10",rawMetrics:{views:0,plays:99,unused:"x",likes:12}},
    {publicationId:"other",rawMetrics:{views:100}},
  ])};
  const ports={projects,publishing,analytics};
  expect(await readProjectListMetricFacts(ctx,[],ports)).toEqual([]);
  expect(await readProjectListMetricFacts(ctx,["p"],ports)).toEqual([{projectId:"p",platform:"wechatOfficial",views:0,plays:99,likes:12}]);
  expect(projects.listOutputRefsByProjects).toHaveBeenCalledExactlyOnceWith(ctx,["p"]);
  expect(publishing.listPublicationsByOutputIds).toHaveBeenCalledExactlyOnceWith(ctx,refs.map(o=>o.outputId));
  expect(analytics.listLatestSnapshotsByPublicationIds).toHaveBeenCalledExactlyOnceWith(ctx,pubs.map(p=>p.id));
});
