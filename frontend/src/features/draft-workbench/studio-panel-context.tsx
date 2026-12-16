"use client";

import * as React from "react";

export type StudioPanel = "topic" | "materials" | "review" | "publish";

/**
 * 白纸创作台的工具面板互斥展开，收起的面板以 `hidden` 挂载。面板里的动作要定位另一个面板
 * 中的元素时，必须先展开目标面板，否则滚动和聚焦都落在不可见元素上，按钮看起来没反应。
 */
const StudioPanelContext = React.createContext<((panel: StudioPanel) => void) | null>(null);

export const StudioPanelProvider = StudioPanelContext.Provider;

/** 创作台外（旧布局、单独渲染的组件）返回 null，调用方按原逻辑直接定位。 */
export function useOpenStudioPanel() {
  return React.useContext(StudioPanelContext);
}
