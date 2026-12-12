import { PreviewSamples } from "@/features/preview/preview-samples";
import { hasPreviewSamples } from "@/features/preview/preview-mode.server";
import {createCachedPageClient,createServerClient} from "@/lib/contract-client.server";
import {resolveSession} from "@/lib/session.server";
import {defaultReportRange} from "@/features/daily-report/default-report-range";
import {DailyReportPage} from "@/features/daily-report/daily-report-page";
import {GroupWorkspaceFilters} from "@/features/group-workspace/group-workspace-filters";
import {
  reportMatchesQuery,
  strictWorkspaceQueryFromSearch,
  workspaceMatchesQuery,
  type GroupWorkspace,
} from "@/features/group-workspace/workspace-query";
import {WorkspaceError} from "@/features/group-workspace/workspace-error";
export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const requested = await searchParams;
 const filters = strictWorkspaceQueryFromSearch(requested);
 if (!filters) return <WorkspaceError resetHref="/daily-report" invalid />;
 const range = filters.startDate && filters.endDate
   ? {startDate: filters.startDate, endDate: filters.endDate}
   : defaultReportRange(new Date().toISOString());
 const dates = requested.date ? {date: range.startDate} : range;
 const query={...dates,...(filters.platform?{platform:filters.platform}:{}),...(filters.accountId?{accountId:filters.accountId}:{})};
 const session=await resolveSession();
 if(!session)return <DailyReportPage report={{date:range.endDate,...range,timeZone:"Asia/Shanghai",generatedAt:new Date().toISOString(),accountId:null,accountName:null,positioning:null,warnings:[],works:[],recentWorks:[]}}/>;
 const pageClient=createCachedPageClient(session.ctx);
 const groupId = session.ctx.groupId;
 const scope = { ...filters, ...range };
 let workspace: GroupWorkspace | null = null;
 if (groupId) {
   const data = await createServerClient(session.ctx).getGroupWorkspace({
     body: undefined, params: {groupId}, query: scope,
   }).catch(() => null);
   if (!data || !workspaceMatchesQuery(data.workspace, groupId, scope)) return <WorkspaceError resetHref="/daily-report" />;
   workspace = data.workspace;
 }
 const report = await pageClient.getDailyReport({params:undefined,query,body:undefined}).catch(() => null);
 if (!report || (groupId && !reportMatchesQuery(report, groupId, scope))) {
   return <WorkspaceError resetHref="/daily-report" />;
 }
 if(hasPreviewSamples(session.ctx.groupId)&&report.works.length===0)return <main data-page="preview-analysis" className="flex min-w-0 flex-col gap-5"><header><h1 className="text-2xl font-semibold">运营分析</h1></header><PreviewSamples kind="analytics"/><details data-slot="preview-real-data"><summary>查看真实报表、日期与分析操作</summary>{workspace&&<GroupWorkspaceFilters workspace={workspace} showDate={false}/>}<DailyReportPage showPageHeading={false} report={report}/></details></main>;
 return <div className="flex min-w-0 flex-col gap-section-gap">{workspace&&<GroupWorkspaceFilters workspace={workspace} showDate={false}/>}<DailyReportPage report={report} accountNames={Object.fromEntries((workspace?.accounts??[]).map(account=>[account.id,account.name]))}/></div>;
}
