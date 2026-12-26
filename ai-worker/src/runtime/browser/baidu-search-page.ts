import type { SearchResult } from "../search-factory";

/**
 * SEMANTIC_BOUNDARY_ALLOW: 只核对页面控件、查询回显和搜索卡片的结构，复用公开页的验证词表。
 * 经 evaluate 独立执行，所有依赖从参数传入。不点击、不读输入值，不传出整页或无关文本。
 */
export function readBaiduSearchPage(input: {query: string; hints: readonly string[]}) {
  const url = location.href;
  const blocked = {url, blocked: true, rows: [] as SearchResult[]};
  const hidden = 'script,style,noscript,template,[hidden],[aria-hidden="true"],dialog:not([open]),' +
    '[style*="display:none" i],[style*="display: none" i],[style*="visibility:hidden" i],[style*="visibility: hidden" i]';
  const controls = document.querySelectorAll(
    'input[type="password"],input[name*="captcha" i],[id*="captcha" i],iframe[src*="captcha" i],form[action*="captcha" i]',
  );
  for (const control of controls) {
    if (control.closest(hidden) || control.matches('input[type="hidden"]')) continue;
    if (control.checkVisibility && !control.checkVisibility({checkVisibilityCSS:true})) continue;
    return blocked;
  }

  const rows: SearchResult[] = [];
  const fields = new Set<Element>();
  const cards = '#content_left .result[mu], #content_left .result-op.c-container[mu]';
  for (const card of document.querySelectorAll(cards)) {
    if (card.closest(hidden)) continue;
    const titleNode = card.querySelector("h3 a");
    const title = titleNode?.textContent?.replace(/\s+/g, " ").trim();
    if (!titleNode || !title || titleNode.closest(cards) !== card) continue;
    const summary = card.querySelector('.c-abstract,[class*="content-right"],.cos-line-clamp-2,a[class*="brief-link"],a[class*="right-link"] p');
    fields.add(titleNode);
    let snippet = "";
    if (summary && summary.closest(cards) === card) {
      fields.add(summary);
      snippet = summary.textContent?.replace(/\s+/g, " ").trim() ?? "";
    }
    const link = card.getAttribute("mu")?.trim();
    if (!link || !/^https?:\/\//i.test(link)) continue;
    let siteName: string;
    try { siteName = new URL(link).hostname; } catch { continue; }
    if (title.length <= 10_000 && snippet.length <= 100_000) rows.push({title, url:link, snippet, siteName});
  }

  // 只排除匹配本次查询的标题和搜索框、确认过的标题/摘要。叠加的校验层仍须被检测。
  const title = document.title.trim();
  if (title !== input.query + "_百度搜索" && input.hints.some(h => title.toLowerCase().includes(h))) return blocked;
  if (document.body) {
    const walker = document.createTreeWalker(document.body, 4 /* SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue?.trim();
      const lower = text?.toLowerCase();
      if (!lower || !input.hints.some(h => lower.includes(h))) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest(hidden)) continue;
      if (parent.checkVisibility && !parent.checkVisibility({checkVisibilityCSS:true})) continue;
      if (parent.matches("textarea#chat-textarea") && text === input.query) continue;
      if (parent.closest('dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],form,button')) return blocked;
      let field: Element | null = parent;
      while (field && !fields.has(field)) field = field.parentElement;
      if (!field) return blocked;
    }
  }
  return {url, blocked: false, rows};
}
