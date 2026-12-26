"use client";

import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { OpeningAssetsFromSidebar } from "@/components/shell/primary-navigation-boundary";
import NavigationLoading from "./navigation-loading";

export default function NavigationTemplate({ children }: { children: React.ReactNode }) {
  const fromSidebar = React.useContext(OpeningAssetsFromSidebar);
  const pathname = usePathname();
  const search = useSearchParams();
  // Next 在一级段切换时重新挂载模板。只在进入时选定边界，完成、慢提示和筛选不会重挂内容。
  const [keepPreviousPage] = React.useState(fromSidebar && pathname === "/assets" && !search?.size);
  if (keepPreviousPage) return children;
  return <React.Suspense fallback={<NavigationLoading />}>{children}</React.Suspense>;
}
