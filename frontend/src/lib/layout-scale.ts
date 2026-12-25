// 稿面和阶段工作台共用切换条件。高度不足时，独立浮层比同屏分栏多出上下操作区。
export const PROJECT_RAIL_COMPACT = "(max-width: 1279px), (max-height: 640px)";

/**
 * 指针事件和 DOMRect 都是视口像素。行列宽、存储偏好使用元素本地的布局
 * 像素。只在坐标跨过这个边界时转换，浏览器已经处理了设备像素比。
 */
export function layoutScale(element: Element): number {
  const effective = element.currentCSSZoom;
  if (Number.isFinite(effective) && effective > 0) return effective;
  // 旧 WebKit 尚无 currentCSSZoom。参与分栏拖拽的元素都在主界面下。
  const doc = element.ownerDocument;
  const zoom = Number(doc.defaultView?.getComputedStyle(doc.body).zoom);
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

export function layoutWidth(element: Element): number {
  return element.getBoundingClientRect().width / layoutScale(element);
}

export function draggedRailWidth(
  start: { startWidth: number; startX: number; scale: number },
  clientX: number,
): number {
  return start.startWidth + (start.startX - clientX) / start.scale;
}
