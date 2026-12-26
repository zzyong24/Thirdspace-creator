"use client";

import * as React from "react";

// 只有侧栏会立即显示进度，并负责慢读和重试。并行弹层位于此范围之外。
export const OpeningAssetsFromSidebar = React.createContext(false);
export const PrimaryNavigation = React.createContext<{
  begin: (openingAssets: boolean) => void;
  clear: () => void;
  capture: () => () => boolean;
} | null>(null);

const untracked = () => () => true;

/** 写入开始时捕获。用户后来已点击侧栏，即使还停在原页也只保留回执。 */
export function useNavigationCheckpoint() {
  return React.useContext(PrimaryNavigation)?.capture ?? untracked;
}

export function PrimaryNavigationProvider({ children }: { children: React.ReactNode }) {
  const [opening, setOpening] = React.useState(false);
  const revision = React.useRef(0);
  const navigation = React.useMemo(() => ({
    begin(openingAssets: boolean) {
      revision.current++;
      setOpening(openingAssets);
    },
    // 清理反馈不能恢复旧写请求的自动跳转，用户手动重试时会重新捕获。
    clear() { setOpening(false); },
    capture() {
      const started = revision.current;
      return () => revision.current === started;
    },
  }), []);
  return (
    <PrimaryNavigation.Provider value={navigation}>
      <OpeningAssetsFromSidebar.Provider value={opening}>
        {children}
      </OpeningAssetsFromSidebar.Provider>
    </PrimaryNavigation.Provider>
  );
}
