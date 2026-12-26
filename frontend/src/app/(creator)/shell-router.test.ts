import { describe, expect, it } from "vitest";

import { isContentFillRoute, resolveRoute } from "./shell-router";

describe("isContentFillRoute", () => {
  it("opts the multi-column workbench routes into fixed-height fill mode", () => {
    expect(isContentFillRoute("/topics")).toBe(true);
    expect(isContentFillRoute("/positioning")).toBe(true);
    expect(isContentFillRoute("/knowledge")).toBe(true);
  });

  it("leaves simple pages on the default (PageScrollArea) whole-page scroll", () => {
    expect(isContentFillRoute("/")).toBe(false);
    expect(isContentFillRoute("/projects")).toBe(false);
    expect(isContentFillRoute("/settings")).toBe(false);
    // 仅精确匹配,不波及子路由 (项目工作台另有自己的布局)。
    expect(isContentFillRoute("/topics/anything")).toBe(false);
  });
});

describe("resolveRoute", () => {
  it("uses project workspace header mode for project stage routes", () => {
    // [T-076] research 段(遗留路由,301 落稿面)映射进「脚本」段;脚本段无阶段跳转主行动。
    const resolution = resolveRoute(
      "/projects/ai-native-browser/research",
    );

    expect(resolution.headerMode).toBe("project-workspace");
    expect(resolution.primaryActionLabel).toBeUndefined();
    expect(resolution.sidebarContext?.heading).toBe("当前项目");
    expect(resolution.projectStages?.find(tab => tab.id === "script")?.status).toBe("in_progress");
    expect(resolution.projectStages?.find(tab => tab.id === "review")?.status).toBe("pending");
  });

  it("未获得真实作品时仅显示公共入口和当前复盘", () => {
    const res = resolveRoute("/projects/ai-native-browser/review");
    expect(res.projectStages?.map(s => s.label)).toEqual(["脚本", "复盘"]);
    expect(res.projectStages?.find(s => s.id === "review")?.status).toBe("in_progress");
    expect(res.primaryActionLabel).toBe("导出报告");
  });

  it("[T-1464] 历史 production 路由打开脚本导航，复盘等待进入", () => {
    const res = resolveRoute("/projects/ai-native-browser/production");
    expect(res.headerMode).toBe("project-workspace");
    expect(res.projectStages?.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: "script", status: "in_progress" },
      { id: "review", status: "pending" },
    ]);
    expect(res.primaryActionLabel).toBeUndefined();
  });

  it("[T-075] 项目根路由(稿面)与阶段页同一套 project-workspace 阶段条(双导航收敛)", () => {
    const res = resolveRoute("/projects/ai-native-browser");
    expect(res.headerMode).toBe("project-workspace");
    expect(res.projectStages?.map(s => s.id)).toEqual(["script", "review"]);
  });

  // T-039b item②:真项目 identity override —— fixture 里查不到的真项目,标题优先用 override 真值。
  it("有 override(routeParam 匹配)→ header + 左下角指示器显真项目标题(而非中性「当前项目」)", () => {
    const override = {
      routeParam: "proj-real-xyz",
      projectId: "proj-real-xyz",
      title: "22个没法看的复盘",
    };
    const res = resolveRoute("/projects/proj-real-xyz/research", override);
    // 顶部 header 的项目 identity 用真标题。
    expect(res.project?.title).toBe("22个没法看的复盘");
    // 左下角指示器(sidebarContext item)也用真标题。
    expect(res.sidebarContext?.items?.[0]?.label).toBe("22个没法看的复盘");
    // header 页标题同样是真标题。
    expect(res.pageTitle).toBe("22个没法看的复盘");
  });

  it("有 override 且是项目概览根路由 → pageTitle/指示器均显真标题", () => {
    const override = {
      routeParam: "proj-real-xyz",
      projectId: "proj-real-xyz",
      title: "上下文工程",
    };
    const res = resolveRoute("/projects/proj-real-xyz", override);
    // [T-075] 稿面走 project-workspace header:pageTitle 与指示器均显真标题。
    expect(res.headerMode).toBe("project-workspace");
    expect(res.pageTitle).toBe("上下文工程");
    expect(res.sidebarContext?.items?.[0]?.label).toBe("上下文工程");
  });

  it("无 override(真项目不在 fixture)→ 退回中性「当前项目」(诚实兜底,不硬凑)", () => {
    const res = resolveRoute("/projects/proj-real-xyz/research");
    // fixture 查不到 → 指示器退回中性态,不编造标题。
    expect(res.sidebarContext?.items?.[0]?.label).toBe("当前项目");
  });

  it("override 的 routeParam 与 URL 段不匹配 → 不采信 override(防串味),退回 fixture/中性", () => {
    const stale = {
      routeParam: "other-project",
      projectId: "other-project",
      title: "串味的标题",
    };
    const res = resolveRoute("/projects/proj-real-xyz/research", stale);
    expect(res.sidebarContext?.items?.[0]?.label).toBe("当前项目");
    expect(res.project?.title).not.toBe("串味的标题");
  });

  // [FE-M07] override 带真实 stage/progress → header 显真阶段/进度,而非恒退回 research/0%
  // (原来 fixture 查不到的真项目一律显脚本阶段 0%,制作/复盘项目被误显)。
  it("override 带真实 stage/progress → header 显真阶段与进度(不再恒退回 research/0%)", () => {
    const override = {
      routeParam: "proj-real-xyz",
      projectId: "proj-real-xyz",
      title: "已进入复盘的真项目",
      stage: "review",
      progressPct: 80,
    };
    const res = resolveRoute("/projects/proj-real-xyz", override);
    expect(res.project?.stage).toBe("review");
    expect(res.project?.stageProgressPct).toBe(80);
    // 根稿面高亮脚本，项目真实 review 成熟度仍保留在 identity。
    expect(res.projectStages?.find(tab => tab.id === "script")?.status).toBe("in_progress");
    expect(res.projectStages?.find(tab => tab.id === "review")?.status).toBe("pending");
  });

  it("override 缺 stage/progress(旧形状)→ 兜底 research/0%(向后兼容,不炸)", () => {
    const override = {
      routeParam: "proj-real-xyz",
      projectId: "proj-real-xyz",
      title: "无阶段信息的真项目",
    };
    const res = resolveRoute("/projects/proj-real-xyz", override);
    expect(res.project?.stage).toBe("research");
    expect(res.project?.stageProgressPct).toBe(0);
  });

  it("override 优先于 fixture:fixture 命中的项目也用 override 的真标题(标题以真值为准)", () => {
    // ai-native-browser 在 fixture 里能命中;给一个 override → 标题应以 override 为准。
    const override = {
      routeParam: "ai-native-browser",
      projectId: "project-ainativebrowser",
      title: "改过名的真标题",
    };
    const res = resolveRoute("/projects/ai-native-browser", override);
    expect(res.project?.title).toBe("改过名的真标题");
    expect(res.sidebarContext?.items?.[0]?.label).toBe("改过名的真标题");
  });
});

it("T-1050 同项目刷新读到新作品后增加对应 Tab，过期其他项目数据不串入", () => {
  const identity = {routeParam: "p", projectId: "p", title: "项目", workOutputs: [{id: "a", contentType: "article"}]};
  expect(resolveRoute("/projects/p/article", identity).projectStages?.map(s => s.id)).toEqual(["script", "article", "review"]);
  const multiple = { ...identity, workOutputs: [...identity.workOutputs, {id: "b", contentType: "article"}] };
  expect(resolveRoute("/projects/p/article", multiple, "b").projectStages?.find(s => s.id === "article")?.href)
    .toBe("/projects/p/article?outputId=b");
  expect(resolveRoute("/projects/p/article", {...identity, workOutputs: [...identity.workOutputs, {id: "i", contentType: "image"}]}).projectStages?.map(s => s.id)).toEqual(["script", "article", "image", "review"]);
  expect(resolveRoute("/projects/other/article", identity).projectStages?.map(s => s.id)).toEqual(["script", "article", "review"]);
});
