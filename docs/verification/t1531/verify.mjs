// 双端使用实际测得的数据。工作台随宽高放大，独立助手仅使用自身阅读比例。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url)));
function close(actual, expected, tolerance, key) {
  assert(Math.abs(actual - expected) <= tolerance, key + " 实测 " + actual + "，预期 " + expected);
}

const screens = [
  [1280, 800],
  [760, 480],
  [1920, 1080],
  [3440, 900],
  [3440, 1440],
];
const dialogs = [screens[0], screens[1], screens[4]];
const points = (rows) => rows.map((r) => [r.viewport.width, r.viewport.height]);

function verify(rows, before = false) {
  const workspace = rows.filter((r) => r.page === "workspace");
  const base = workspace.find((r) => r.viewport.width === 1280);
  assert(base && workspace.some((r) => r.viewport.width === 3440 && r.viewport.height === 1440));
  close(base.title.fontSize, 18, 0.08, "常规标题字号");
  close(base.open.height, 44, 1, "常规入口高度");
  if (!before) assert.deepEqual(points(workspace), screens);
  for (const r of workspace) {
    const { width, height } = r.viewport;
    const key = width + "×" + height;
    const factor = Math.max(1, Math.min(1.5, 1 + (width - 1440) / 4000, height / 864));
    close(r.body.zoom, factor, 0.006, key + " 全局缩放");
    close(r.title.fontSize, base.title.fontSize * factor, 0.08, key + " 标题字号");
    close(r.body.fontSize, 16 * factor, 0.08, key + " 正文字号");
    close(r.open.height, base.open.height * factor, 1, key + " 入口高度");
    assert(r.title.hits === 5 && r.open.hits === 5 && r.title.clip <= 1 && r.open.clip <= 1);
    if (!before) {
      close(r.shellWidth, width, 1.5, key + " 工作台宽度");
      close(r.shellHeight, height, 1.5, key + " 工作台高度");
      close(r.description.fontSize, 12 * factor, 0.1, key + " 说明字号");
      close(r.description.lineHeight, 20 * factor, 1, key + " 说明行高");
    }
  }
  for (const page of ["assistant", "position"]) {
    const entries = rows.filter((r) => r.page === page);
    assert.deepEqual(points(entries), dialogs);
    for (const r of entries) {
      assert(r.draftRetained);
      for (const field of ["input", "send", "close", "newChat", "history"]) {
        assert(r[field].hits === 5 && r[field].clip <= 1, page + " " + field);
      }
      close(r.input.zoom, 1, 0.01, page + " 独立比例");
      close(r.input.fontSize, r.viewport.width === 3440 ? 21 : 16, 0.1, page + " 独立字号");
      assert(r.messages.height >= 92 && r.input.width <= 1300);
    }
  }
}
function checkMenu({ active, menu, view, hit }) {
  assert.deepEqual(view, [3440, 1440]);
  const [x, y, w, h] = active;
  const [left, top, width, height] = menu;
  close(left, x, 3, "设置菜单横坐标");
  close(width, w, 3, "设置菜单宽度");
  assert(
    width > 0 &&
      height > 0 &&
      left >= 0 &&
      top >= 0 &&
      left + width <= view[0] + 1 &&
      top + height <= view[1] + 1,
  );
  assert(top >= y + h - 1 && top - y - h <= 16, "设置菜单未紧邻触发按钮");
  assert(hit.length >= 2 && hit.every((v) => v === true));
}

export function checkSurface(d) {
  const data = (kind) => d.events.filter((e) => e.kind === kind).map((e) => e.data);
  const rows = data("layout");
  verify(rows);
  const menus = data("layout-menu");
  assert.equal(menus.length, 1);
  checkMenu(menus[0]);
  // 坐标由 WebView 能力决定，同一操作系统升级后也可能切换模式。
  assert(["layout", "viewport"].includes(menus[0].rectMode));
  assert.equal(menus[0].trusted, false);
  const rails = data("layout-rail");
  assert.equal(rails.length, 1);
  const [rail] = rails;
  assert(rail.restored && rail.zoom === 1.5 && rail.trusted === false);
  assert.equal(rail.moved.requested, -rail.back.requested);
  for (const drag of [rail.moved, rail.back]) {
    assert(drag.saved && Math.abs(drag.requested) === 120);
    close(drag.pixels, drag.requested, 1, "分栏位移");
    close(drag.logical, -drag.requested / 1.5, 1, "分栏保存宽度变化");
  }
  return rows;
}

function main() {
  if (process.argv[2] === "--before") {
    verify(read("before-mac.json").layouts, true);
  } else if (process.argv[2] === "--before-spacing") {
    const old = read("mac-title.json");
    assert.equal(old.points.filter((p) => p.hit).length, 5, "超宽屏工作台标题五点命中");
  } else if (process.argv[2] === "--before-menu") {
    checkMenu(read("mac-popper.json").records[0]);
  } else {
    for (const os of ["mac", "windows"]) {
      const d = read("../t1530/data/" + os + "-business.json");
      assert.equal(d.host.os, os === "mac" ? "darwin" : "win32");
      const rows = checkSurface(d);
      console.log(
        os,
        rows
          .filter((r) => r.page === "workspace")
          .map((r) => [r.viewport.width, r.viewport.height, r.body.zoom, r.title.fontSize, r.open.height]),
      );
    }
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
