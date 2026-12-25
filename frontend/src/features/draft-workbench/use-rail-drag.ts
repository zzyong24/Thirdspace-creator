"use client";

import { useEffect, useRef, type PointerEvent } from "react";
import { layoutScale, draggedRailWidth } from "@/lib/layout-scale";

// 起点取实际栏宽，不能把手柄和两侧的间距算入。拖动期间不重复读布局。
export function useRailDrag(
  width: number,
  constrain: (width: number) => number,
  onChange: (width: number) => void,
  persist: (width: number) => void,
  enabled: boolean,
) {
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    scale: number;
    currentWidth: number;
    restoreSelection: () => void;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    return () => {
      drag.current?.restoreSelection();
      drag.current = null;
    };
  }, [enabled]);

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (!enabled || drag.current || event.button > 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    const style = target.ownerDocument.body.style;
    const previousSelection = style.userSelect;
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: width,
      scale: layoutScale(target.parentElement ?? target),
      currentWidth: width,
      restoreSelection: () => {
        style.userSelect = previousSelection;
      },
    };
    target.setPointerCapture?.(event.pointerId);
    style.userSelect = "none";
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointerId) return;
    const next = constrain(draggedRailWidth(active, event.clientX));
    if (next === active.currentWidth) return;
    active.currentWidth = next;
    onChange(next);
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointerId) return;
    drag.current = null;
    active.restoreSelection();
    // 放开指针时浏览器自动解除捕获。没有位移时保留原本的宽屏偏好。
    if (active.currentWidth !== active.startWidth) persist(active.currentWidth);
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: finish,
    onPointerCancel: finish,
    onLostPointerCapture: finish,
  };
}
