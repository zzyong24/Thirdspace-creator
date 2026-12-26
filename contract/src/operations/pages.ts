import {groupWorkspaceQuery,groupDashboardPage,groupDashboardTrend,groupWorkspaceMeta} from "../pages/group-workspace";
import { dailyReportPage, dailyReportQuery } from "../pages/daily-report";
import { z } from "zod";
import { defineEndpoint } from "../endpoint-definition";
import { id } from "../primitives";
import { dashboardPage } from "../pages/dashboard";
import { projectOverviewPage } from "../pages/project-overview";
import { globalSearchPage } from "../pages/global-search";
import { positioningCenterResource } from "../resources/positioning";
// publishing-center is composed client-side (GET /publications + analytics) and
// has no distinct read path in SPEC §13. The DTO is re-exported for reuse only;
// no endpoint is registered below.
export { publishingCenterPage } from "../pages/publishing-center";

// PAGE composition DTO read endpoints. These responses are view-specific
// projections built by selectors, not raw resources.
export const pagesOperations = {
  getGroupWorkspace:defineEndpoint({id:"pages.groupWorkspace.get",method:"GET",path:"/groups/:groupId/workspace",params:z.object({groupId:id}),query:groupWorkspaceQuery,response:z.object({workspace:groupWorkspaceMeta}),fr:["FR-1418-1"]}),
  getGroupTrend:defineEndpoint({id:"pages.groupTrend.get",method:"GET",path:"/groups/:groupId/trend",params:z.object({groupId:id}),query:groupWorkspaceQuery,response:groupDashboardTrend,fr:["FR-1347-2"]}),
  getGroupOverview:defineEndpoint({id:"pages.groupOverview.get",method:"GET",path:"/groups/:groupId/overview",params:z.object({groupId:id}),query:groupWorkspaceQuery,response:groupDashboardPage,fr:["FR-GROUP-WORKSPACE"]}),
  getDailyReport: defineEndpoint({id:"pages.dailyReport.get",method:"GET",path:"/analytics/daily-report",query:dailyReportQuery,response:dailyReportPage,fr:["FR-PAGE-DAILY-REPORT"]}),
  getProjectOverview: defineEndpoint({
    id: "pages.projectOverview.get",
    method: "GET",
    path: "/projects/:projectId/overview",
    params: z.object({ projectId: id }),
    response: projectOverviewPage,
    fr: ["FR-PAGE-PROJECT-OVERVIEW"],
  }),
  getDashboard: defineEndpoint({
    id: "pages.dashboard.get",
    method: "GET",
    path: "/analytics/dashboard",
    response: dashboardPage,
    fr: ["FR-PAGE-DASHBOARD"],
  }),
  getGlobalSearch: defineEndpoint({
    id: "pages.search.get",
    method: "GET",
    path: "/search",
    query: z.object({
      q: z.string(),
      type: z.string().optional(),
      page: z.number().int().positive().optional(),
    }),
    response: globalSearchPage,
    fr: ["FR-PAGE-SEARCH"],
  }),
  // 定位中心 page (七步 ③). Owned/implemented by the positioning module.
  getPositioningCenter: defineEndpoint({
    id: "pages.positioning.get",
    method: "GET",
    path: "/positioning/center",
    response: positioningCenterResource,
    fr: ["FR-PAGE-POSITIONING"],
  }),
} as const;
