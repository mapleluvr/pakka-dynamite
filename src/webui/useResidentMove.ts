import {
  useCallback, useRef, useState,
  type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent,
} from "react";

type Point = { x: number; y: number };
type Drag = {
  pointer: number;
  started: number;
  start: Point;
  origin: Point;
  previous: Point | null;
  moved: boolean;
};

const hint = "拖动可移动，方向键微调，Home 归位";

/** The host owns the inspector. Only move the ambient button in this view. */
export function useResidentMove(open: () => void) {
  const [position, setPosition] = useState<Point | null>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);

  // A resident can stay mounted while its button disappears on navigation.
  const ref = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    // A compatibility click can land on the newly opened panel, outside this
    // button. Cancel it at its source; React's delegated touch listener is passive.
    const finish = (event: TouchEvent) => {
      if (suppressClick.current && event.cancelable) event.preventDefault();
    };
    node.addEventListener("touchend", finish, { passive: false });
    return () => {
      node.removeEventListener("touchend", finish);
      drag.current = null;
    };
  }, []);

  function move(e: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointer !== e.pointerId) return;
    const dx = e.clientX - active.start.x;
    const dy = e.clientY - active.start.y;
    if (!active.moved && Math.hypot(dx, dy) < 5) return;
    active.moved = true;
    setPosition({ x: active.origin.x + dx, y: active.origin.y + dy });
  }

  function cancel(pointer: number) {
    if (drag.current?.pointer !== pointer) return;
    setPosition(drag.current.previous);
    drag.current = null;
    suppressClick.current = true;
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (drag.current) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel(drag.current.pointer);
      }
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const { x, y } = e.currentTarget.getBoundingClientRect();
    switch (e.key) {
      case "Home": setPosition(null); break;
      case "ArrowLeft": setPosition({ x: x - 16, y }); break;
      case "ArrowRight": setPosition({ x: x + 16, y }); break;
      case "ArrowUp": setPosition({ x, y: y - 16 }); break;
      case "ArrowDown": setPosition({ x, y: y + 16 }); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  return {
    style: position ? ({
      "--dyn-x": `${position.x}px`,
      "--dyn-y": `${position.y}px`,
    } as CSSProperties) : undefined,
    button: {
      ref,
      title: hint,
      "aria-description": hint,
      onKeyDown,
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (!e.isPrimary && drag.current) cancel(drag.current.pointer);
        if (!e.isPrimary || e.button !== 0 || drag.current) return;
        suppressClick.current = false;
        const button = e.currentTarget;
        const { x, y } = button.getBoundingClientRect();
        button.setPointerCapture(e.pointerId);
        drag.current = {
          pointer: e.pointerId,
          started: e.timeStamp,
          start: { x: e.clientX, y: e.clientY },
          origin: { x, y },
          previous: position,
          moved: false,
        };
      },
      onPointerMove: move,
      onPointerUp(e: PointerEvent<HTMLButtonElement>) {
        if (drag.current?.pointer !== e.pointerId) return;
        move(e);
        // WebView2 can omit the first compatibility click after a touch drag.
        // Handle a short tap once on release, leaving long presses to the host.
        const tap = e.pointerType === "touch" && !drag.current.moved &&
          e.timeStamp - drag.current.started < 500;
        suppressClick.current = drag.current.moved || tap;
        drag.current = null;
        if (tap) open();
      },
      onPointerCancel: (e: PointerEvent) => cancel(e.pointerId),
      onLostPointerCapture: (e: PointerEvent) => cancel(e.pointerId),
      onClick(e: MouseEvent<HTMLButtonElement>) {
        // Captured pointers can synthesize a click even after a long drag.
        if (e.detail > 0 && suppressClick.current) return;
        open();
      },
    },
  };
}
