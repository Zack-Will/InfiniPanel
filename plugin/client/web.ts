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

export function webCursor(cursor: "grab" | "grabbing" | "pointer" | "default", disableSelect = true): object | null {
  if (Platform.OS !== "web") return null;
  return disableSelect ? { cursor, userSelect: "none" } : { cursor };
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
