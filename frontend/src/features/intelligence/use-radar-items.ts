"use client";

import * as React from "react";
import { readRadarView, saveRadarView, type RadarViewPreferences } from "./radar-view-preferences";
import type {
  RadarApi,
  RadarItemDetail,
  RadarItemPage,
  RadarItemRow,
  RadarScope,
  RadarWorkspace,
} from "./intelligence-workbench-types";

type View = Omit<RadarViewPreferences, "sourceQuery">;

const PAGE_SIZE = 100;
const initialView: View = {
  query: "",
  sort: "published_desc",
  topicState: null,
  transcriptState: null,
  sourceId: null,
  collectionId: null,
};

function listInput(scope: RadarScope, view: View, page: number): Parameters<RadarApi["listItems"]>[0] {
  const { query, sort, topicState, transcriptState, sourceId, collectionId } = view;
  return {
    ...scope,
    page,
    pageSize: PAGE_SIZE,
    sort,
    ...(query.trim() ? { query: query.trim() } : {}),
    ...(collectionId ? { collectionId } : {}),
    ...(sourceId ? { sourceId } : {}),
    ...(transcriptState ? { transcriptState } : {}),
    ...(topicState ? { topicState } : {}),
  };
}

function isUnfiltered(view: View) {
  return (
    !view.query.trim() &&
    !view.collectionId &&
    !view.sourceId &&
    !view.topicState &&
    !view.transcriptState
  );
}

// 两页之间排名或总数可能变化。普通翻页和删除后的读回都不跨越无法补齐的缺口。
function nextRows(result: RadarItemPage, page: number, total: number, seen: Set<string>) {
  if (result.page !== page || result.total !== total) return null;
  const additions = result.items.filter(({ item }) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  const incomplete = result.hasMore
    ? seen.size >= total || additions.length !== result.items.length
    : seen.size !== total;
  return !additions.length || incomplete ? null : additions;
}

// 转写先在当前窗口排队，再由已有轮询交付。旧默认页不能撤销排队或抹掉刚取得的结果。
function refreshRows(items: RadarItemRow[], previous: RadarItemRow[], visible: RadarItemRow[]) {
  if (visible === previous || !visible.length || !items.length) return items;
  const local = new Map(visible.slice(0, PAGE_SIZE).map(row => [row.item.id, row]));
  const prior = new Map(previous.map(row => [row.item.id, row]));
  return items.map(row => {
    const current = local.get(row.item.id);
    const before = prior.get(row.item.id);
    if (!current || !before || current.transcriptState === row.transcriptState ||
        row.transcriptState !== before.transcriptState) return row;
    return {
      ...row,
      transcriptState: current.transcriptState,
      progressState: row.progressState === before.progressState ? current.progressState : row.progressState,
    };
  });
}

function refreshDetail(incoming: RadarItemDetail | null, previous: RadarItemDetail | null, local: RadarItemDetail | null) {
  if (!incoming || !previous || !local || previous === local ||
      incoming.item.id !== previous.item.id || incoming.item.id !== local.item.id) return incoming;
  const sameProgress = (tasks: RadarItemDetail["transforms"]) => tasks.length === previous.transforms.length &&
    tasks.every((task, index) => {
      const prior = previous.transforms[index];
      return prior && prior.id === task.id && prior.status === task.status &&
        prior.executionTaskId === task.executionTaskId && prior.taskStatus === task.taskStatus;
    });
  return {
    ...incoming,
    transcript: incoming.transcript.status === previous.transcript.status && local.transcript.status !== previous.transcript.status
      ? local.transcript : incoming.transcript,
    transforms: sameProgress(incoming.transforms) && !sameProgress(local.transforms) ? local.transforms : incoming.transforms,
  };
}

/** 组件按账号组挂载。每次输入或选择立即替换整份条件，只有最后一次选择能提交列表。 */
export function useRadarItems({
  api,
  scope,
  workspace,
  sourcesOnly,
  items,
  initialTotal,
  initialDetail,
  setNotice,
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
  const incoming = { items, initialTotal, initialDetail };
  const latestServerPage = React.useRef(incoming);
  const handledServerPage = React.useRef(incoming);
  const [itemsLoading, setItemsLoading] = React.useState(false);
  const [needsReload, setNeedsReload] = React.useState(false);
  const [detail, setDetail] = React.useState(initialDetail);
  const [selecting, setSelecting] = React.useState(false);
  // 只在接纳选择时更新。相同作品的逐字稿、列表或进度刷新不能代替手动读取。
  const [acceptedRead, setAcceptedRead] = React.useState(0);
  const activeDetailItemId = React.useRef(initialDetail?.item.id ?? null);
  const detailRead = React.useRef(0);
  const pendingItemId = React.useRef<string | null>(null);
  const intent = React.useRef(initialView);
  const committed = React.useRef(initialView);
  const searchTimer = React.useRef<number | null>(null);
  const currentPage = React.useRef(1);
  const loadingMore = React.useRef<object | null>(null);
  const mounted = React.useRef(false);
  const latestRows = React.useRef(scopedItems);
  const latestDetail = React.useRef(detail);
  const afterRemoval = React.useRef<{
    wanted: string | null;
    selected: string | null;
    page: number;
  } | null>(null);
  React.useLayoutEffect(() => {
    latestRows.current = scopedItems;
  }, [scopedItems]);
  React.useLayoutEffect(() => {
    latestDetail.current = detail;
  }, [detail]);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 同组刷新只带默认排序第一页。筛选、来源和手动选中仍以页面的最新操作为准。
  const acceptServerPage = React.useEffectEvent(() => {
    const latest = latestServerPage.current;
    if (latest.items !== items || latest.initialTotal !== initialTotal || latest.initialDetail !== initialDetail) {
      latestServerPage.current = incoming;
      if (!sourcesOnly && latest.initialTotal !== initialTotal) setAllItemsTotal(initialTotal);
    }
    // 筛选尚未提交时只记最新快照。失败恢复原视图后，用上次已处理的首屏判重。
    const current = committed.current;
    if (intent.current !== current && !afterRemoval.current) return;
    const previous = handledServerPage.current;
    if (previous === latestServerPage.current) return;
    handledServerPage.current = latestServerPage.current;
    if (sourcesOnly || afterRemoval.current) return;
    const emptied = previous.initialTotal > 0 && initialTotal === 0;
    if (!emptied && (!isUnfiltered(current) || current.sort !== initialView.sort)) return;

    // 不把刷新前后不同顺序的页拼接。已看过的后页保留到用户确认重读，完整快照可直接替换。
    const shifted = scopedTotal !== initialTotal || previous.items.length !== items.length ||
      items.some(({ item }, index) => scopedItems[index]?.item.id !== item.id);
    // 来源移除、导入等已通过列表接口核对。迟到的相同服务端首屏不能撤销本窗口更新。
    if (shifted && previous.initialTotal === initialTotal && previous.items.length === items.length &&
        items.every(({ item }, index) => previous.items[index]?.item.id === item.id)) return;
    if (shifted && loadingMore.current) {
      loadingMore.current = null;
      setItemsLoading(false);
    }
    const hasTail = currentPage.current > 1 && items.length < initialTotal;
    if (hasTail && shifted) {
      setNeedsReload(true);
      return;
    }
    const refreshed = refreshRows(items, previous.items, scopedItems);
    const rows = hasTail ? [...refreshed, ...scopedItems.slice(items.length)] : refreshed;
    if (!hasTail) currentPage.current = 1;
    if (shifted || items.length === initialTotal) setNeedsReload(false);
    setScopedItems(rows);
    setScopedTotal(initialTotal);
    setAllItemsTotal(initialTotal);

    // 列表外显式打开的详情并不必然位于默认页。只有曾位于列表中的作品才据此作废。
    const removed = (id: string) => scopedItems.some(row => row.item.id === id) && !rows.some(row => row.item.id === id);
    const selected = activeDetailItemId.current;
    const keepSelection = selected && !removed(selected) && selected !== initialDetail?.item.id;
    const nextDetail = keepSelection ? null : refreshDetail(initialDetail, previous.initialDetail, detail);
    // 仅新接纳的同一作品完成稿可以结清旧读取。重放原稿或仍在转写时，继续等待手动读取。
    const pending = pendingItemId.current;
    const completedSelection =
      nextDetail &&
      nextDetail.item.id === pending &&
      nextDetail.transcript.status === "done" &&
      (!detail ||
        detail.item.id !== nextDetail.item.id ||
        detail.transcript.status !== "done" ||
        detail.transcript.text !== nextDetail.transcript.text);
    if (pending && (removed(pending) || completedSelection)) {
      ++detailRead.current;
      if (completedSelection) setAcceptedRead(detailRead.current);
      pendingItemId.current = null;
      setSelecting(false);
    }
    if (keepSelection) {
      const row = rows.find(row => row.item.id === selected);
      if (row && detail?.item.id === selected) setDetail({ ...detail, item: row.item });
      return;
    }
    activeDetailItemId.current = nextDetail?.item.id ?? null;
    setDetail(nextDetail);
  });
  React.useLayoutEffect(() => {
    acceptServerPage();
  }, [items, initialTotal, initialDetail, view]);

  function cancelDelay() {
    if (searchTimer.current !== null) {
      window.clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }
  }

  const readDetail = React.useCallback(
    async (itemId: string, automatic = false) => {
      const token = ++detailRead.current;
      pendingItemId.current = itemId;
      setSelecting(true);
      if (!automatic) setNotice(null);
      try {
        const result = await api.getItem(itemId);
        if (token !== detailRead.current) return;
        if (result.item.id !== itemId) throw Error("作品详情与选择不符");
        activeDetailItemId.current = itemId;
        setAcceptedRead(token);
        setDetail(result);
      } catch {
        if (token !== detailRead.current) return;
        setNotice(
          automatic
            ? "列表已更新，但第一条作品详情读取失败，请重新选择。"
            : "作品详情读取失败，请稍后重试。",
        );
      } finally {
        if (token === detailRead.current) {
          pendingItemId.current = null;
          setSelecting(false);
        }
      }
    },
    [api, setNotice],
  );

  const applyItemView = React.useCallback(
    (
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
      loadingMore.current = null;
      setItemsLoading(true);
      if (options.discardRemoved) {
        // 删除回执只说明移除的数量。列表和详情都要重新核对，不能靠前端猜测共享关系。
        const selected = activeDetailItemId.current;
        const index = latestRows.current.findIndex(({ item }) => item.id === (wanted ?? selected));
        const page = Math.min(currentPage.current, Math.max(1, Math.floor(index / PAGE_SIZE) + 1));
        afterRemoval.current ??= { wanted, selected, page };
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
          let result = await api.listItems(listInput(scope, next, 1));
          if (intent.current !== next) return;
          const prior = afterRemoval.current;
          const preferred = prior?.wanted ?? prior?.selected;
          // 仅为恢复原选择补齐已经看过的页。新筛选从第一页开始，旧请求每页都核对最新条件。
          if (
            preferred &&
            prior &&
            prior.page > 1 &&
            (options.discardRemoved || !Object.keys(patch).length)
          ) {
            const rows = result.items.slice();
            const seen = new Set(rows.map(({ item }) => item.id));
            for (let page = 2; page <= prior.page && result.hasMore && !seen.has(preferred); page++) {
              const following = await api.listItems(listInput(scope, next, page));
              if (intent.current !== next) return;
              const additions = nextRows(following, page, result.total, seen);
              if (!additions) throw Error("来源移除后列表已再次变化");
              rows.push(...additions);
              result = { ...following, items: rows };
            }
          }
          const sameScope =
            next.collectionId === committed.current.collectionId &&
            next.sourceId === committed.current.sourceId;
          // 列表读回已确认新条件或本地写入，不重放等待期间收到的默认页。
          handledServerPage.current = latestServerPage.current;
          committed.current = next;
          currentPage.current = result.page;
          setNeedsReload(false);
          setScopedItems(result.items);
          setScopedTotal(result.total);
          if (isUnfiltered(next)) setAllItemsTotal(result.total);
          setItemsLoading(false);

          afterRemoval.current = null;
          const choseDuringLoad = detailRead.current !== initialSelection;
          const pending = pendingItemId.current;
          const selected = activeDetailItemId.current;
          const contains = (id: string | null) =>
            !!id && result.items.some(({ item }) => item.id === id);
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
          const retained = sameScope
            ? [wanted, selected, prior?.wanted ?? null, prior?.selected ?? null].find(contains)
            : null;
          const target =
            choseDuringLoad && contains(selected)
              ? selected
              : (options.focus ?? retained ?? result.items[0]?.item.id);
          if (target && selected === target) {
            if (options.focus && !choseDuringLoad) setAcceptedRead(initialSelection);
            return;
          }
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
          if (afterRemoval.current) {
            setNeedsReload(true);
            setNotice("来源已移除，列表读取失败，请重新加载列表。");
          } else {
            setNotice("筛选失败，已保留原结果，请稍后重试。");
          }
        }
      }

      if (options.delay) searchTimer.current = window.setTimeout(() => void read(), 250);
      else void read();
    },
    [api, readDetail, scope, setNotice, sourcesOnly],
  );

  const loadMoreItems = React.useCallback(async () => {
    const current = committed.current;
    if (
      intent.current !== current ||
      loadingMore.current ||
      needsReload ||
      scopedItems.length >= scopedTotal
    )
      return;
    const request = {};
    loadingMore.current = request;
    setItemsLoading(true);
    setNotice(null);
    try {
      const result = await api.listItems(listInput(scope, current, currentPage.current + 1));
      if (intent.current !== current || loadingMore.current !== request) return;
      const seen = new Set(scopedItems.map(({ item }) => item.id));
      const additions = nextRows(result, currentPage.current + 1, scopedTotal, seen);
      if (!additions) {
        setNeedsReload(true);
        return;
      }
      setScopedItems((previous) => [...previous, ...additions]);
      currentPage.current = result.page;
      setScopedTotal(result.total);
      if (isUnfiltered(current)) setAllItemsTotal(result.total);
    } catch {
      if (intent.current === current && loadingMore.current === request) setNotice("后续内容读取失败，已保留当前结果，请稍后继续加载。");
    } finally {
      if (intent.current === current && loadingMore.current === request) {
        loadingMore.current = null;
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
    if (saved)
      queueMicrotask(() => {
        if (disposed || intent.current !== initial || lastSourceQuery.current) return;
        const { sourceQuery: term, ...filters } = saved;
        setSourceQuery(term);
        const restored = {
          ...filters,
          collectionId: workspace.collections.some((row) => row.id === saved.collectionId)
            ? saved.collectionId
            : null,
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
    if (intent.current !== view || (view === initialView && sourceQuery === lastSourceQuery.current))
      return;
    lastSourceQuery.current = sourceQuery;
    saveRadarView(scope, { ...view, sourceQuery });
  }, [scope, view, sourceQuery]);

  // 请求发出后可能再次选择相同 ID。回执仍可更新原作品的列表行，不能改写新选择的详情。
  function trackDetailSelection(itemId: string) {
    const token = detailRead.current;
    return () => ({
      current: mounted.current && token === detailRead.current && activeDetailItemId.current === itemId,
      detail: latestDetail.current?.item.id === itemId ? latestDetail.current : null,
    });
  }

  function selectItemScope(collectionId: string | null, sourceId: string | null, focus?: string) {
    applyItemView({ collectionId, sourceId }, { focus });
  }
  const sourceRemoved = React.useCallback(
    (sourceId: string) => {
      // 切组会重挂整个工作区。旧组迟到的回执也不能要求新组刷新页面。
      if (!mounted.current) return false;
      const selected = intent.current.sourceId === sourceId;
      // 明确选了别的来源且可见作品都只属于它时，删除不会改变当前列表或证据。
      const unrelated =
        !selected &&
        intent.current.sourceId &&
        intent.current === committed.current &&
        !loadingMore.current &&
        !afterRemoval.current &&
        latestRows.current.every((row) => row.sourceCount === 1) &&
        (!activeDetailItemId.current ||
          latestRows.current.some((row) => row.item.id === activeDetailItemId.current));
      if (!unrelated && (!sourcesOnly || selected)) {
        applyItemView(selected ? { sourceId: null } : {}, { discardRemoved: true });
      }
      return true;
    },
    [applyItemView, sourcesOnly],
  );
  return {
    view,
    sourceQuery,
    setSourceQuery,
    scopedItems,
    setScopedItems,
    scopedTotal,
    allItemsTotal,
    detail,
    setDetail,
    activeDetailItemId,
    detailSelection: selecting ? null : acceptedRead,
    selecting,
    itemsLoading,
    needsReload,
    applyItemView,
    loadMoreItems,
    selectItemScope,
    trackDetailSelection,
    sourceRemoved,
    readDetail,
  };
}
