import * as React from "react";
import { render, within } from "@testing-library/react";
import {describe,it,expect,vi,beforeEach} from "vitest";
const mock=vi.hoisted(()=>({session:vi.fn(),overview:vi.fn(),workspace:vi.fn(),dashboard:vi.fn(),report:vi.fn()}));
vi.mock("@/lib/session.server",()=>({resolveSession:mock.session}));
vi.mock("@/lib/contract-client.server",()=>({createServerClient:()=>({getGroupOverview:mock.overview,getGroupWorkspace:mock.workspace,getDashboard:mock.dashboard}),createCachedPageClient:()=>({getDailyReport:mock.report}),client:{getDashboard:mock.dashboard,getDailyReport:mock.report}}));
vi.mock("@/features/dashboard/dashboard-page",()=>({DashboardPage:(props:Record<string,unknown>)=><div data-rich-dashboard={JSON.stringify(props)}/>}));
vi.mock("@/features/group-workspace/group-workspace-filters",()=>({GroupWorkspaceFilters:(props:Record<string,unknown>)=><div data-filter={JSON.stringify(props)}/>}));
vi.mock("@/features/group-workspace/group-overview",()=>({GroupOverview:()=>null}));
vi.mock("@/features/daily-report/daily-report-page",()=>({DailyReportPage:()=>null}));
import Home from "@/app/(creator)/page";
import Overview from "@/app/(creator)/overview/page";
import DailyReport from "@/app/(creator)/daily-report/page";
beforeEach(() => {
  vi.resetAllMocks();
  mock.session.mockResolvedValue({ctx:{groupId:"real-group",userId:"u"},user:{displayName:"真实创作者"}});
  const workspace = (query: Record<string, string>) => ({
    groupId: "real-group", accounts: [], platforms: [], totalAccounts: 0,
    platform: null, accountId: null, startDate: "2026-09-01", endDate: "2026-09-30", ...query,
  });
  mock.overview.mockImplementation(async ({query}) => ({
    workspace: workspace(query), metrics: [], continueCreating: [], todos: [], trendingTopics: [],
    recentPublications: [], dataOverview: {trend: []}, suggestions: [],
  }));
  mock.workspace.mockImplementation(async ({query}) => ({workspace: workspace(query)}));
  mock.report.mockResolvedValue({works: []});
});
describe("正式组页面服务查询",()=>{
 it("总览仅请求专用workspace端点，首页组合不进入筛选等待链",async()=>{await Overview({searchParams:Promise.resolve({platform:"xiaohongshu"})});expect(mock.workspace).toHaveBeenCalledWith({body:undefined,params:{groupId:"real-group"},query:{platform:"xiaohongshu"}});expect(mock.overview).not.toHaveBeenCalled();});
 it("首页按真实组和局部筛选调用合同，保留DashboardPage",async()=>{const page=await Home({searchParams:Promise.resolve({platform:"douyin",accountId:"real-account",startDate:"2026-09-01",endDate:"2026-09-30"})});expect(mock.overview).toHaveBeenCalledWith({body:undefined,params:{groupId:"real-group"},query:{platform:"douyin",accountId:"real-account",startDate:"2026-09-01",endDate:"2026-09-30"}});expect(mock.dashboard).not.toHaveBeenCalled();expect(page.props.viewModel.continueCreating).toEqual([]);expect(page.props.filters.props.workspace.groupId).toBe('real-group');expect(page.props.greetingName).toBe('真实创作者');});
 it("总览没有组时不给虚构数据",async()=>{mock.session.mockResolvedValue({ctx:{userId:"u"},user:{displayName:"创作者"}});await Overview();expect(mock.overview).not.toHaveBeenCalled();});
 it("运营分析使用精简查询核实账号和时间，不依赖首页待办",async()=>{
  await DailyReport({searchParams:Promise.resolve({platform:"wechatOfficial",accountId:"article-id",date:"2026-09-15"})});
  expect(mock.workspace).toHaveBeenCalledWith({body:undefined,params:{groupId:"real-group"},query:{platform:"wechatOfficial",accountId:"article-id",startDate:"2026-09-15",endDate:"2026-09-15"}});
  expect(mock.overview).not.toHaveBeenCalled();
  expect(mock.report).toHaveBeenCalledWith({params:undefined,body:undefined,query:{date:"2026-09-15",platform:"wechatOfficial",accountId:"article-id"}});
 });
});

it.each([
  { platform: "unknown" },
  { platform: ["douyin", "xiaohongshu"] },
  { accountId: ["a", "b"] },
  { accountId: "  " },
  { startDate: "2026-12-31" },
  { startDate: "2026-12-31", endDate: "2026-12-01" },
  { date: "2026-02-30" },
  { date: "2026-09-01", startDate: "2026-09-01", endDate: "2026-09-15" },
])("非法或重复的筛选不会扩大到全组 %j", async search => {
  for (const [path, page] of [["/", Home], ["/overview", Overview], ["/daily-report", DailyReport]] as const) {
    const result = await page({ searchParams: Promise.resolve(search) });
    const view = render(result);
    const status = view.getByRole("alert");
    expect(status).toHaveTextContent("筛选");
    expect(within(status).getByRole("link", { name: "重置筛选" })).toHaveAttribute("href", path);
    view.unmount();
  }
  for (const read of [mock.overview, mock.workspace, mock.dashboard, mock.report]) {
    expect(read).not.toHaveBeenCalled();
  }
});

it("合法单日和筛选之外的导航参数可共用", async () => {
  await Overview({ searchParams: Promise.resolve({ date: "2026-12-01", view: ["overview", "graph"] }) });
  expect(mock.workspace).toHaveBeenCalledWith({
    body: undefined, params: {groupId: "real-group"}, query: {startDate: "2026-12-01", endDate: "2026-12-01"},
  });
});

it("账号已转走或组读取失败时，页面显示恢复入口，日报不再读取", async () => {
  mock.workspace.mockRejectedValue(new Error("不应展示的内部错误"));
  mock.overview.mockRejectedValue(new Error("不应展示的内部错误"));
  for (const page of [Home, Overview, DailyReport]) {
    const result = await page({searchParams: Promise.resolve({ accountId: "moved" })});
    const view = render(result);
    expect(view.getByRole("alert")).not.toHaveTextContent("内部错误");
    expect(view.getByRole("link", { name: "重置筛选" })).toBeInTheDocument();
    view.unmount();
  }
  expect(mock.report).not.toHaveBeenCalled();
  expect(mock.dashboard).not.toHaveBeenCalled();
});

it("返回的账号或日期不符时不展示别的范围，也不拉取日报", async () => {
  const search = { accountId: "only", startDate: "2026-11-01", endDate: "2026-11-08" };
  mock.workspace.mockResolvedValue({workspace: {...search, groupId: "real-group", accountId: null}});
  mock.overview.mockResolvedValue({workspace: {...search, groupId: "real-group", endDate: "2026-11-09"}});
  for (const page of [Home, Overview, DailyReport]) {
    const view = render(await page({ searchParams: Promise.resolve(search) }));
    expect(view.getByRole("alert")).toHaveTextContent("筛选");
    view.unmount();
  }
  expect(mock.report).not.toHaveBeenCalled();
});

it("日报拒绝请求或返回错误的组时，不显示未核实的数据", async () => {
  mock.report.mockRejectedValueOnce(new Error("服务不可用")).mockResolvedValueOnce({groupId: "another", works: []});
  for (let i = 0; i < 2; i++) {
    const view = render(await DailyReport({ searchParams: Promise.resolve({}) }));
    expect(view.getByRole("alert")).toHaveTextContent("筛选");
    view.unmount();
  }
  expect(mock.report).toHaveBeenCalledTimes(2);
});
