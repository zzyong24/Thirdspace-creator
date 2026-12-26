import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { buildSearchUrl, createBrowserScrapeAdapter } from "./search-browser";

const spec = { provider: "browser", baseUrl: "https://www.baidu.com/s?wd={q}", model: "", token: "" } as const;
const query = "验证码 汉语词典";
const requested = buildSearchUrl(spec, query);
const entry = (path: string, title = "关于<em>验证码</em>的解释", extra = "") =>
  `<div class="result c-container" mu="https://example.org/${path}">
    <h3><a>${title}</a></h3><div class="cos-line-clamp-2">词义 <em>验证码</em></div>${extra}</div>`;
const normal = `<title>${query}_百度搜索</title><body><textarea id="chat-textarea">${query}</textarea>
  <div id="content_left">${Array.from({length: 7},(_,i)=>entry(String(i))).join("")}</div>`;

function fixture(html = normal, mode = "ok") {
  const signal = new AbortController();
  let url = mode === "login" ? requested.replace("/s?", "/login?") : requested;
  const content = vi.fn(async () => html);
  const screenshot = vi.fn(async () => new Uint8Array());
  const close = vi.fn(async () => {});
  const evaluated = vi.fn();
  const evaluate = async <A, R>(fn: (input: A) => R, arg: A) => {
    evaluated();
    if (mode === "error") throw new Error("context closed");
    if (mode === "abort") signal.abort();
    const dom = new JSDOM(html, {url: mode === "snapshot" ? url + "&wd=other" : url, runScripts:"outside-only"});
    try {
      // 模拟浏览器独立执行，禁止投影依赖外层闭包或导入。
      const project = dom.window.eval(`(${fn.toString()})`) as typeof fn;
      const value = project(arg);
      if (mode === "navigated") url += "&wd=other";
      return value;
    } finally { dom.window.close(); }
  };
  const adapter = createBrowserScrapeAdapter({
    openContext: async () => ({
      newPage: async () => ({
        goto: async () => null, url: () => url, title: async () => "", content, screenshot,
        evaluate,
      }),
      close,
    }),
    saveScreenshot: false,
  });
  return {
    run: (count = 10) => adapter.search(spec, query, {count, timeoutMs: 120_000, signal: signal.signal}),
    content, screenshot, evaluate: evaluated, close,
  };
}

describe("T-1506 百度公开搜索页单次 DOM 读取", () => {
  it("区分标题、查询框、结果字段和真正的验证控件，不读整页、不截图", async () => {
    const page = fixture(normal + '<div style="display:none"><input type="password">扫码登录</div>');
    const rows = await page.run();
    expect(rows).toHaveLength(7);
    expect(rows[0]).toEqual({url:"https://example.org/0",siteName:"example.org",title:"关于验证码的解释",snippet:"词义 验证码"});
    expect(page.evaluate).toHaveBeenCalledTimes(1);
    expect(page.content).not.toHaveBeenCalled();
    expect(page.screenshot).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledTimes(1);
  });
  it("不按固定 HTML 字节截断，也不串用其他记录的标题", async () => {
    const page = fixture(`<div id="content_left"><div class="result" mu="https://bad.example/"></div>
      ${entry("x").replace("<h3>", " ".repeat(4000) + "<h3>")}
      ${entry("y").replace("result c-container","result-op c-container")}</div>`);
    expect((await page.run()).map(r=>r.url)).toEqual(["https://example.org/x","https://example.org/y"]);
    expect(page.content).not.toHaveBeenCalled();
  });
  it("隔离畸形、带凭据、过长及本地地址，补齐后面的有效候选", async () => {
    const page = fixture(`<div id="content_left">${entry("a").replace("example.org","localhost")}${entry("b").replace("example.org","u@example.org")}
      ${entry("c","字".repeat(10_001))}${entry("d").replace("example.org","bad host")}${entry("e")}</div>`);
    await expect(page.run(1)).resolves.toMatchObject([{url:"https://example.org/e"}]);
    await expect(fixture().run(0)).resolves.toEqual([]);
  });
  it.each([
    ["正文外验证提示", normal + "<main>请先登录</main>"],
    ["查询框内容不是原查询", normal.replace("</textarea>", " 人机验证</textarea>")],
    ["有结果但标题要求验证", normal.replace(query + "_百度搜索", "百度安全验证")],
    ["输入框", normal + '<input name="captcha">'],
    ["嵌入式挑战", normal + '<iframe src="/captcha"></iframe>'],
    ["结果内校验弹层", normal.replace("<h3>", '<dialog open><input type="password"></dialog><h3>')],
    ["结果内独立提示", normal.replace("<h3>", '<p>请先登录</p><h3>')],
    ["伪装在结果里的验证表单", normal.replace("<em>验证码</em>", '<input name="captcha">')],
    ["不含结果的校验窗", '<div role="dialog">人机验证</div>'],
  ])("%s 必须停止", async (_, html) => {
    const page = fixture(html);
    await expect(page.run()).rejects.toThrow("登录墙");
    expect(page.content).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledTimes(1);
  });
  it.each([["snapshot","查询"],["navigated","查询"],["error","读取"],["login","登录墙"]])("%s 时不降级", async (mode, reason) => {
    const page = fixture(normal, mode);
    await expect(page.run()).rejects.toThrow(reason);
    expect(page.content).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledTimes(1);
  });
  it("读取期间取消时只释放一次", async () => {
    const page = fixture(normal,"abort");
    await expect(page.run()).rejects.toMatchObject({name:"AbortError"});
    expect(page.close).toHaveBeenCalledTimes(1);
    expect(page.content).not.toHaveBeenCalled();
  });
  it("页面结构不匹配时仍能读取原 HTML 结果", async () => {
    const page = fixture('<div class="result" mu="https://example.org/html"><h3><a>原始标题</a></h3></div>');
    await expect(page.run()).resolves.toMatchObject([{url:"https://example.org/html"}]);
    expect(page.content).toHaveBeenCalledTimes(1);
  });
});
