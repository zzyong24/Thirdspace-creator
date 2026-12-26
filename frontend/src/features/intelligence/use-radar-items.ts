"use client";

import * as React from "react";
import { readRadarView, saveRadarView, type RadarViewPreferences } from "./radar-view-preferences";
import type { RadarApi, RadarItemDetail, RadarItemRow, RadarScope, RadarWorkspace } from "./intelligence-workbench-types";

type View = Omit<RadarViewPreferences, "sourceQuery">;

const initialView: View = {
  query: "", sort: "published_desc", topicState: null, transcriptState: null,
  sourceId: null, collectionId: null,
};

function listInput(scope: RadarScope, view: View, page: number): Parameters<RadarApi["listItems"]>[0] {
  const { query, sort, topicState, transcriptState, sourceId, collectionId } = view;
  return {
    ...scope, page, pageSize: 100, sort,
    ...(query.trim() ? { query: query.trim() } : {}),
    ...(collectionId ? { collectionId } : {}),
    ...(sourceId ? { sourceId } : {}),
    ...(transcriptState ? { transcriptState } : {}),
    ...(topicState ? { topicState } : {}),
  };
}

function isUnfiltered(view: View) {
  return !view.query.trim() && !view.collectionId && !view.sourceId && !view.topicState && !view.transcriptState;
}

/** 组件按账号组挂载。每次输入或选择立即替换整份条件，只有最后一次选择能提交列表。 */
export function useRadarItems({
  api, scope, workspace, sourcesOnly, items, initialTotal, initialDetail, setNotice,
}: {
  api: RadarApi;
  scope: RadarScope;
  workspace: RadarWorkspace;
  sourcesOnly: boolean;
  items: RadarItemRow[];
  initialTotal: number;
  initialDetail: RadarItemDetail | null;
  setNotice: (message: string | null) => void;
}) {
  const [view, setView] = React.useState(initialView);
  const [sourceQuery, setSourceQuery] = React.useState("");
  const lastSourceQuery = React.useRef("");
  const [scopedItems, setScopedItems] = React.useState(items);
  const [scopedTotal, setScopedTotal] = React.useState(initialTotal);
  const [allItemsTotal, setAllItemsTotal] = React.useState(initialTotal);
  const [itemsLoading, setItemsLoading] = React.useState(false);
  const [needsReload, setNeedsReload] = React.useState(false);
  const [detail, setDetail] = React.useState(initialDetail);
  const [selecting, setSelecting] = React.useState(false);
  const activeDetailItemId = React.useRef(initialDetail?.item.id ?? null);
  const detailRead = React.useRef(0);
  const pendingItemId = React.useRef<string | null>(null);
  const intent = React.useRef(initialView);
  const committed = React.useRef(initialView);
  const searchTimer = React.useRef<number | null>(null);
  const currentPage = React.useRef(1);
  const loadingMore = React.useRef(false);

  function cancelDelay() {
    if (searchTimer.current !== null) {
      window.clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }
  }

  const readDetail = React.useCallback(async (itemId: string, automatic = false) => {
    const token = ++detailRead.current;
    pendingItemId.current = itemId;
    setSelecting(true);
    if (!automatic) setNotice(null);
    try {
      const result = await api.getItem(itemId);
      if (token !== detailRead.current) return;
      activeDetailItemId.current = itemId;
      setDetail(result);
    } catch {
      if (token !== detailRead.current) return;
      setNotice(automatic ? "列表已更新，但第一条作品详情读取失败，请重新选择。" : "作品详情读取失败，请稍后重试。");
    } finally {
      if (token === detailRead.current) {
        pendingItemId.current = null;
        setSelecting(false);
      }
    }
  }, [api, setNotice]);

  const applyItemView = React.useCallback((
    patch: Partial<View>,
    options: { delay?: boolean; focus?: string; discardRemoved?: boolean } = {},
  ) => {
    const next = { ...intent.current, ...patch };
    cancelDelay();
    intent.current = next;
    setView(next);
    setNotice(null);
    if (sourcesOnly) return;

    // 比较对象身份可区分同条件 A → B → A。输入时即失效，不能等防抖计时结束。
    const wanted = pendingItemId.current;
    const initialSelection = ++detailRead.current;
    pendingItemId.current = null;
    setSelecting(false);
    loadingMore.current = false;
    setItemsLoading(true);
    if (options.discardRemoved) {
      committed.current = next;
      setNeedsReload(false);
      setScopedItems([]);
      setScopedTotal(0);
      activeDetailItemId.current = null;
      setDetail(null);
    }

    async function read() {
      if (intent.current !== next) return;
      searchTimer.current = null;
      try {
        const result = await api.listItems(listInput(scope, next, 1));
        if (intent.current !== next) return;
        const sameScope = next.collectionId === committed.current.collectionId
          && next.sourceId === committed.current.sourceId;
        committed.current = next;
        currentPage.current = result.page;
        setNeedsReload(false);
        setScopedItems(result.items);
        setScopedTotal(result.total);
        if (isUnfiltered(next)) setAllItemsTotal(result.total);
        setItemsLoading(false);

        const choseDuringLoad = detailRead.current !== initialSelection;
        const pending = pendingItemId.current;
        const selected = activeDetailItemId.current;
        const contains = (id: string | null) => !!id && result.items.some(({ item }) => item.id === id);
        if (pending && contains(pending)) {
          if (!contains(selected)) {
            activeDetailItemId.current = null;
            setDetail(null);
          }
          return;
        }
        // 手动选择可能早于列表到达。新列表已不含该作品时，作废其迟到详情。
        if (pending) {
          ++detailRead.current;
          pendingItemId.current = null;
          setSelecting(false);
        }
        // 新选择优先。同一来源保留当前选择，切换来源默认回到第一条。
        const previous = contains(wanted) ? wanted : selected;
        const retained = sameScope && contains(previous) ? previous : null;
        const target = choseDuringLoad && contains(selected)
          ? selected
          : options.focus ?? retained ?? result.items[0]?.item.id;
        if (target && selected === target) return;
        activeDetailItemId.current = null;
        setDetail(null);
        if (target) void readDetail(target, !options.focus);
      } catch {
        if (intent.current !== next) return;
        const restored = { ...committed.current };
        intent.current = restored;
        committed.current = restored;
        setView(restored);
        setItemsLoading(false);
        setNotice(options.discardRemoved ? "来源已移除，列表读取失败，请刷新后重试。" : "筛选失败，已保留原结果，请稍后重试。");
      }
    }

    if (options.delay) searchTimer.current = window.setTimeout(() => void read(), 250);
    else void read();
  }, [api, readDetail, scope, setNotice, sourcesOnly]);

  const loadMoreItems = React.useCallback(async () => {
    const current = committed.current;
    if (intent.current !== current || loadingMore.current || needsReload || scopedItems.length >= scopedTotal) return;
    loadingMore.current = true;
    setItemsLoading(true);
    setNotice(null);
    try {
      const result = await api.listItems(listInput(scope, current, currentPage.current + 1));
      if (intent.current !== current) return;
      const seen = new Set(scopedItems.map(({ item }) => item.id));
      const additions = result.items.filter(({ item }) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
      // 两页之间排名或总数可能变化。无法补齐的缺口不能靠继续增加 offset 修复。
      const incomplete = result.hasMore
        ? seen.size >= result.total || additions.length !== result.items.length
        : seen.size !== result.total;
      if (result.page !== currentPage.current + 1 || result.total !== scopedTotal || !additions.length || incomplete) {
        setNeedsReload(true);
        return;
      }
      setScopedItems((previous) => [...previous, ...additions]);
      currentPage.current = result.page;
      setScopedTotal(result.total);
      if (isUnfiltered(current)) setAllItemsTotal(result.total);
    } catch {
      if (intent.current === current) setNotice("后续内容读取失败，已保留当前结果，请稍后继续加载。");
    } finally {
      if (intent.current === current) {
        loadingMore.current = false;
        setItemsLoading(false);
      }
    }
  }, [api, scope, scopedItems, scopedTotal, needsReload, setNotice]);

  function cancelPendingReads() {
    cancelDelay();
    ++detailRead.current;
    intent.current = { ...initialView };
  }

  React.useEffect(() => {
    const initial = committed.current;
    intent.current = initial;
    const saved = readRadarView(scope);
    let disposed = false;
    // 等当前挂载提交后再同步浏览器偏好。严格模式卸载重挂或已有新输入时，不重复发请求。
    if (saved) queueMicrotask(() => {
      if (disposed || intent.current !== initial || lastSourceQuery.current) return;
      const { sourceQuery: term, ...filters } = saved;
      setSourceQuery(term);
      const restored = {
        ...filters,
        collectionId: workspace.collections.some((row) => row.id === saved.collectionId) ? saved.collectionId : null,
        sourceId: workspace.sources.some((row) => row.id === saved.sourceId) ? saved.sourceId : null,
      };
      if (!isUnfiltered(restored) || restored.sort !== initialView.sort) applyItemView(restored);
    });
    return () => {
      disposed = true;
      cancelPendingReads();
    };
    // 每个账号组件首次进入恢复一次，工作区刷新不覆盖用户本次选择。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  React.useEffect(() => {
    if (intent.current !== view || (view === initialView && sourceQuery === lastSourceQuery.current)) return;
    lastSourceQuery.current = sourceQuery;
    saveRadarView(scope, { ...view, sourceQuery });
  }, [scope, view, sourceQuery]);

  function selectItemScope(collectionId: string | null, sourceId: string | null, focus?: string) {
    applyItemView({ collectionId, sourceId }, { focus });
  }
  const sourceRemoved = React.useCallback((sourceId: string) => {
    if (intent.current.sourceId === sourceId || committed.current.sourceId === sourceId) {
      applyItemView({ sourceId: intent.current.sourceId === sourceId ? null : intent.current.sourceId }, { discardRemoved: true });
    }
  }, [applyItemView]);
  return {
    view, sourceQuery, setSourceQuery, scopedItems, setScopedItems, scopedTotal, allItemsTotal,
    detail, setDetail, activeDetailItemId, selecting, itemsLoading, needsReload, applyItemView, loadMoreItems,
    selectItemScope, sourceRemoved, readDetail,
  };
}
