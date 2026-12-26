import { it, expect } from "vitest";
import { withProjectMetrics } from "./project-list-data";
import type { ProjectListRow } from "@/types/view-models";

it("X 浏览和旧公众号阅读不会计入视频播放排序", () => {
  const rows = ["x", "wx", "video"].map((id) => ({id})) as ProjectListRow[];
  const values = withProjectMetrics(rows, [
    {projectId:"x",platform:"x",views:123,likes:4},
    {projectId:"wx",platform:"wechatOfficialAccount",views:901},
    {projectId:"video",platform:"bilibili",plays:0},
  ]);
  expect(values.map(v=>v.metrics?.plays)).toEqual([null,null,0]);
  expect(values[0]?.metrics?.likes).toBe(4);
});

it("公众号阅读和小红书浏览单列，不能增加播放，保留互动与零值", () => {
  const rows = ["wx", "red", "video", "mixed"].map((id) => ({ id })) as ProjectListRow[];
  const values = withProjectMetrics(rows, [
    { projectId: "wx", platform: "wechatOfficial", views: 900, comments: 0 },
    { projectId: "red", platform: "xiaohongshu", views: 100, likes: "20" },
    { projectId: "video", platform: "douyin", views: 0, plays: 500 },
    { projectId: "mixed", platform: "douyin", plays: "84" },
    { projectId: "mixed", platform: "xiaohongshu", views: 900, likes: 1 },
  ]);
  expect(values.map((v) => v.metrics?.plays)).toEqual([null, null, 0, 84]);
  expect(values.map((v) => v.metrics?.likes)).toEqual([null, 20, null, 1]);
  expect(values[0]?.metrics?.comments).toBe(0);
});
