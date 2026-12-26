"use client";
import { Search } from "lucide-react";

// 以地址栏保存已提交的筛选条件。后端在授权全集筛选名称、描述和标签后才切页。

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {buildAssetsHref,type GalleryScope} from "./assets-gallery";
import type { AssetType } from "@/types/domain";

// 保留真实链接供复制和在新标签页打开。普通点击当前类型时保持手选素材及页码。
export function CurrentAssetTypeLink(props: React.ComponentPropsWithoutRef<typeof Link>) {
  return (
    <Link
      {...props}
      onClick={(event) => {
        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          event.preventDefault();
        }
      }}
    />
  );
}

export function AssetsToolbarSearch({
  query,
  activeType,
  scope,pageSize,
}: {
  readonly scope?:GalleryScope;
  readonly pageSize?:number;
  readonly query: string;
  readonly activeType: AssetType | null;
}) {
  const router = useRouter();
  const [value, setValue] = React.useState(query);
  const pending = React.useRef<{ target: string; value: string } | null>(null);
  const lastQuery = React.useRef(query);

  // 每次列表导航落地后，在途操作已完成或被取代。只切换类型或目录时保留输入。
  React.useEffect(() => {
    const submitted = pending.current;
    pending.current = null;
    if (lastQuery.current === query) return;
    lastQuery.current = query;
    // 搜索返回时保留后续输入。前进、后退等其他导航按地址栏恢复。
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 按外部 URL 同步已提交的筛选
    setValue(current => submitted?.target === query && current !== submitted.value ? current : query);
  }, [query, activeType, scope, pageSize]);

  const navigate = React.useCallback(
    (next: string) => {
      const target = next.trim();
      pending.current = target === query ? null : { target, value: next };
      router.push(buildAssetsHref({
        activeType, query:next, pageSize,
        scope:scope ? {...scope,returnPage:1,returnItem:undefined} : undefined,
      }));
    },
    [router, activeType, scope, pageSize, query],
  );

  return (
    <form
      data-slot="assets-search-form"
      onSubmit={(e) => {
        e.preventDefault();
        navigate(value);
      }}
      className="flex h-8 w-72 items-center gap-2 rounded-control border border-border bg-surface px-2.5 text-sm"
    >
      <label className="sr-only" htmlFor="assets-search">
        搜索素材
      </label>
      <span aria-hidden="true" className="text-muted-foreground text-xs">
        <Search className="size-4" aria-hidden="true" />
      </span>
      <input
        id="assets-search"
        type="search"
        placeholder="搜索素材名称、标签、描述..."
        data-slot="assets-search-input"
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          setValue(next);
          // 尚未返回的第一次检索也能被清空，已提交的清空不重复发起。
          if (!next && (pending.current?.target ?? query)) navigate("");
        }}
        className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
      />
    </form>
  );
}
