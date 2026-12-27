// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { layoutScale, layoutWidth, draggedRailWidth } from "./layout-scale";

describe("窗口与布局坐标", () => {
  it("缩放工作台时，通用间距和固定行高沿用同一套布局单位", () => {
    // WKWebView 的实际尺寸与五点命中另由 T-1531 原生窗口回归覆盖。
    const css = readFileSync("src/styles/creatoros-system.css", "utf8");
    const rule = css.match(/html\[data-zoom-rect="layout"\]\s+body\s*\{[^{}]*\}/)?.[0];
    expect(rule).toMatch(/--spacing:\s*var\(--creatoros-space-1\)/);
  });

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

  it("WKWebView 返回布局宽度时保留原宽，指针仍按放大后的视口换算", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "currentCSSZoom", { value: undefined });
    Object.defineProperty(el, "offsetWidth", { value: 100 });
    el.getBoundingClientRect = () => new DOMRect(220, 120, 100, 32);
    const before = document.body.style.cssText;
    try {
      document.body.style.setProperty("zoom", "1.5");
      expect(layoutScale(el)).toBe(1.5);
      expect(layoutWidth(el)).toBe(100);
      expect(draggedRailWidth({ startWidth: 100, startX: 405, scale: layoutScale(el) }, 375)).toBe(120);
    } finally {
      document.body.style.cssText = before;
    }
  });

  it("未知的 WebView 缩放不产生无效宽度", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "currentCSSZoom", { value: Number.NaN });
    Object.defineProperty(el, "offsetWidth", { value: 841 });
    el.getBoundingClientRect = () => new DOMRect(0, 0, 840.75, 480);
    expect(layoutScale(el)).toBe(1);
    expect(layoutWidth(el)).toBe(840.75);
  });
});
