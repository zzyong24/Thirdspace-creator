import {executionTimeoutMs} from "@creatoros/contract/timeout-policy";
import { parseDuckDuckGoResults } from "./search-duckduckgo";
import { assertPublicUrlSyntax } from "./url-guard";
import { readBaiduSearchPage } from "./baidu-search-page";
import { bindAbortContext } from "./abort-context";
import { promises as fs } from "node:fs";
import path from "node:path";

// 浏览器搜索适配器(T-126b)—— 实现 ai-worker SearchProviderAdapter,**免 key + 自截图**。
// 对应用户诉求「之前通过 Chrome DevTools 让 Agent 操作浏览器」:provider="browser" 时,服务端真开
// 无头 Chromium 导航到搜索引擎(默认 DuckDuckGo HTML,可 baseUrl 换)→ 抓 SERP HTML → 纯函数解析结果 →
// SearchResult[];同时 page.screenshot() 落 .cache/ 存证(不可抵赖的检索证据)。任意模型都能真联网。
//
// ── 分层(对齐 web-capture.ts 可测范式)──────────────────────────────────────────
//   ① openContext 端口注入(默认真 realOpenContext 起干净无头 Chromium;单测注 fake page/context,
//      不起真浏览器)→ 导航/登录墙/HTTP 报错分类可确定性单测;
//   ② parseBingResults 是**纯函数**(SERP HTML → SearchResult[]),用 fixture HTML 零成本单测。
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────────
// 搜索引擎 SERP 结构会变、有反爬,本适配器天生**较脆弱**(SPEC §9 R2 标 ★★):导航失败 / HTTP 4xx-5xx
// / 命中登录墙·验证码 / 解析不出结果 → 抛 SearchExecutionError，上层只能切换
// 其他真实搜索引擎或诚实返回失败，不用模型记忆冒充联网结果。

import {
  SearchExecutionError,
  type SearchProviderAdapter,
  type SearchResult,
  type SearchSpec,
  type SearchWebOptions,
} from "../search-factory";
import {
  detectLoginWall,
  WALL_CONTENT_HINTS,
  realOpenContext,
  type CaptureCapableContext,
  type CaptureCapablePage,
} from "./web-capture";

// 默认搜索引擎:DuckDuckGo HTML。baseUrl 可换成含 {q} 占位的 URL 模板(如自建/其它引擎)。
const DEFAULT_ENGINE = "https://html.duckduckgo.com/html/?q={q}";
const NAV_TIMEOUT_MS = 120_000;

// 从 spec.baseUrl 模板(或默认)构造搜索 URL,{q}=编码后的 query。无 {q} 占位则追加在末尾。
export function buildSearchUrl(spec: SearchSpec, query: string): string {
  const tpl = (spec.baseUrl ?? "").trim() || DEFAULT_ENGINE;
  const enc = encodeURIComponent(query.trim());
  return tpl.includes("{q}") ? tpl.replace(/\{q\}/g, enc) : `${tpl}${enc}`;
}

function searchEngine(url: URL) {
  const host = url.hostname;
  if (host === "bing.com" || host.endsWith(".bing.com")) return "bing";
  if (host === "baidu.com" || host.endsWith(".baidu.com")) return "baidu";
  if (host === "duckduckgo.com" || host.endsWith(".duckduckgo.com")) return "duckduckgo";
  return null;
}

/** SEMANTIC_BOUNDARY_ALLOW: 只核对搜索协议传输身份，不判断查询或结果语义。
 * 内置引擎比较明确的 q/wd；自定义模板仅核对可确定的查询载体，不约束地区或跟踪参数。
 */
export function assertSearchQueryIdentity(requestedUrl: string, finalUrl: string, query: string): void {
  let requested: URL, final: URL;
  try { requested = new URL(requestedUrl); final = new URL(finalUrl); }
  catch { throw new SearchExecutionError("搜索回执地址无效，无法核对查询词"); }
  const requestedEngine = searchEngine(requested);
  if (requestedEngine) {
    const key = requestedEngine === "baidu" ? "wd" : "q";
    const before = requested.searchParams.getAll(key), after = final.searchParams.getAll(key);
    if (searchEngine(final) !== requestedEngine || before.length !== 1 || before[0] !== query.trim() || after.length !== 1 || after[0] !== before[0]) {
      throw new SearchExecutionError("搜索页面查询词与本次请求不一致，不能使用这批结果");
    }
    return;
  }
  const expected = query.trim();
  if (!expected) return;
  const carriers = [...new Set([...requested.searchParams].filter(([, value]) => value === expected).map(([key]) => key))]
    .filter(key => requested.searchParams.getAll(key).length === 1);
  if (carriers.length) {
    for (const key of carriers) {
      const values = final.searchParams.getAll(key);
      if (values.length !== 1 || values[0] !== expected) throw new SearchExecutionError("自定义搜索页面查询词与本次请求不一致");
    }
    return;
  }
  const segments = (url: URL) => url.pathname.split("/").map(value => { try { return decodeURIComponent(value); } catch { return value; } });
  // 地区前缀或尾部斜线变化不改变明确的查询路径段；不推测未知模板的协议。
  if (segments(requested).includes(expected) && !segments(final).includes(expected)) {
    throw new SearchExecutionError("自定义搜索页面查询路径与本次请求不一致");
  }
}

// 解 CDATA/HTML 标签 + 常见实体 → 纯文本。
function stripHtml(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 纯函数:Bing SERP HTML → SearchResult[]。Bing 自然结果结构:
 *   <li class="b_algo"> ... <h2><a href="URL">Title</a></h2> ... <p>snippet</p> ... </li>
 * 天生脆弱(Bing 改版即失效)→ 解析不出即返 [],上层切换真实来源(不硬凑)。导出供单测。
 */
// SEMANTIC_BOUNDARY_ALLOW: 仅解码搜索引擎的跳转协议，不判断内容可信度或替用户选择来源。
export function resolveBingResultUrl(raw: string): string {
  try {
    const link = new URL(raw);
    if (!['http:', 'https:'].includes(link.protocol)) return '';
    if ((link.hostname === 'bing.com' || link.hostname.endsWith('.bing.com')) && link.pathname === '/ck/a') {
      const encoded = link.searchParams.get('u');
      if (!encoded) return raw;
      const target = new URL(encoded.startsWith('a1')
        ? Buffer.from(encoded.slice(2), 'base64url').toString('utf8')
        : encoded);
      return ['http:', 'https:'].includes(target.protocol) ? target.href : '';
    }
    return link.href;
  } catch {
    return '';
  }
}

export function parseBingResults(html: string): SearchResult[] {
  const out: SearchResult[] = [];
  const blocks = html.match(/<li class="b_algo"[\s\S]*?<\/li>/gi) ?? [];
  for (const block of blocks) {
    const a = /<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(
      block,
    );
    if (!a) continue;
    const url = resolveBingResultUrl(stripHtml(a[1] ?? ""));
    if (!/^https?:\/\//i.test(url)) continue; // URL 一等公民,非 http(s) 丢弃
    const title = stripHtml(a[2] ?? "");
    const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const snippet = p ? stripHtml(p[1] ?? "") : "";
    const siteName = new URL(url).hostname;
    out.push({
      title: title || url,
      url,
      snippet,
      ...(siteName ? { siteName } : {}),
    });
  }
  return out;
}

/**
 * [T-390] 纯函数:百度 SERP HTML → SearchResult[]。百度自然结果结构:
 *   <div class="result c-container …" mu="真实URL"> … <h3 …><a href="baidu.com/link?url=…">Title</a></h3> …
 * 关键点:`mu` 属性带**真实落地 URL**(href 是 baidu.com/link 跳转链,对上层无用)——只收
 * 开标签同时含 `class="…result…"` 与 `mu="http(s)://…"` 的块。同 Bing 解析一样天生脆弱
 * (百度改版即失效)→ 解析不出返 [],上层降级诚实。导出供单测。
 */
export function parseBaiduResults(html: string): SearchResult[] {
  const out: SearchResult[] = [];
  const tags = [...html.matchAll(/<div\b[^>]*>/gi)].filter(match => /class="[^"]*\bresult\b[^"]*"/i.test(match[0]));
  for (const [index, m] of tags.entries()) {
    const tag = m[0];
    if (!/class="[^"]*\bresult\b[^"]*"/i.test(tag)) continue;
    const mu = /\bmu="(https?:\/\/[^"]+)"/i.exec(tag);
    if (!mu) continue;
    const url = stripHtml(mu[1] ?? "");
    if (!/^https?:\/\//i.test(url)) continue;
    // 标题/摘要在本块后续片段里(到下一个 result 块或 3000 字符窗口内,best-effort)。
    const start = m.index! + tag.length;
    const end = Math.min(start + 3000, tags[index + 1]?.index ?? html.length);
    const windowEnd = html.slice(start, end);
    const a = /<h3[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i.exec(windowEnd);
    if (!a) continue;
    const title = stripHtml(a[1] ?? "");
    if (!title) continue;
    const sn = /<span[^>]*class="[^"]*content-right[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(
      windowEnd,
    );
    const snippet = sn ? stripHtml(sn[1] ?? "") : "";
    let siteName: string;
    try {
      siteName = new URL(url).hostname;
    } catch {
      continue;
    }
    out.push({
      title: title || url,
      url,
      snippet,
      ...(siteName ? { siteName } : {}),
    });
  }
  return out;
}

/** 按 SERP 最终 URL 的 host 选解析器(DDG独立解析，baidu → 百度解析,其它保留Bing兼容);主解析
 *  空结果时再试另一家(engine 模板可自定义,host 判断失误时兜底)。导出供单测。 */
export function parseSerpResults(finalUrl: string, html: string): SearchResult[] {
  let host = "";
  try {
    host = new URL(finalUrl).hostname.toLowerCase();
  } catch {
    host = "";
  }
  if (host === "duckduckgo.com" || host.endsWith(".duckduckgo.com")) return parseDuckDuckGoResults(html);
  const isBaidu = host === "baidu.com" || host.endsWith(".baidu.com");
  const primary = isBaidu ? parseBaiduResults : parseBingResults;
  const secondary = isBaidu ? parseBingResults : parseBaiduResults;
  const first = primary(html);
  return first.length ? first : secondary(html);
}

// SEMANTIC_BOUNDARY_ALLOW: 仅区分搜索结果字段和页面控件，保留页面其余部分的完整登录墙判断。
function searchLoginWall(finalUrl: string, html: string, rows: SearchResult[]) {
  // DuckDuckGo 的人工验证仍可能返回 HTTP 202，且不含通用登录墙关键词。
  if (html.includes("challenge-form") && searchEngine(new URL(finalUrl)) === "duckduckgo") {
    const markup = html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    if (/<form\b[^>]*\sid\s*=\s*["']challenge-form["']/i.test(markup)) return true;
  }
  if (!detectLoginWall(finalUrl, html)) return false;
  if (!rows.length || detectLoginWall(finalUrl, "")) return true;
  const engine = searchEngine(new URL(finalUrl));
  if (engine !== "baidu" && engine !== "duckduckgo") return true;
  if (/<dialog\b|\s(?:role\s*=\s*["']?dialog|type\s*=\s*["']?password|(?:id|name)\s*=\s*["']?[^"'\s>]*captcha)/i.test(html)) return true;

  // 只在墙提示与已解析的结果并存时，复核完整结果块。保留块外文本和所有非结果字段。
  const fields = engine === "baidu"
    ? /<h3\b[^>]*>\s*<a\b[^>]*>[\s\S]*?<\/a>\s*<\/h3>|<span\b[^>]*\sclass="[^"]*\bcontent-right\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi
    : /<a\b[^>]*\sclass=["'][^"']*\bresult__(?:a|snippet)\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi;
  let depth = 0, start = 0, cursor = 0, masked = "";
  for (const tag of html.matchAll(/<\/?div\b[^>]*>/gi)) {
    if (tag[0][1] !== "/") {
      if (depth) depth++;
      else if (/\sclass=["'][^"']*(?<![\w-])result(?![\w-])[^"']*["']/i.test(tag[0])) {
        depth = 1;
        start = tag.index!;
      }
      continue;
    }
    if (!depth) continue;
    depth--;
    if (depth) continue;
    const end = tag.index! + tag[0].length;
    const block = html.slice(start, end);
    if (/<(?:input|iframe|form|button|select|textarea)\b/i.test(block)) return true;
    const entries = parseSerpResults(finalUrl, block);
    const row = entries[0];
    if (entries.length !== 1 || !row || !rows.some(r => r.url === row.url && r.title === row.title && r.snippet === row.snippet)) continue;
    masked += html.slice(cursor, start) + block.replace(fields, field => {
      // 仅标题、摘要和高亮标记。含输入、表单、弹层或无法匹配的部分原样交给登录墙检测。
      if (/<(?!\/?(?:a|h3|span|em|b|strong|mark)\b)/i.test(field)) return field;
      const value = stripHtml(field);
      return value && (value === row.title || value === row.snippet) ? "" : field;
    });
    cursor = end;
  }
  return depth !== 0 || cursor === 0 || detectLoginWall(finalUrl, masked + html.slice(cursor));
}

function publicSearchResults(rows: SearchResult[], html: string, count: number) {
  if (count <= 0) return [];
  const accepted: SearchResult[] = [];
  for (const row of rows) {
    try {
      const url = assertPublicUrlSyntax(row.url);
      if (url.username || url.password) continue;
      if (row.title.length > 10_000 || row.snippet.length > 100_000 || (row.siteName?.length ?? 0) > 1_000) continue;
    } catch {
      continue;
    }
    accepted.push(row);
    if (accepted.length >= count) break;
  }
  // 链接被解析器剔除与引擎明确返回空要分开，前者应允许上层尝试备用来源。
  if (!accepted.length && (rows.length || /<div\b[^>]*\bmu\s*=|<a\b[^>]*\bresult__a\b|<li class="b_algo"/i.test(html))) {
    throw new SearchExecutionError("检索结果链接不可用");
  }
  return accepted;
}

function blockedSearch(): never {
  throw new SearchExecutionError("browser 检索命中登录墙 / 反爬验证 —— 换搜索引擎(baseUrl)或改用 rss provider。");
}

async function readSearchResults(page: CaptureCapablePage, requested: string, finalUrl: string, query: string, count: number, signal?: AbortSignal) {
  const verify = (actual: string) => {
    if (detectLoginWall(actual, "")) blockedSearch();
    assertSearchQueryIdentity(requested, actual, query);
  };
  verify(finalUrl);
  const readFailed = (): never => {
    signal?.throwIfAborted();
    throw new SearchExecutionError("无法读取检索页面内容");
  };
  if (page.evaluate && searchEngine(new URL(requested)) === "baidu" && new URL(finalUrl).pathname === "/s") {
    const snapshot = await page.evaluate(readBaiduSearchPage, {query: query.trim(), hints: WALL_CONTENT_HINTS}).catch(readFailed);
    signal?.throwIfAborted();
    verify(snapshot.url);
    verify(page.url());
    if (snapshot.blocked) blockedSearch();
    if (snapshot.rows.length) return publicSearchResults(snapshot.rows, "", count);
  }
  // 兼容其他引擎、旧端口及未识别结构。读页失败、验证、取消、查询变化都不能继续取数。
  const html = await page.content().catch(readFailed);
  signal?.throwIfAborted();
  verify(page.url() || finalUrl);
  const rows = parseSerpResults(finalUrl, html);
  if (searchLoginWall(finalUrl, html, rows)) blockedSearch();
  return publicSearchResults(rows, html, count);
}

// query → 文件名安全 slug(截断 40)。
function slugify(query: string): string {
  return (
    query
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "q"
  );
}

// 默认截图 sink:落 .cache/search-browser/<slug>.png(存证/调试用,不进库、不提交)。best-effort。
async function defaultSaveScreenshot(
  bytes: Uint8Array,
  slug: string,
): Promise<void> {
  const dir = path.join(process.cwd(), ".cache", "search-browser");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${slug}.png`), bytes);
}

/** 可注入依赖(默认真 realOpenContext + 落 .cache 截图;单测注 fake context/noop sink 不碰浏览器/fs)。 */
export interface BrowserScrapeDeps {
  openContext?: () => Promise<CaptureCapableContext>;
  /** false 表示调用方无需存证，连截图本身也跳过。未传时保留默认落盘。 */
  saveScreenshot?: false | ((bytes: Uint8Array, slug: string) => Promise<void>);
}

export function createBrowserScrapeAdapter(
  deps: BrowserScrapeDeps = {},
): SearchProviderAdapter {
  const openContext = deps.openContext ?? realOpenContext;
  const saveScreenshot = deps.saveScreenshot ?? defaultSaveScreenshot;
  return {
    async search(
      spec: SearchSpec,
      query: string,
      opts: Required<Pick<SearchWebOptions, "count" | "timeoutMs">> & Pick<SearchWebOptions, "signal">,
    ): Promise<SearchResult[]> {
      opts.signal?.throwIfAborted();
      const url = buildSearchUrl(spec, query);
      const ctx = await openContext();
      const lifetime = bindAbortContext(opts.signal, () => ctx.close());
      try {
        opts.signal?.throwIfAborted();
        const page = await ctx.newPage();
        opts.signal?.throwIfAborted();
        let resp;
        try {
          resp = await page.goto(url, {
            // 搜索页有广告/统计长连接，networkidle 会把已可用的 SERP 拖到超时。
            waitUntil: "domcontentloaded",
            timeout: executionTimeoutMs(opts.timeoutMs, NAV_TIMEOUT_MS),
          });
        } catch (error) {
          opts.signal?.throwIfAborted();
          // Playwright 的导航异常可能包含整条请求和查询词，不能据此判断页面出现验证。
          const detail = error instanceof Error ? error.message : String(error);
          throw new SearchExecutionError(/https?:\/\//i.test(detail) ? "browser 检索导航失败" : `browser 检索导航失败:${detail}`);
        }
        opts.signal?.throwIfAborted();
        const status = resp ? resp.status() : 0;
        if (status >= 400) {
          throw new SearchExecutionError(
            `browser 检索返回 HTTP ${status}(搜索页不可访问)`,
          );
        }
        const finalUrl = page.url() || (resp ? resp.url() : "");
        const results = await readSearchResults(page, url, finalUrl, query, opts.count, opts.signal);
        opts.signal?.throwIfAborted();
        // 自截图存证(best-effort;失败不阻断结果)。
        if (saveScreenshot) {
          try {
            const bytes = await page.screenshot({ type: "png", fullPage: false });
            if (bytes && bytes.byteLength > 0 && !opts.signal?.aborted) {
              await saveScreenshot(bytes, slugify(query));
            }
          } catch {
            /* 截图失败不阻断检索 */
          }
        }
        opts.signal?.throwIfAborted();
        return results;
      } finally {
        await lifetime.close().catch(() => {});
      }
    },
  };
}
