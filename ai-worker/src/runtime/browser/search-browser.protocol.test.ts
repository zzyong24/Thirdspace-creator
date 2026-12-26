import { describe, expect, it, vi } from "vitest";
import { assertSearchQueryIdentity, buildSearchUrl, createBrowserScrapeAdapter, parseBaiduResults } from "./search-browser";
import { BrowserSearchVerificationRequired, createBrowserSearchFallbackState, searchBundledBrowserWithFallback } from "./browser-search-fallback";
import type { SearchSpec } from "../search-factory";
const spec = (baseUrl: string | null): SearchSpec => ({ provider: "browser", baseUrl, model: "", token: "" });

const baidu = "https://www.baidu.com/s?wd={q}";
const result = (url: string, title = "资料") =>
  `<div class="result c-container" mu="${url}"><h3><a>${title}</a></h3></div>`;

function searchPage(html: string, baseUrl: string | null = baidu, finalUrl?: string) {
  let requested = "";
  const screenshot = vi.fn(async () => new Uint8Array([1]));
  const saveScreenshot = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const adapter = createBrowserScrapeAdapter({
    openContext: async () => ({
      newPage: async () => ({
        goto: async target => { requested = target; return null; },
        url: () => finalUrl ?? requested, title: async () => "", content: async () => html, screenshot,
      }),
      close,
    }),
    saveScreenshot,
  });
  return { run: () => adapter.search(spec(baseUrl), "资料", {count: 10, timeoutMs: 120_000}), close, screenshot, saveScreenshot };
}

describe("[T-1506] 检索结果、验证页和实际存证", () => {
  it("旧端口异常中的网址不参与验证判断，也不传给回执和业务错误", async () => {
    const state = createBrowserSearchFallbackState();
    const attempts: string[] = [];
    const run = async () => { throw new Error("net::ERR_FAILED at https://example.org/captcha?q=private-query"); };
    const failed = searchBundledBrowserWithFallback("测试", undefined, run, attempt => attempts.push(attempt.error ?? ""), {state});
    await expect(failed).rejects.toThrow("net::ERR_FAILED");
    await expect(failed).rejects.not.toThrow(/https?:|example\.org|private-query/);
    expect(attempts).toHaveLength(2);
    expect(attempts.join()).not.toMatch(/https?:|example\.org|private-query/);
    expect(state).toEqual(createBrowserSearchFallbackState());
  });

  it.each(["captcha", "人机验证", "检索命中登录墙 / 反爬验证"])("旧端口明确报告 %s 时仍按验证页冷却", async message => {
    const state = createBrowserSearchFallbackState();
    const run = vi.fn(async () => { throw new Error(message); });
    for (const query of ["第一次", "第二次"]) {
      await expect(searchBundledBrowserWithFallback(query, undefined, run, undefined, {state}))
        .rejects.toBeInstanceOf(BrowserSearchVerificationRequired);
    }
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("DuckDuckGo 的人工验证表单不是空结果，文档里的示例不触发验证", async () => {
    const page = searchPage('<form id="challenge-form"><span class="anomaly-modal__description">Confirm this search</span></form>', null);
    await expect(page.run()).rejects.toThrow("登录墙");
    expect(page.screenshot).not.toHaveBeenCalled();
    const success = searchPage('<script>const form=\'<form id="challenge-form">\'</script><div class="result"><a class="result__a" href="https://example.org/a">challenge-form</a></div>', null);
    await expect(success.run()).resolves.toMatchObject([{url:"https://example.org/a"}]);
  });

  it.each([
    {name: "百度", baseUrl: baidu, html: result("https://example.org/a", "关于<em>验证码</em>的文章")},
    {name: "DuckDuckGo", baseUrl: null, html: '<div class="result"><a class="result__a" href="https://example.org/a">文章</a><a class="result__snippet">扫码登录教程</a></div>'},
  ])("$name 正常结果的标题或摘要包含验证字样时仍保留结果和显式存证", async ({baseUrl, html}) => {
    const page = searchPage(html, baseUrl);
    await expect(page.run()).resolves.toMatchObject([{url: "https://example.org/a"}]);
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(page.saveScreenshot).toHaveBeenCalledTimes(1);
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    {name: "整页验证", html: "<main>人机验证</main>"},
    {name: "有效结果外另有验证提示", html: result("https://example.org/a", "验证码") + "<p>请先登录</p>"},
    {name: "标题内嵌验证控件", html: result("https://example.org/a", '验证码<input name="captcha">')},
    {name: "结果块还含验证表单", html: result("https://example.org/a", "验证码").replace("</div>", "<form><input></form></div>")},
    {name: "来源重定向至登录页", html: result("https://example.org/a", "验证码"), url: "https://www.baidu.com/login?wd=资料"},
    {name: "结构未知", html: "<main>资料 验证码</main>"},
  ])("$name 时仍按验证页处理", async ({html, url}) => {
    const page = searchPage(html, baidu, url);
    await expect(page.run()).rejects.toThrow("登录墙");
    expect(page.screenshot).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it("明确无结果时仍可诚实返回空数组", async () => {
    await expect(searchPage("<p>无结果</p>").run()).resolves.toEqual([]);
  });

  it("取消挂起的导航只关闭一次自有上下文，且不开始内容读取", async () => {
    const controller = new AbortController();
    const content = vi.fn(async () => "");
    const close = vi.fn(async () => {});
    const adapter = createBrowserScrapeAdapter({
      openContext: async () => ({
        newPage: async () => ({
          goto: async () => { controller.abort(); return null; },
          url: () => "", title: async () => "", content, screenshot: async () => new Uint8Array(),
        }),
        close,
      }),
    });
    await expect(adapter.search(spec(baidu), "资料", {count: 10, timeoutMs: 120_000, signal: controller.signal}))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(content).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(["https://bad host.org/", "https://u@example.org/", "https://127.0.0.1/page", "javascript:void(0)"])(
    "不能把仅含不可用链接的页面结算为成功或回传原始地址（%#）", async url => {
      const page = searchPage(result(url));
      await expect(page.run()).rejects.toThrow("链接");
      expect(page.close).toHaveBeenCalledTimes(1);
    },
  );
});

describe("搜索回执传输身份（无网络）", () => {
  it("中文多词及特殊字符完整保留，正常跟踪参数和地区子域不改查询", () => {
    const query = "个人开发者 支付合规 & KYC + 税务";
    for (const baseUrl of [null, "https://www.baidu.com/s?wd={q}"]) {
      const requested = buildSearchUrl(spec(baseUrl), query);
      const actual = new URL(requested);
      actual.searchParams.set("tracking", "1");
      if (!baseUrl) actual.hostname = "duckduckgo.com";
      expect(() => assertSearchQueryIdentity(requested, actual.href, query)).not.toThrow();
    }
  });
  it("不同查询、缺字段、重复字段和不同引擎不能算原查询结果", () => {
    const url = buildSearchUrl(spec("https://www.bing.com/search?q={q}"), "支付合规");
    for (const actual of ["https://www.bing.com/search?q=plumber", "https://www.bing.com/", `${url}&q=other`, "https://www.baidu.com/s?wd=支付合规"]) {
      expect(() => assertSearchQueryIdentity(url, actual, "支付合规")).toThrow();
    }
  });
  it("自定义查询参数允许地区跳转和跟踪参数，仍拒绝查询值改变", () => {
    const requested = buildSearchUrl(spec("https://search.example/search?query={q}&lang=zh"), "支付 合规");
    expect(() => assertSearchQueryIdentity(requested, "https://cn.search.example/find?query=支付+合规&lang=zh-CN&source=desktop", "支付 合规")).not.toThrow();
    expect(() => assertSearchQueryIdentity(requested, "https://cn.search.example/find?query=other", "支付 合规")).toThrow();
  });
  it("自定义路径查询允许地区前缀和尾斜线，仍拒绝明确查询段丢失", () => {
    const requested = buildSearchUrl(spec("https://search.example/search/{q}"), "支付 合规");
    expect(() => assertSearchQueryIdentity(requested, "https://cn.search.example/zh/search/支付%20合规/?source=desktop", "支付 合规")).not.toThrow();
    expect(() => assertSearchQueryIdentity(requested, "https://cn.search.example/zh/search/other/", "支付 合规")).toThrow();
  });
  it("未知自定义载体不新增推测约束", () => {
    const requested = buildSearchUrl(spec("https://search.example/search?term=prefix-{q}"), "支付合规");
    expect(() => assertSearchQueryIdentity(requested, "https://cn.search.example/result?opaque=123", "支付合规")).not.toThrow();
  });
  it("读取DOM过程中换成另一查询会拒绝，追加跟踪参数仍可用", async () => {
    for (const changeQuery of [true, false]) {
      let pageUrl = "";
      const adapter = createBrowserScrapeAdapter({ openContext: async () => ({
        newPage: async () => ({ goto: async url => { pageUrl = url; return { status: () => 200, url: () => url }; },
          url: () => pageUrl, title: async () => "", content: async () => {
            pageUrl = changeQuery ? "https://www.bing.com/search?q=other" : `${pageUrl}&tracking=1`;
            return '<li class="b_algo"><h2><a href="https://example.com">资料</a></h2></li>';
          }, screenshot: async () => new Uint8Array() }), close: async () => {},
      }), saveScreenshot: async () => {} });
      const result = adapter.search(spec("https://www.bing.com/search?q={q}"), "支付合规", { count: 10, timeoutMs: 15000 });
      if (changeQuery) await expect(result).rejects.toThrow("查询词");
      else expect(await result).toHaveLength(1);
    }
  });
  it("实际页面改词时不能被旧导航响应掩盖，且仍关闭上下文", async () => {
    let requested = "", closed = false;
    const adapter = createBrowserScrapeAdapter({ openContext: async () => ({
      newPage: async () => ({ goto: async url => { requested = url; return { status: () => 200, url: () => requested }; },
        url: () => "https://www.bing.com/search?q=Redmond+plumber", title: async () => "", content: async () => '<li class="b_algo"><h2><a href="https://example.com">水管工</a></h2></li>', screenshot: async () => new Uint8Array() }),
      close: async () => { closed = true; },
    }), saveScreenshot: async () => {} });
    await expect(adapter.search(spec("https://www.bing.com/search?q={q}"), "支付合规", { count: 10, timeoutMs: 15000 })).rejects.toThrow("查询词");
    expect(closed).toBe(true);
  });
});

it("百度下一结果标题与摘要不能串到无标题上一条", () => {
  const rows = parseBaiduResults('<div class="result c-container" mu="https://example.com/first"></div><div class="result c-container" mu="https://example.com/second"><h3><a>第二条标题</a></h3><span class="content-right">第二条摘要</span></div>');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ url: "https://example.com/second", title: "第二条标题", snippet: "第二条摘要" });
});
