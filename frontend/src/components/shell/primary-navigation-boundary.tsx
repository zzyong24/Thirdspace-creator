"use client";

import * as React from "react";

// 只有侧栏会立即显示进度，并负责慢读和重试。并行弹层位于此范围之外。
export const OpeningAssetsFromSidebar = React.createContext(false);
export const SetOpeningAssetsFromSidebar = React.createContext<React.Dispatch<boolean> | null>(null);

export function PrimaryNavigationProvider({ children }: { children: React.ReactNode }) {
  const [opening, setOpening] = React.useState(false);
  return (
    <SetOpeningAssetsFromSidebar.Provider value={setOpening}>
      <OpeningAssetsFromSidebar.Provider value={opening}>
        {children}
      </OpeningAssetsFromSidebar.Provider>
    </SetOpeningAssetsFromSidebar.Provider>
  );
}
