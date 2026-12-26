"use client";
import { Search } from "lucide-react";

// 以地址栏保存已提交的筛选条件。后端在授权全集筛选名称、描述和标签后才切页。

import * as React from "react";
import { useRouter } from "next/navigation";

import {buildAssetsHref,type GalleryScope} from "./assets-gallery";
import type { AssetType } from "@/types/domain";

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

  // Keep the input in sync if the URL-driven query changes underneath us
  // (e.g. a type-filter navigation that preserves `q`).
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- URL 是输入框的外部真相源，导航后需同步受控值
    setValue(query);
  }, [query]);

  const navigate = React.useCallback(
    (next: string) => {
      router.push(buildAssetsHref({
        activeType, query:next, pageSize,
        scope:scope ? {...scope,returnPage:1,returnItem:undefined} : undefined,
      }));
    },
    [router, activeType,scope,pageSize],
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
          // A cleared search box restores the unfiltered list immediately.
          if (next.length === 0 && query.length > 0) navigate("");
        }}
        className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
      />
    </form>
  );
}
