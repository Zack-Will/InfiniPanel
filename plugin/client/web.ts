import { Platform } from "react-native";

/**
 * Web-only DOM & CSS helpers.
 * Every export is gated on `Platform.OS === "web"` and safely degrades on iOS/Android.
 */

interface WheelEventLike {
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  ctrlKey: boolean;
  metaKey: boolean;
  clientX: number;
  clientY: number;
  preventDefault(): void;
}

interface KeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
  preventDefault(): void;
}

interface DomElementLike {
  addEventListener?: (type: string, fn: (e: never) => void, opts?: unknown) => void;
  removeEventListener?: (type: string, fn: (e: never) => void) => void;
  getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
  setPointerCapture?: (pointerId: number) => void;
  releasePointerCapture?: (pointerId: number) => void;
}

function webGlobal(): {
  addEventListener?: (type: string, fn: (e: never) => void) => void;
  removeEventListener?: (type: string, fn: (e: never) => void) => void;
} | null {
  if (Platform.OS !== "web") return null;
  const g = globalThis as unknown as {
    window?: {
      addEventListener?: (type: string, fn: (e: never) => void) => void;
      removeEventListener?: (type: string, fn: (e: never) => void) => void;
    };
  };
  return g.window ?? null;
}

function isEditableTarget(target: KeyboardEventLike["target"]): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function attachWheelListener(
  node: unknown,
  handlers: {
    onPan(dx: number, dy: number): void;
    onZoom(factor: number, clientX: number, clientY: number): void;
  },
): () => void {
  if (Platform.OS !== "web") return () => {};
  const el = node as DomElementLike | null;
  if (!el?.addEventListener) return () => {};

  const onWheel = (e: WheelEventLike) => {
    e.preventDefault();
    const box = el.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    const lineScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 240 : 1;
    const dx = e.deltaX * lineScale;
    const dy = e.deltaY * lineScale;
    if (e.ctrlKey || e.metaKey) {
      // Smooth exponential zoom for both trackpad pinch and Ctrl/Cmd + scroll wheel.
      const clamped = Math.max(-120, Math.min(120, dy));
      handlers.onZoom(Math.exp(-clamped * 0.0085), e.clientX - box.left, e.clientY - box.top);
    } else {
      handlers.onPan(-dx, -dy);
    }
  };

  el.addEventListener("wheel", onWheel as (e: never) => void, { passive: false });
  return () => el.removeEventListener?.("wheel", onWheel as (e: never) => void);
}

export interface CanvasHotkeys {
  onUndo?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onFit?: () => void;
  onResetZoom?: () => void;
  onEscape?: () => void;
  onDelete?: () => void;
  onSearch?: () => void;
  onToggleOutline?: () => void;
}

export function attachCanvasHotkeys(handlers: CanvasHotkeys): () => void {
  const win = webGlobal();
  if (!win?.addEventListener) return () => {};

  const onKeyDown = (e: KeyboardEventLike) => {
    if (isEditableTarget(e.target)) {
      if (e.key === "Escape") handlers.onEscape?.();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      handlers.onUndo?.();
      return;
    }
    if (mod && (e.key === "=" || e.key === "+")) {
      e.preventDefault();
      handlers.onZoomIn?.();
      return;
    }
    if (mod && e.key === "-") {
      e.preventDefault();
      handlers.onZoomOut?.();
      return;
    }
    if (mod && e.key === "0") {
      e.preventDefault();
      handlers.onFit?.();
      return;
    }
    if (mod && e.key === "1") {
      e.preventDefault();
      handlers.onResetZoom?.();
      return;
    }
    if (!mod && !e.altKey) {
      if (e.key === "Escape") {
        handlers.onEscape?.();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        handlers.onDelete?.();
      } else if (e.key === "/") {
        e.preventDefault();
        handlers.onSearch?.();
      } else if (e.key === "+" || e.key === "=") {
        handlers.onZoomIn?.();
      } else if (e.key === "-") {
        handlers.onZoomOut?.();
      } else if (e.key === "0") {
        handlers.onFit?.();
      } else if (e.key.toLowerCase() === "o" && !e.repeat) {
        handlers.onToggleOutline?.();
      }
    }
  };

  win.addEventListener("keydown", onKeyDown as (e: never) => void);
  return () => win.removeEventListener?.("keydown", onKeyDown as (e: never) => void);
}

/**
 * Infinite Freeform dot-grid background style for Web.
 * Automatically steps grid spacing by powers of 2 at far zoom so dots never alias into noise.
 */
export function dotGridStyle(dotColor: string, view: { x: number; y: number; scale: number }): object | null {
  if (Platform.OS !== "web") return null;
  let worldStep = 24;
  while (worldStep * view.scale < 14) worldStep *= 2;
  const step = worldStep * view.scale;
  const radius = Math.max(0.85, Math.min(1.5, view.scale * 1.15));
  const offsetX = ((view.x % step) + step) % step;
  const offsetY = ((view.y % step) + step) % step;
  return {
    backgroundImage: `radial-gradient(circle, ${dotColor} ${radius.toFixed(2)}px, transparent ${(radius + 0.35).toFixed(2)}px)`,
    backgroundSize: `${step.toFixed(2)}px ${step.toFixed(2)}px`,
    backgroundPosition: `${offsetX.toFixed(2)}px ${offsetY.toFixed(2)}px`,
  };
}

export function webCursor(
  cursor: "grab" | "grabbing" | "pointer" | "default" | "crosshair" | "nwse-resize" | "ew-resize" | "col-resize",
  disableSelect = true,
): object | null {
  if (Platform.OS !== "web") return null;
  return disableSelect ? { cursor, userSelect: "none" } : { cursor };
}

export function webViewportWidth(): number {
  if (Platform.OS !== "web") return 1200;
  const g = globalThis as unknown as { window?: { innerWidth?: number } };
  return typeof g.window?.innerWidth === "number" && g.window.innerWidth > 0 ? g.window.innerWidth : 1200;
}

interface PointerEventLike {
  button?: number;
  pointerId?: number;
  clientX?: number;
  clientY?: number;
  pageX?: number;
  pageY?: number;
  preventDefault?: () => void;
  stopPropagation?: () => void;
  stopImmediatePropagation?: () => void;
}

export interface WebDragHandleOptions {
  cursor: "col-resize" | "ew-resize" | "nwse-resize";
  onStart?(): void;
  onMove(dx: number, dy: number): void;
  onEnd?(dx: number, dy: number): void;
  onHoverChange?(hovered: boolean): void;
  onDoubleClick?(): void;
}

/**
 * Attaches real DOM pointer/mouse drag + hover + double-click listeners directly onto a RN-Web View node.
 * Using `ref` + `addEventListener` avoids RN-Web's View prop filtering and tracks smoothly on `window`
 * even when the cursor flies fast outside a thin resize handle or across nested views.
 * Returns a no-op cleanup on iOS / Android.
 */
export function attachWebDragHandle(node: unknown, options: WebDragHandleOptions): () => void {
  if (Platform.OS !== "web") return () => {};
  const el = node as DomElementLike | null;
  if (!el?.addEventListener) return () => {};

  const g = globalThis as unknown as {
    PointerEvent?: unknown;
    window?: {
      addEventListener(type: string, fn: (e: never) => void): void;
      removeEventListener(type: string, fn: (e: never) => void): void;
    };
    document?: { body?: { style?: { cursor?: string; userSelect?: string } } };
  };
  const win = g.window;
  if (!win) return () => {};

  const usePointer = typeof g.PointerEvent !== "undefined";
  let activeCleanup: (() => void) | null = null;

  const stopBubble = (e: PointerEventLike) => {
    e.stopPropagation?.();
  };

  const onDown = (ev: PointerEventLike) => {
    if (typeof ev.button === "number" && ev.button !== 0) return;
    if (activeCleanup) return;

    const startX = ev.clientX ?? ev.pageX;
    const startY = ev.clientY ?? ev.pageY;
    if (typeof startX !== "number" || typeof startY !== "number") return;

    ev.preventDefault?.();
    ev.stopPropagation?.();
    ev.stopImmediatePropagation?.();

    const pointerId = ev.pointerId;
    if (usePointer && typeof pointerId === "number") {
      try {
        el.setPointerCapture?.(pointerId);
      } catch {
        // Ignore if capture is unsupported on this synthetic target.
      }
    }

    const bodyStyle = g.document?.body?.style;
    const prevCursor = bodyStyle?.cursor ?? "";
    const prevSelect = bodyStyle?.userSelect ?? "";
    if (bodyStyle) {
      bodyStyle.cursor = options.cursor;
      bodyStyle.userSelect = "none";
    }

    let lastDx = 0;
    let lastDy = 0;
    let finished = false;

    const readDelta = (moveEv: PointerEventLike) => {
      const x = moveEv.clientX ?? moveEv.pageX;
      const y = moveEv.clientY ?? moveEv.pageY;
      if (typeof x === "number" && typeof y === "number") {
        lastDx = x - startX;
        lastDy = y - startY;
      }
    };

    const onMove = (moveEv: PointerEventLike) => {
      if (usePointer && typeof pointerId === "number" && typeof moveEv.pointerId === "number" && moveEv.pointerId !== pointerId) {
        return;
      }
      readDelta(moveEv);
      options.onMove(lastDx, lastDy);
    };

    const detachActive = () => {
      if (usePointer) {
        win.removeEventListener("pointermove", onMove as (e: never) => void);
        win.removeEventListener("pointerup", onUp as (e: never) => void);
        win.removeEventListener("pointercancel", onUp as (e: never) => void);
      } else {
        win.removeEventListener("mousemove", onMove as (e: never) => void);
        win.removeEventListener("mouseup", onUp as (e: never) => void);
      }
      win.removeEventListener("blur", onUp as (e: never) => void);
      if (usePointer && typeof pointerId === "number") {
        try {
          el.releasePointerCapture?.(pointerId);
        } catch {
          // Ignore if already released.
        }
      }
      if (bodyStyle) {
        bodyStyle.cursor = prevCursor;
        bodyStyle.userSelect = prevSelect;
      }
      activeCleanup = null;
    };

    const onUp = (upEv?: PointerEventLike) => {
      if (finished) return;
      if (
        upEv &&
        usePointer &&
        typeof pointerId === "number" &&
        typeof upEv.pointerId === "number" &&
        upEv.pointerId !== pointerId
      ) {
        return;
      }
      finished = true;
      if (upEv) readDelta(upEv);
      detachActive();
      options.onEnd?.(lastDx, lastDy);
    };

    activeCleanup = () => {
      if (finished) return;
      finished = true;
      detachActive();
      options.onEnd?.(lastDx, lastDy);
    };

    options.onStart?.();

    if (usePointer) {
      win.addEventListener("pointermove", onMove as (e: never) => void);
      win.addEventListener("pointerup", onUp as (e: never) => void);
      win.addEventListener("pointercancel", onUp as (e: never) => void);
    } else {
      win.addEventListener("mousemove", onMove as (e: never) => void);
      win.addEventListener("mouseup", onUp as (e: never) => void);
    }
    win.addEventListener("blur", onUp as (e: never) => void);
  };

  const onEnter = () => options.onHoverChange?.(true);
  const onLeave = () => options.onHoverChange?.(false);
  const onDblClick = (ev: PointerEventLike) => {
    ev.preventDefault?.();
    ev.stopPropagation?.();
    options.onDoubleClick?.();
  };

  const downType = usePointer ? "pointerdown" : "mousedown";
  const enterType = usePointer ? "pointerenter" : "mouseenter";
  const leaveType = usePointer ? "pointerleave" : "mouseleave";

  el.addEventListener(downType, onDown as (e: never) => void);
  if (usePointer) el.addEventListener("mousedown", stopBubble as (e: never) => void);
  el.addEventListener(enterType, onEnter as (e: never) => void);
  el.addEventListener(leaveType, onLeave as (e: never) => void);
  el.addEventListener("dblclick", onDblClick as (e: never) => void);

  return () => {
    el.removeEventListener?.(downType, onDown as (e: never) => void);
    if (usePointer) el.removeEventListener?.("mousedown", stopBubble as (e: never) => void);
    el.removeEventListener?.(enterType, onEnter as (e: never) => void);
    el.removeEventListener?.(leaveType, onLeave as (e: never) => void);
    el.removeEventListener?.("dblclick", onDblClick as (e: never) => void);
    activeCleanup?.();
  };
}

export function webGlass(blurPx = 14): object | null {
  if (Platform.OS !== "web") return null;
  return {
    backdropFilter: `blur(${blurPx}px)`,
    WebkitBackdropFilter: `blur(${blurPx}px)`,
  };
}

export function webShadow(level: "sm" | "md" | "lg"): object | null {
  if (Platform.OS !== "web") return null;
  switch (level) {
    case "sm":
      return { boxShadow: "0 2px 8px rgba(0, 0, 0, 0.14)" };
    case "md":
      return { boxShadow: "0 8px 24px rgba(0, 0, 0, 0.22)" };
    case "lg":
      return { boxShadow: "0 14px 38px rgba(0, 0, 0, 0.32)" };
  }
}

/**
 * Attaches real DOM hover (`pointerenter`/`pointerleave`) listeners directly to a RN-Web View node.
 * Returns a no-op cleanup on iOS / Android.
 */
export function attachWebHover(node: unknown, onHoverChange: (hovered: boolean) => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const el = node as DomElementLike | null;
  if (!el?.addEventListener) return () => {};
  const usePointer = typeof (globalThis as unknown as { PointerEvent?: unknown }).PointerEvent !== "undefined";
  const enterType = usePointer ? "pointerenter" : "mouseenter";
  const leaveType = usePointer ? "pointerleave" : "mouseleave";
  const onEnter = () => onHoverChange(true);
  const onLeave = () => onHoverChange(false);
  el.addEventListener(enterType, onEnter as (e: never) => void);
  el.addEventListener(leaveType, onLeave as (e: never) => void);
  return () => {
    el.removeEventListener?.(enterType, onEnter as (e: never) => void);
    el.removeEventListener?.(leaveType, onLeave as (e: never) => void);
  };
}

/** Smooth vertical bottom fade-out gradient on web (transparent -> mid -> solid card background). */
export function webBottomFade(midColor: string, solidColor: string): object | null {
  if (Platform.OS !== "web") return null;
  return {
    backgroundImage: `linear-gradient(to bottom, transparent 0%, ${midColor} 58%, ${solidColor} 100%)`,
  };
}

/** Optional CSS transition string for web-only smooth UI animations (e.g. hover card expand). */
export function webTransition(transition: string): object | null {
  if (Platform.OS !== "web") return null;
  return { transition };
}
