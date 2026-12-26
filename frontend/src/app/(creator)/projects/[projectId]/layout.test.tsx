import type {ReactElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {beforeEach, describe, expect, it, vi} from "vitest";
import Layout from "./layout";
import ProjectPage from "./page";
import ReviewPage from "./review/page";

const mocks = vi.hoisted(() => ({
  get: vi.fn(), list: vi.fn(), outputs: vi.fn(), session: vi.fn(), overview: vi.fn(), report: vi.fn(),
}));
vi.mock("@/lib/session.server", () => ({resolveSession: mocks.session}));
vi.mock("@/lib/contract-client.server", () => ({createServerClient: () => ({
  getProject: mocks.get, listProjects: mocks.list, listOutputs: mocks.outputs,
  getGroupOverview: mocks.overview, getDailyReport: mocks.report,
})}));
vi.mock("./stage-chat-wrapper", () => ({StageChatWrapper: () => null}));
vi.mock("@/features/draft-workbench/draft-chat-request", () => ({DraftChatRequestProvider: () => null}));
vi.mock("@/features/draft-workbench/draft-workbench-page", () => ({DraftWorkbenchPage: () => null}));
vi.mock("@/features/draft-workbench/draft-workbench-data", () => ({buildDraftWorkbenchStream: vi.fn()}));
vi.mock("@/features/projects/project-output-home", () => ({ProjectOutputHome: () => null}));
vi.mock("@/features/review/analytics-review-page", () => ({AnalyticsReviewPage: () => null}));
vi.mock("@/features/review/review-workspace-data", () => ({buildReviewWorkspaceViewModel: vi.fn(), buildPredictionComparison: vi.fn()}));
const project = {id: "project-101", title: "第101个项目", currentStage: "script", progressPct: 0};
async function identity(id: string) {
  const element = await Layout({children: null, params: Promise.resolve({projectId: id})});
  return (element as ReactElement<{value: {projectId: string; workOutputs: unknown} | null}>).props.value;
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ctx: {userId: "user-a", accountId: "account-a"}});
  mocks.get.mockResolvedValue(project);
  mocks.list.mockResolvedValue([]);
  mocks.outputs.mockResolvedValue([{id: "a", contentType: "article"}, {id: "i", contentType: "image"}]);
});
describe("T-1050 真实项目导航数据", () => {
  it("canonical ID 直接读项目，首100条外的项目也读真实作品", async () => {
    expect(await identity("project-101")).toMatchObject({projectId: "project-101", workOutputs: [{id: "a", contentType: "article"}, {id: "i", contentType: "image"}]});
    expect(mocks.get).toHaveBeenCalledWith({params: {projectId: "project-101"}, query: undefined, body: undefined});
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.outputs).toHaveBeenCalledWith({params: {projectId: "project-101"}, query: undefined, body: undefined});
  });
  it("旧标题slug在第二页仍可解析，作品读取使用真实ID", async () => {
    mocks.get.mockRejectedValueOnce(Object.assign(new Error("Not found"), {code: "OwnershipError"}))
      .mockResolvedValueOnce({...project, title: "A Real Title"});
    mocks.list.mockResolvedValueOnce(Array.from({length: 100}, (_, i) => ({...project, id: `other-${i}`, title: `Other ${i}`})))
      .mockResolvedValueOnce([{...project, title: "A Real Title"}]);
    expect(await identity("a-real-title")).toMatchObject({projectId: "project-101"});
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.list.mock.calls.map(([input]) => input.query.page)).toEqual([1, 2]);
    expect(mocks.outputs.mock.calls[0]![0].params.projectId).toBe("project-101");
  });
  it("作品读失败保留真项目标题和null，不编造类型", async () => {
    mocks.outputs.mockRejectedValue(new Error("读失败"));
    expect(await identity("project-101")).toMatchObject({projectId: "project-101", workOutputs: null});
  });
  it("无权或不存在的项目不发布任何作品", async () => {
    mocks.get.mockRejectedValue(new Error("OwnershipError"));
    expect(await identity("missing")).toBeNull();
    expect(mocks.outputs).not.toHaveBeenCalled();
  });
});

describe("T-1502 同名旧链接选择", () => {
  const params = Promise.resolve({projectId: "same"});
  beforeEach(() => {
    const same = {title: "Same", updatedAt: "2026-12-26T01:02:03.000Z"};
    mocks.get.mockRejectedValue(Object.assign(new Error("Not found"), {code: "OwnershipError"}));
    mocks.list.mockResolvedValue([
      {...same, id: "private-a", brief: "周一的采访"},
      {...same, id: "private-b", brief: "周五的采访"},
    ]);
  });

  function choices(element: ReactElement) {
    const doc = new DOMParser().parseFromString(renderToStaticMarkup(element), "text/html");
    const links = [...doc.querySelectorAll("li a")];
    expect(links).toHaveLength(2);
    expect(doc.querySelector('a[href="/projects"]')?.textContent).toBe("回项目列表");
    expect(mocks.outputs).not.toHaveBeenCalled();
    return links;
  }

  it("选好项目仍打开作品视图，不把复盘筛选或任意来源地址带入工作台", async () => {
    const searchParams = Promise.resolve({view: "works", platform: "douyin", next: "//outside"});
    const links = choices(await ProjectPage({params, searchParams}));
    expect(links.map(a => a.getAttribute("href"))).toEqual([
      "/projects/private-a?view=works", "/projects/private-b?view=works",
    ]);
    const selected = new URL(links[1]!.getAttribute("href")!, "https://local.test");
    mocks.get.mockResolvedValueOnce({...project, id: "private-b"});
    await ProjectPage({
      params: Promise.resolve({projectId: selected.pathname.split("/").at(-1)!}),
      searchParams: Promise.resolve(Object.fromEntries(selected.searchParams)),
    });
    expect(mocks.outputs).toHaveBeenCalledExactlyOnceWith({params: {projectId: "private-b"}, query: undefined, body: undefined});
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it("同标题同秒的项目显示真实简介，不补造简介、不显示内部编号", async () => {
    const links = choices(await ProjectPage({params, searchParams: Promise.resolve({view: "unknown"})}));
    expect(links.map(a => a.getAttribute("href"))).toEqual(["/projects/private-a", "/projects/private-b"]);
    expect(links[0]?.textContent).toContain("周一的采访");
    expect(links[1]?.textContent).toContain("周五的采访");
    expect(links.some(a => a.textContent?.includes("private-"))).toBe(false);
    mocks.list.mockResolvedValue([{title: "Same", id: "private-a"}, {title: "Same", id: "private-b"}]);
    const bare = choices(await ProjectPage({params}));
    expect(bare[0]?.textContent).not.toBe(bare[1]?.textContent);
    expect(bare.some(a => a.textContent?.includes("private-") || a.querySelector("time"))).toBe(false);
  });

  it("长简介仅展示有界开头，保留完整字符，缺失时间不显示无效日期", async () => {
    const prefix = "项".repeat(79) + "🎬";
    mocks.list.mockResolvedValue([
      {title: "Same", id: "private-a", brief: prefix + "不应显示".repeat(1000)},
      {title: "Same", id: "private-b", brief: "  ", updatedAt: "unknown"},
    ]);
    const links = choices(await ProjectPage({params}));
    expect(links[0]?.textContent).toContain(prefix + "…");
    expect(links[0]?.textContent).not.toContain("不应显示");
    expect(links[1]?.querySelector("time, span")).toBeNull();
  });

  it("复盘仅保留当前页面支持的账号、平台和成对日期，并正确编码", async () => {
    const filters = {accountId: "a&b", platform: "douyin", startDate: "2026-12-01", endDate: "2026-12-25"};
    const searchParams = Promise.resolve({...filters, view: "works", groupId: "other", redirect: "/other"});
    const links = choices(await ReviewPage({params, searchParams}));
    const url = new URL(links[1]!.getAttribute("href")!, "https://local.test");
    expect(url.pathname).toBe("/projects/private-b/review");
    expect(Object.fromEntries(url.searchParams)).toEqual(filters);
  });

  it("复盘兼容旧单日查询，丢弃无效日期、无效平台和多值账号", async () => {
    const day = "2026-12-05";
    const links = choices(await ReviewPage({params, searchParams: Promise.resolve({date: day})}));
    expect(links[0]?.getAttribute("href")).toBe(`/projects/private-a/review?startDate=${day}&endDate=${day}`);
    const searchParams = Promise.resolve({platform: "madeup", accountId: ["x","y"], startDate: "2026-02-30", endDate: "2026-03-01"});
    const invalid = choices(await ReviewPage({params, searchParams}));
    expect(invalid[0]?.getAttribute("href")).toBe("/projects/private-a/review");
  });

  it.each([true, false])("复盘选择后按真实项目读取，报告可读为 %s 时仍能调整筛选", async (available) => {
    const filters = {platform: "douyin", startDate: "2026-12-01", endDate: "2026-12-25"};
    const workspace = {...filters, groupId: "g", accounts: []};
    mocks.session.mockResolvedValue({ctx: {userId: "user-a", groupId: "g"}});
    const links = choices(await ReviewPage({params, searchParams: Promise.resolve(filters)}));
    expect(mocks.overview).not.toHaveBeenCalled();
    const selected = new URL(links[0]!.getAttribute("href")!, "https://local.test");
    mocks.get.mockResolvedValueOnce({...project, id: "private-a"});
    mocks.overview.mockResolvedValue({workspace});
    if (available) {
      mocks.report.mockResolvedValue({works: [
        {projectId: "private-b", publicationId: "other"},
        {projectId: "private-a", publicationId: "own"},
      ], recentWorks: []});
    } else {
      mocks.report.mockRejectedValue(new Error("unavailable"));
    }
    const result = await ReviewPage({
      params: Promise.resolve({projectId: selected.pathname.split("/")[2]!}),
      searchParams: Promise.resolve(Object.fromEntries(selected.searchParams)),
    });
    expect(mocks.overview).toHaveBeenCalledExactlyOnceWith({params: {groupId: "g"}, query: filters, body: undefined});
    expect(result.props.groupFilters.props.workspace).toBe(workspace);
    expect(result.props.publicationIds).toEqual(available ? ["own"] : []);
    if (available) expect(result.props.metricsContent.props.report.works).toHaveLength(1);
    else expect(result.props.metricsContent.props.error.code).toBe("group_review_unavailable");
  });
});
