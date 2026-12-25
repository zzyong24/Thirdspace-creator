// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { layoutScale, layoutWidth, draggedRailWidth } from "./layout-scale";

describe("窗口与布局坐标", () => {
  it.each([1, 1.04, 1.12, 1.28, 1.5])("缩放 %s 的分栏宽度和指针落点一致", (scale) => {
    const el = document.createElement("div");
    Object.defineProperty(el, "currentCSSZoom", { value: scale });
    el.getBoundingClientRect = () => new DOMRect(122, 0, 960 * scale, 660);
    expect(layoutWidth(el)).toBeCloseTo(960);
    const start = { startWidth: 380, startX: 122 + (960 - 380 - 17) * scale, scale: layoutScale(el) };
    expect(draggedRailWidth(start, start.startX - 30 * scale)).toBeCloseTo(410);
  });

  it("有效缩放已经包含嵌套的反向缩放，不能再乘设备像素比", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "currentCSSZoom", { value: 1 });
    expect(layoutScale(el)).toBe(1);
  });

  it("未知的 WebView 缩放不产生无效宽度", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "currentCSSZoom", { value: Number.NaN });
    expect(layoutScale(el)).toBe(1);
  });
});
