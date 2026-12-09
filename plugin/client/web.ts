import { createElement, type ReactNode } from "react";
import { Platform } from "react-native";
import { MAX_IMAGE_BYTES, normalizeImageMime, stripImageExtension } from "../shared/images";
import { resolveWheelAction, type WheelMode } from "../shared/wheel";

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
  shiftKey?: boolean;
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
  removeEventListener?: (type: string, fn: (e: never) => void, opts?: unknown) => void;
  getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
  contains?: (target: unknown) => boolean;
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
    getWheelMode?: () => WheelMode;
    onPan(dx: number, dy: number): void;
    onZoom(factor: number, clientX: number, clientY: number): void;
  },
): () => void {
  if (Platform.OS !== "web") return () => {};
  const el = node as DomElementLike | null;
  if (!el?.addEventListener) return () => {};

  const onWheel = (e: WheelEventLike) => {
    e.preventDefault();
    const action = resolveWheelAction(e, handlers.getWheelMode?.() ?? "pan");
    if (action.kind === "zoom") {
      const box = el.getBoundingClientRect?.() ?? { left: 0, top: 0 };
      handlers.onZoom(action.factor, e.clientX - box.left, e.clientY - box.top);
    } else if (action.kind === "pan") {
      handlers.onPan(action.dx, action.dy);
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
  buttons?: number;
  pointerId?: number;
  pointerType?: string;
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

export interface WebHoverOptions {
  /** Skip hover-enter when a mouse button is currently held down (e.g. panning or marquee-dragging). */
  ignoreWhilePressed?: boolean;
}

/**
 * Attaches real DOM hover (`pointerenter`/`pointerleave`) listeners directly to a RN-Web View node.
 * Automatically notifies `false` on cleanup if unmounted while hovered.
 * Returns a no-op cleanup on iOS / Android.
 */
export function attachWebHover(
  node: unknown,
  onHoverChange: (hovered: boolean) => void,
  options?: WebHoverOptions,
): () => void {
  if (Platform.OS !== "web") return () => {};
  const el = node as DomElementLike | null;
  if (!el?.addEventListener) return () => {};
  const usePointer = typeof (globalThis as unknown as { PointerEvent?: unknown }).PointerEvent !== "undefined";
  const enterType = usePointer ? "pointerenter" : "mouseenter";
  const leaveType = usePointer ? "pointerleave" : "mouseleave";
  const downType = usePointer ? "pointerdown" : "mousedown";
  let entered = false;
  const onEnter = (ev: PointerEventLike) => {
    if (ev?.pointerType === "touch") return;
    if (options?.ignoreWhilePressed && typeof ev?.buttons === "number" && ev.buttons !== 0) return;
    if (entered) return;
    entered = true;
    onHoverChange(true);
  };
  const onLeave = () => {
    if (!entered) return;
    entered = false;
    onHoverChange(false);
  };
  const onDown = () => {
    if (!options?.ignoreWhilePressed || !entered) return;
    entered = false;
    onHoverChange(false);
  };
  el.addEventListener(enterType, onEnter as (e: never) => void);
  el.addEventListener(leaveType, onLeave as (e: never) => void);
  if (options?.ignoreWhilePressed) {
    el.addEventListener(downType, onDown as (e: never) => void);
  }
  return () => {
    el.removeEventListener?.(enterType, onEnter as (e: never) => void);
    el.removeEventListener?.(leaveType, onLeave as (e: never) => void);
    if (options?.ignoreWhilePressed) {
      el.removeEventListener?.(downType, onDown as (e: never) => void);
    }
    if (entered) {
      entered = false;
      onHoverChange(false);
    }
  };
}

/**
 * Listens for primary pointerdown in capture phase WITHOUT intercepting or stopping propagation,
 * so clicks inside embedded views (e.g. promoting a preview drawer to pinned) still interact normally.
 */
export function attachWebPointerDownCapture(node: unknown, onPointerDown: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const el = node as DomElementLike | null;
  if (!el?.addEventListener) return () => {};
  const usePointer = typeof (globalThis as unknown as { PointerEvent?: unknown }).PointerEvent !== "undefined";
  const downType = usePointer ? "pointerdown" : "mousedown";
  const onDown = (ev: PointerEventLike) => {
    if (typeof ev?.button === "number" && ev.button !== 0) return;
    onPointerDown();
  };
  el.addEventListener(downType, onDown as (e: never) => void, true);
  return () => {
    el.removeEventListener?.(downType, onDown as (e: never) => void, true);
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

/** Prevents browser native ghost-dragging of rendered images so canvas card drag takes over cleanly. */
export function webNoDrag(): object | null {
  if (Platform.OS !== "web") return null;
  return { userSelect: "none", WebkitUserDrag: "none" };
}

// ---------- Web External Image Drag-Drop, Paste & File Picker ----------

export interface PreparedWebImage {
  name: string;
  mimeType: string;
  dataBase64: string;
  dataUri: string;
  width: number | null;
  height: number | null;
  bytes: number;
}

interface WebFileLike {
  name?: string;
  type?: string;
  size?: number;
}

interface WebDataTransferLike {
  types?: ArrayLike<string>;
  files?: ArrayLike<WebFileLike>;
  items?: ArrayLike<{ kind?: string; type?: string; getAsFile?: () => WebFileLike | null }>;
  dropEffect?: string;
}

interface WebDragEventLike {
  clientX?: number;
  clientY?: number;
  dataTransfer?: WebDataTransferLike | null;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface WebPasteEventLike {
  target?: KeyboardEventLike["target"];
  clipboardData?: WebDataTransferLike | null;
  preventDefault?: () => void;
}

function hasTransferFiles(dt: WebDataTransferLike | null | undefined): boolean {
  if (!dt?.types) return false;
  for (let i = 0; i < dt.types.length; i++) {
    if (dt.types[i] === "Files") return true;
  }
  return false;
}

function decodeBase64ByteLength(b64: string): number {
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function splitDataUri(uri: string): { mimeType: string; dataBase64: string } | null {
  const match = /^data:([^;,]+);base64,(.+)$/i.exec(uri);
  if (!match) return null;
  return { mimeType: match[1].toLowerCase(), dataBase64: match[2] };
}

function readFileAsDataUri(file: WebFileLike): Promise<string> {
  return new Promise((resolve, reject) => {
    const g = globalThis as unknown as {
      FileReader?: new () => {
        result: unknown;
        onload: (() => void) | null;
        onerror: (() => void) | null;
        readAsDataURL(f: unknown): void;
      };
    };
    if (!g.FileReader) {
      reject(new Error("FileReader unavailable"));
      return;
    }
    const reader = new g.FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Failed to read file as data URL"));
    };
    reader.onerror = () => reject(new Error("File read error"));
    reader.readAsDataURL(file);
  });
}

interface HtmlImageLike {
  naturalWidth: number;
  naturalHeight: number;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  src: string;
}

function loadHtmlImage(dataUri: string): Promise<HtmlImageLike | null> {
  return new Promise((resolve) => {
    const g = globalThis as unknown as { Image?: new () => HtmlImageLike };
    if (!g.Image) {
      resolve(null);
      return;
    }
    const img = new g.Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUri;
  });
}

const OPTIMIZE_MAX_EDGE = 2048;
const OPTIMIZE_MIN_BYTES = 1.6 * 1024 * 1024;

function reencodeCanvasImage(
  img: HtmlImageLike,
  targetW: number,
  targetH: number,
  preferMime: string,
): { mimeType: string; dataBase64: string; dataUri: string; bytes: number } | null {
  const g = globalThis as unknown as {
    document?: {
      createElement?: (tag: string) => {
        width: number;
        height: number;
        getContext?: (kind: string) => { drawImage(image: unknown, x: number, y: number, w: number, h: number): void } | null;
        toDataURL?: (type?: string, quality?: number) => string;
      };
    };
  };
  const canvas = g.document?.createElement?.("canvas");
  if (!canvas?.getContext || !canvas.toDataURL) return null;
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, targetW, targetH);

  // Prefer WebP (preserves alpha transparency + crisp Retina screenshots at small size), fallback to JPEG/PNG.
  const candidates = preferMime === "image/jpeg" ? ["image/jpeg", "image/webp"] : ["image/webp", "image/png", "image/jpeg"];
  for (const cand of candidates) {
    try {
      const out = canvas.toDataURL(cand, cand === "image/png" ? undefined : 0.86);
      const parsed = splitDataUri(out);
      if (parsed && parsed.mimeType === cand) {
        return {
          mimeType: parsed.mimeType,
          dataBase64: parsed.dataBase64,
          dataUri: out,
          bytes: decodeBase64ByteLength(parsed.dataBase64),
        };
      }
    } catch {
      // Try next candidate format.
    }
  }
  return null;
}

/**
 * Reads, validates, measures natural dimensions, and optimizes oversized web image files.
 * Returns null for non-image files; throws when an image exceeds the hard 8 MB limit even after optimization.
 */
export async function prepareWebImageFile(raw: unknown): Promise<PreparedWebImage | null> {
  if (Platform.OS !== "web" || !raw || typeof raw !== "object") return null;
  const file = raw as WebFileLike;
  const mime = normalizeImageMime(file.type, file.name);
  if (!mime) return null;

  const rawDataUri = await readFileAsDataUri(file);
  const parsed = splitDataUri(rawDataUri);
  if (!parsed) return null;

  let finalMime = normalizeImageMime(parsed.mimeType, file.name) ?? mime;
  let finalBase64 = parsed.dataBase64;
  let finalDataUri = `data:${finalMime};base64,${finalBase64}`;
  let finalBytes = decodeBase64ByteLength(finalBase64);

  const img = await loadHtmlImage(finalDataUri);
  let width: number | null = img && img.naturalWidth > 0 ? img.naturalWidth : null;
  let height: number | null = img && img.naturalHeight > 0 ? img.naturalHeight : null;

  // Keep GIF bytes intact so animated GIFs keep animating; optimize large static images via canvas.
  if (img && width && height && finalMime !== "image/gif") {
    const longest = Math.max(width, height);
    if (longest > OPTIMIZE_MAX_EDGE || finalBytes > OPTIMIZE_MIN_BYTES) {
      const scale = longest > OPTIMIZE_MAX_EDGE ? OPTIMIZE_MAX_EDGE / longest : 1;
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));
      const optimized = reencodeCanvasImage(img, targetW, targetH, finalMime);
      if (optimized && (optimized.bytes < finalBytes || finalBytes > MAX_IMAGE_BYTES)) {
        finalMime = normalizeImageMime(optimized.mimeType) ?? finalMime;
        finalBase64 = optimized.dataBase64;
        finalDataUri = optimized.dataUri;
        finalBytes = optimized.bytes;
        width = targetW;
        height = targetH;
      }
    }
  }

  if (finalBytes > MAX_IMAGE_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  return {
    name: stripImageExtension(file.name),
    mimeType: finalMime,
    dataBase64: finalBase64,
    dataUri: finalDataUri,
    width,
    height,
    bytes: finalBytes,
  };
}

export async function prepareWebImageFiles(rawFiles: readonly unknown[]): Promise<{
  images: PreparedWebImage[];
  skipped: number;
  tooLarge: number;
}> {
  const images: PreparedWebImage[] = [];
  let skipped = 0;
  let tooLarge = 0;
  for (const file of rawFiles) {
    try {
      const prepared = await prepareWebImageFile(file);
      if (prepared) images.push(prepared);
      else skipped++;
    } catch (error) {
      if (error instanceof Error && error.message === "IMAGE_TOO_LARGE") tooLarge++;
      else skipped++;
    }
  }
  return { images, skipped, tooLarge };
}

export interface WebImageDropHandlers {
  onDragStateChange(active: boolean, localX: number, localY: number): void;
  onDropFiles(files: readonly unknown[], localX: number, localY: number): void;
}

/**
 * Attaches external OS / browser file drag-and-drop listeners onto a RN-Web View container.
 * Uses a drag-depth counter so hovering over child elements never flickers the drop overlay.
 * Returns a no-op cleanup on iOS / Android.
 */
export function attachWebImageDrop(node: unknown, handlers: WebImageDropHandlers): () => void {
  if (Platform.OS !== "web") return () => {};
  const el = node as DomElementLike | null;
  if (!el?.addEventListener) return () => {};
  const win = webGlobal();

  let depth = 0;

  const coordsOf = (ev: WebDragEventLike) => {
    const box = el.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 0, height: 0 };
    return {
      x: (ev.clientX ?? box.left) - box.left,
      y: (ev.clientY ?? box.top) - box.top,
    };
  };

  const reset = () => {
    if (depth === 0) return;
    depth = 0;
    handlers.onDragStateChange(false, 0, 0);
  };

  const onDragEnter = (ev: WebDragEventLike) => {
    if (!hasTransferFiles(ev.dataTransfer)) return;
    ev.preventDefault?.();
    depth++;
    const p = coordsOf(ev);
    handlers.onDragStateChange(true, p.x, p.y);
  };

  const onDragOver = (ev: WebDragEventLike) => {
    if (!hasTransferFiles(ev.dataTransfer)) return;
    ev.preventDefault?.();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
    if (depth === 0) depth = 1;
    const p = coordsOf(ev);
    handlers.onDragStateChange(true, p.x, p.y);
  };

  const onDragLeave = (ev: WebDragEventLike) => {
    if (depth <= 0) return;
    if (!hasTransferFiles(ev.dataTransfer)) {
      reset();
      return;
    }
    depth = Math.max(0, depth - 1);
    if (depth === 0) {
      handlers.onDragStateChange(false, 0, 0);
    }
  };

  const onDrop = (ev: WebDragEventLike) => {
    if (!hasTransferFiles(ev.dataTransfer)) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    depth = 0;
    const p = coordsOf(ev);
    handlers.onDragStateChange(false, p.x, p.y);
    const list = ev.dataTransfer?.files;
    const files: WebFileLike[] = [];
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      handlers.onDropFiles(files, p.x, p.y);
    }
  };

  el.addEventListener("dragenter", onDragEnter as (e: never) => void);
  el.addEventListener("dragover", onDragOver as (e: never) => void);
  el.addEventListener("dragleave", onDragLeave as (e: never) => void);
  el.addEventListener("drop", onDrop as (e: never) => void);
  win?.addEventListener?.("blur", reset as (e: never) => void);
  win?.addEventListener?.("dragend", reset as (e: never) => void);

  return () => {
    el.removeEventListener?.("dragenter", onDragEnter as (e: never) => void);
    el.removeEventListener?.("dragover", onDragOver as (e: never) => void);
    el.removeEventListener?.("dragleave", onDragLeave as (e: never) => void);
    el.removeEventListener?.("drop", onDrop as (e: never) => void);
    win?.removeEventListener?.("blur", reset as (e: never) => void);
    win?.removeEventListener?.("dragend", reset as (e: never) => void);
    depth = 0;
  };
}

/**
 * Listens for clipboard image paste (Ctrl/Cmd+V) on the canvas when no text input is focused.
 */
export function attachWebImagePaste(onPasteFiles: (files: readonly unknown[]) => void): () => void {
  const win = webGlobal();
  if (!win?.addEventListener) return () => {};

  const onPaste = (ev: WebPasteEventLike) => {
    if (isEditableTarget(ev.target)) return;
    const files: WebFileLike[] = [];
    const items = ev.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item?.kind === "file" && item.type?.toLowerCase().startsWith("image/")) {
          const f = item.getAsFile?.();
          if (f) files.push(f);
        }
      }
    }
    if (files.length === 0 && ev.clipboardData?.files) {
      for (let i = 0; i < ev.clipboardData.files.length; i++) {
        const f = ev.clipboardData.files[i];
        if (f && normalizeImageMime(f.type, f.name)) files.push(f);
      }
    }
    if (files.length > 0) {
      ev.preventDefault?.();
      onPasteFiles(files);
    }
  };

  win.addEventListener("paste", onPaste as (e: never) => void);
  return () => win.removeEventListener?.("paste", onPaste as (e: never) => void);
}

/**
 * Opens the browser's native file picker filtered to image files.
 * Returns an empty array on non-web platforms or when canceled.
 */
export function pickWebImageFiles(options?: { multiple?: boolean }): Promise<unknown[]> {
  if (Platform.OS !== "web") return Promise.resolve([]);
  const g = globalThis as unknown as {
    document?: {
      createElement?: (tag: string) => {
        type: string;
        accept: string;
        multiple: boolean;
        files: ArrayLike<WebFileLike> | null;
        onchange: (() => void) | null;
        oncancel?: (() => void) | null;
        click(): void;
      };
    };
  };
  const input = g.document?.createElement?.("input");
  if (!input) return Promise.resolve([]);

  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp,image/gif,image/avif";
  input.multiple = Boolean(options?.multiple);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (files: unknown[]) => {
      if (settled) return;
      settled = true;
      resolve(files);
    };
    input.onchange = () => {
      const out: WebFileLike[] = [];
      if (input.files) {
        for (let i = 0; i < input.files.length; i++) {
          const f = input.files[i];
          if (f) out.push(f);
        }
      }
      finish(out);
    };
    input.oncancel = () => finish([]);
    input.click();
  });
}

interface ContextMenuEventLike {
  clientX?: number;
  clientY?: number;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

export interface WebContextMenuPoint {
  clientX: number;
  clientY: number;
  localX: number;
  localY: number;
}

/**
 * Computes coordinates relative to a RN-Web View node's bounding box from viewport clientX/clientY.
 * Returns null on non-web platforms or when the node is unmounted.
 */
export function elementRelativePoint(node: unknown, clientX: number, clientY: number): { x: number; y: number } | null {
  if (Platform.OS !== "web") return null;
  const el = node as DomElementLike | null;
  const box = el?.getBoundingClientRect?.();
  if (!box) return null;
  return { x: clientX - box.left, y: clientY - box.top };
}

/**
 * Attaches a right-click (`contextmenu`) listener onto a RN-Web View node.
 * Leaves native browser context menus untouched inside editable inputs/textareas.
 * Returns a no-op cleanup on iOS / Android.
 */
export function attachWebContextMenu(
  node: unknown,
  onContextMenu: (point: WebContextMenuPoint) => void,
  options?: { stopPropagation?: boolean; allowEditable?: boolean },
): () => void {
  if (Platform.OS !== "web") return () => {};
  const el = node as DomElementLike | null;
  if (!el?.addEventListener) return () => {};

  const handle = (ev: ContextMenuEventLike) => {
    if (!options?.allowEditable && isEditableTarget(ev.target)) return;
    ev.preventDefault?.();
    if (options?.stopPropagation) ev.stopPropagation?.();
    const box = el.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 0, height: 0 };
    const clientX = ev.clientX ?? box.left;
    const clientY = ev.clientY ?? box.top;
    onContextMenu({
      clientX,
      clientY,
      localX: clientX - box.left,
      localY: clientY - box.top,
    });
  };

  el.addEventListener("contextmenu", handle as (e: never) => void);
  return () => el.removeEventListener?.("contextmenu", handle as (e: never) => void);
}

/**
 * Calls `onOutside` whenever a pointer presses outside `node` (or the window blurs) on web.
 * Lets floating context menus dismiss cleanly without blocking right-clicks on other canvas targets.
 */
export function attachWebOutsidePointerDown(node: unknown, onOutside: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const g = globalThis as unknown as {
    PointerEvent?: unknown;
    window?: {
      addEventListener?: (type: string, fn: (e: never) => void, opts?: unknown) => void;
      removeEventListener?: (type: string, fn: (e: never) => void, opts?: unknown) => void;
    };
  };
  const win = g.window;
  if (!win?.addEventListener) return () => {};

  const el = node as DomElementLike | null;
  const downEvent = typeof g.PointerEvent !== "undefined" ? "pointerdown" : "mousedown";
  const onDown = (ev: { target?: unknown }) => {
    if (el?.contains && ev.target && el.contains(ev.target)) return;
    onOutside();
  };
  const onBlur = () => onOutside();

  win.addEventListener(downEvent, onDown as (e: never) => void, true);
  win.addEventListener("blur", onBlur as (e: never) => void);
  return () => {
    win.removeEventListener?.(downEvent, onDown as (e: never) => void, true);
    win.removeEventListener?.("blur", onBlur as (e: never) => void);
  };
}

// ---------- Web SVG -> PNG Rasterization, Clipboard Image Copy & File Download ----------

export interface RasterizedWebPng {
  dataUrl: string;
  base64: string;
  bytes: number;
}

/**
 * Rasterizes a self-contained SVG string into a crisp PNG using the browser/Electron native engine
 * (leveraging full OS CJK & emoji fonts with zero third-party dependencies).
 * Returns null on iOS / Android or when Canvas APIs are unavailable.
 */
export async function rasterizeSvgToPngWeb(svg: string, width: number, height: number): Promise<RasterizedWebPng | null> {
  if (Platform.OS !== "web") return null;
  const g = globalThis as unknown as {
    Blob?: new (parts: unknown[], opts?: { type?: string }) => unknown;
    URL?: { createObjectURL?: (b: unknown) => string; revokeObjectURL?: (u: string) => void };
    Image?: new () => HtmlImageLike & { crossOrigin?: string };
    document?: {
      createElement?: (tag: string) => {
        width: number;
        height: number;
        getContext?: (kind: string) => { drawImage(image: unknown, x: number, y: number, w: number, h: number): void } | null;
        toDataURL?: (type?: string) => string;
      };
    };
  };
  const canvas = g.document?.createElement?.("canvas");
  if (!canvas?.getContext || !canvas.toDataURL || !g.Image) return null;

  const targetW = Math.max(1, Math.min(4096, Math.round(width)));
  const targetH = Math.max(1, Math.min(4096, Math.round(height)));

  let objectUrl: string | null = null;
  const src = (() => {
    if (g.Blob && g.URL?.createObjectURL) {
      objectUrl = g.URL.createObjectURL(new g.Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
      return objectUrl;
    }
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  })();

  try {
    const img = await new Promise<HtmlImageLike | null>((resolve) => {
      const el = new g.Image!();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = src;
    });
    if (!img) return null;
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL("image/png");
    const parsed = splitDataUri(dataUrl);
    if (!parsed) return null;
    return {
      dataUrl,
      base64: parsed.dataBase64,
      bytes: decodeBase64ByteLength(parsed.dataBase64),
    };
  } catch {
    return null;
  } finally {
    if (objectUrl) g.URL?.revokeObjectURL?.(objectUrl);
  }
}

function base64ToUint8ArrayWeb(base64: string): Uint8Array | null {
  const g = globalThis as unknown as { atob?: (s: string) => string };
  if (!g.atob) return null;
  const binary = g.atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Copies a PNG data URL onto the system clipboard on Web / Electron.
 */
export async function copyPngDataUrlToClipboardWeb(dataUrl: string): Promise<boolean> {
  if (Platform.OS !== "web") return false;
  const parsed = splitDataUri(dataUrl);
  if (!parsed) return false;
  const bytes = base64ToUint8ArrayWeb(parsed.dataBase64);
  if (!bytes) return false;

  const g = globalThis as unknown as {
    Blob?: new (parts: unknown[], opts?: { type?: string }) => unknown;
    ClipboardItem?: new (items: Record<string, unknown>) => unknown;
    navigator?: { clipboard?: { write?: (items: unknown[]) => Promise<void> } };
  };
  if (!g.Blob || !g.ClipboardItem || !g.navigator?.clipboard?.write) return false;

  try {
    const blob = new g.Blob([bytes], { type: "image/png" });
    await g.navigator.clipboard.write([new g.ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Triggers a browser file download for a PNG data URL or raw SVG text.
 */
export function downloadSnapshotFileWeb(
  payload: { kind: "png"; dataUrl: string } | { kind: "svg"; svg: string },
  filename: string,
): boolean {
  if (Platform.OS !== "web") return false;
  const g = globalThis as unknown as {
    Blob?: new (parts: unknown[], opts?: { type?: string }) => unknown;
    URL?: { createObjectURL?: (b: unknown) => string; revokeObjectURL?: (u: string) => void };
    document?: {
      body?: { appendChild?: (el: unknown) => void; removeChild?: (el: unknown) => void };
      createElement?: (tag: string) => { href: string; download: string; style?: { display?: string }; click(): void };
    };
  };
  const anchor = g.document?.createElement?.("a");
  if (!anchor) return false;

  let objectUrl: string | null = null;
  if (payload.kind === "png") {
    anchor.href = payload.dataUrl;
  } else if (g.Blob && g.URL?.createObjectURL) {
    objectUrl = g.URL.createObjectURL(new g.Blob([payload.svg], { type: "image/svg+xml;charset=utf-8" }));
    anchor.href = objectUrl;
  } else {
    anchor.href = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(payload.svg)}`;
  }

  anchor.download = filename;
  if (anchor.style) anchor.style.display = "none";
  g.document?.body?.appendChild?.(anchor);
  anchor.click();
  g.document?.body?.removeChild?.(anchor);
  if (objectUrl) {
    setTimeout(() => g.URL?.revokeObjectURL?.(objectUrl!), 1500);
  }
  return true;
}

// ---------- Live WYSIWYG Canvas DOM Capture (Pixel-Identical to Real UI) ----------

export interface LiveCanvasDomCaptureOptions {
  worldBounds: { x: number; y: number; w: number; h: number };
  width: number;
  height: number;
  scale: number;
  backgroundColor: string;
  dotColor?: string;
  showGrid?: boolean;
  hideControl?: boolean;
  hideSections?: boolean;
  redact?: boolean;
  rulerLeft?: number;
  rulerTop?: number;
  footerHeight?: number;
  footerLabel?: string | null;
  annotate?: boolean;
  legend?: Record<string, { mark: string; kind: string; rect: { x: number; y: number; w: number; h: number } }>;
  overlaps?: Array<{ a: string; b: string; rect: { x: number; y: number; w: number; h: number } }>;
  palette?: {
    bg: string;
    rulerBg: string;
    border: string;
    fgMuted: string;
    accent: string;
    accentFg: string;
    warn: string;
    danger: string;
    purple: string;
  };
}

interface DomNodeLike {
  cloneNode?: (deep?: boolean) => DomNodeLike;
  style?: Record<string, string>;
  querySelectorAll?: (selector: string) => ArrayLike<DomNodeLike>;
  getAttribute?: (name: string) => string | null;
  setAttribute?: (name: string, value: string) => void;
  removeAttribute?: (name: string) => void;
  remove?: () => void;
  tagName?: string;
  src?: string;
}

interface Canvas2dLike {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  drawImage(image: unknown, x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  setLineDash(segments: number[]): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  save(): void;
  restore(): void;
}

function drawRoundedRect2d(ctx: Canvas2dLike, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function niceRulerStepDom(spanWorld: number): number {
  const target = spanWorld / 7;
  const steps = [50, 100, 200, 250, 400, 500, 1000, 2000, 4000];
  for (const s of steps) {
    if (s >= target) return s;
  }
  return 5000;
}

async function fetchUrlAsDataUriWeb(url: string): Promise<string | null> {
  const g = globalThis as unknown as {
    fetch?: (input: string, init?: { signal?: unknown; mode?: string }) => Promise<{ ok: boolean; blob(): Promise<unknown> }>;
    AbortController?: new () => { signal: unknown; abort(): void };
    FileReader?: new () => {
      result: unknown;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      readAsDataURL(b: unknown): void;
    };
  };
  if (!g.fetch || !g.FileReader) return null;
  const ctrl = g.AbortController ? new g.AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 1600) : null;
  try {
    const res = await g.fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new g.FileReader!();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function collectDocumentCssWeb(): { cssText: string; rootVars: string; fontFamily: string; textColor: string } {
  const g = globalThis as unknown as {
    document?: {
      styleSheets?: ArrayLike<{ cssRules?: ArrayLike<{ cssText?: string }> }>;
      documentElement?: unknown;
      body?: unknown;
    };
    window?: {
      getComputedStyle?: (el: unknown) => {
        length: number;
        [index: number]: string;
        getPropertyValue(name: string): string;
        fontFamily?: string;
        color?: string;
      };
    };
  };
  const rules: string[] = [];
  const sheets = g.document?.styleSheets;
  if (sheets) {
    for (let i = 0; i < sheets.length; i++) {
      try {
        const cssRules = sheets[i]?.cssRules;
        if (!cssRules) continue;
        for (let j = 0; j < cssRules.length; j++) {
          const text = cssRules[j]?.cssText ?? "";
          if (!text) continue;
          // Skip external @import and external @font-face URLs (isolated SVG images block network loads).
          if (text.startsWith("@import")) continue;
          if (text.startsWith("@font-face") && /url\(\s*['"]?(?!data:)/i.test(text)) continue;
          rules.push(text);
        }
      } catch {
        // Cross-origin stylesheet — safely skipped.
      }
    }
  }

  let rootVars = "";
  let fontFamily = "system-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif";
  let textColor = "#e4e8f5";
  const getCS = g.window?.getComputedStyle;
  if (getCS && g.document?.documentElement) {
    try {
      const rootCS = getCS(g.document.documentElement);
      const varParts: string[] = [];
      for (let i = 0; i < rootCS.length; i++) {
        const prop = rootCS[i];
        if (prop && prop.startsWith("--")) {
          const val = rootCS.getPropertyValue(prop);
          if (val) varParts.push(`${prop}:${val};`);
        }
      }
      rootVars = varParts.join("");
      const bodyCS = g.document.body ? getCS(g.document.body) : rootCS;
      if (bodyCS.fontFamily) fontFamily = bodyCS.fontFamily;
      if (bodyCS.color) textColor = bodyCS.color;
    } catch {
      // Ignore computed style failure.
    }
  }
  return { cssText: rules.join("\n"), rootVars, fontFamily, textColor };
}

async function sanitizeCloneImagesWeb(clone: DomNodeLike): Promise<void> {
  if (!clone.querySelectorAll) return;
  const urlCache = new Map<string, Promise<string | null>>();
  const resolveUrl = (url: string): Promise<string | null> => {
    let p = urlCache.get(url);
    if (!p) {
      p = fetchUrlAsDataUriWeb(url);
      urlCache.set(url, p);
    }
    return p;
  };

  const tasks: Array<Promise<void>> = [];

  const imgs = clone.querySelectorAll("img");
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    const src = img?.getAttribute?.("src") ?? img?.src ?? "";
    if (!src || src.startsWith("data:")) continue;
    tasks.push(
      resolveUrl(src).then((dataUri) => {
        if (dataUri) img.setAttribute?.("src", dataUri);
        else {
          img.removeAttribute?.("src");
          if (img.style) img.style.visibility = "hidden";
        }
      }),
    );
  }

  // React Native Web <Image> also paints via inline CSS `background-image: url(...)`.
  const styled = clone.querySelectorAll("[style*='background-image']");
  const bgUrlRe = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
  for (let i = 0; i < styled.length; i++) {
    const node = styled[i];
    const bg = node?.style?.backgroundImage ?? "";
    if (!bg || !bg.includes("url(")) continue;
    const matches = [...bg.matchAll(bgUrlRe)];
    const external = matches.map((m) => m[1]).filter((u) => u && !u.startsWith("data:"));
    if (!external.length) continue;
    tasks.push(
      Promise.all(external.map((u) => resolveUrl(u).then((d) => [u, d] as const))).then((pairs) => {
        let next = bg;
        for (const [orig, dataUri] of pairs) {
          if (dataUri) next = next.split(orig).join(dataUri);
          else next = "none";
        }
        if (node.style) node.style.backgroundImage = next;
      }),
    );
  }

  await Promise.all(tasks);
}

/**
 * Captures the ACTUAL live React Native Web canvas DOM subtree (`worldContentRef`) into a 100%
 * WYSIWYG pixel-identical PNG, preserving real Markdown rendering, official model vendor SVG icons,
 * Lucide icons, fonts, shadows, and card images, then optionally paints crisp 2D Canvas AI Set-of-Mark
 * badges, coordinate rulers, overlap redlines, and share footers on top.
 *
 * Returns null on iOS / Android or if the browser cannot serialize/export the live DOM.
 */
export async function captureLiveCanvasDomWeb(
  worldNode: unknown,
  options: LiveCanvasDomCaptureOptions,
): Promise<RasterizedWebPng | null> {
  if (Platform.OS !== "web" || !worldNode) return null;
  const source = worldNode as DomNodeLike;
  if (!source.cloneNode) return null;

  const g = globalThis as unknown as {
    XMLSerializer?: new () => { serializeToString(node: unknown): string };
    Image?: new () => HtmlImageLike & { decode?: () => Promise<void> };
    document?: {
      createElement?: (tag: string) => {
        width: number;
        height: number;
        getContext?: (kind: string) => Canvas2dLike | null;
        toDataURL?: (type?: string) => string;
      };
    };
  };
  if (!g.XMLSerializer || !g.Image || !g.document?.createElement) return null;

  const width = Math.max(1, Math.min(4096, Math.round(options.width)));
  const height = Math.max(1, Math.min(4096, Math.round(options.height)));
  const rulerLeft = Math.max(0, Math.round(options.rulerLeft ?? 0));
  const rulerTop = Math.max(0, Math.round(options.rulerTop ?? 0));
  const footerHeight = Math.max(0, Math.round(options.footerHeight ?? 0));
  const viewW = Math.max(1, width - rulerLeft);
  const viewH = Math.max(1, height - rulerTop - footerHeight);
  const wb = options.worldBounds;
  const scale = options.scale;

  // 1. Deep-clone live world DOM without touching the active UI
  const clone = source.cloneNode(true);
  if (clone.style) {
    clone.style.position = "absolute";
    clone.style.left = "0px";
    clone.style.top = "0px";
    clone.style.width = "0px";
    clone.style.height = "0px";
    clone.style.overflow = "visible";
    clone.style.transform = "none";
  }

  // Strip transient selection toolbars from snapshots
  const chromeNodes = clone.querySelectorAll?.("[data-testid='infinipanel-ui-chrome']");
  if (chromeNodes) {
    for (let i = 0; i < chromeNodes.length; i++) chromeNodes[i]?.remove?.();
  }

  if (options.hideControl) {
    const ctrlNodes = clone.querySelectorAll?.("[data-testid='infinipanel-control-zone']");
    if (ctrlNodes) {
      for (let i = 0; i < ctrlNodes.length; i++) {
        const n = ctrlNodes[i];
        if (n?.style) n.style.display = "none";
      }
    }
  }

  if (options.hideSections) {
    const secNodes = clone.querySelectorAll?.("[data-testid^='infinipanel-section-']");
    if (secNodes) {
      for (let i = 0; i < secNodes.length; i++) {
        const n = secNodes[i];
        if (n?.style) n.style.display = "none";
      }
    }
  }

  if (options.redact) {
    const redNodes = clone.querySelectorAll?.("[data-testid='infinipanel-redactable']");
    if (redNodes) {
      for (let i = 0; i < redNodes.length; i++) {
        const n = redNodes[i];
        if (n?.style) {
          n.style.filter = "blur(6px)";
          n.style.opacity = "0.72";
        }
      }
    }
  }

  await sanitizeCloneImagesWeb(clone);

  // 2. Serialize live DOM + active RN-Web/Paseo CSS into an isolated SVG foreignObject
  const { cssText, rootVars, fontFamily, textColor } = collectDocumentCssWeb();
  const safeCss = cssText.replace(/<\/style/gi, "<\\/style");
  const serializedClone = new g.XMLSerializer().serializeToString(clone);

  let dotBgCss = "";
  if (options.showGrid !== false && options.dotColor) {
    let worldStep = 24;
    while (worldStep * scale < 14) worldStep *= 2;
    const step = worldStep * scale;
    const radius = Math.max(0.85, Math.min(1.5, scale * 1.15));
    const offsetX = (((-wb.x * scale) % step) + step) % step;
    const offsetY = (((-wb.y * scale) % step) + step) % step;
    dotBgCss = `background-image:radial-gradient(circle, ${options.dotColor} ${radius.toFixed(2)}px, transparent ${(radius + 0.35).toFixed(2)}px);background-size:${step.toFixed(2)}px ${step.toFixed(2)}px;background-position:${offsetX.toFixed(2)}px ${offsetY.toFixed(2)}px;`;
  }

  const tx = (-wb.x * scale).toFixed(2);
  const ty = (-wb.y * scale).toFixed(2);
  const svgXml = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${viewW}" height="${viewH}" viewBox="0 0 ${viewW} ${viewH}">`,
    `<foreignObject x="0" y="0" width="${viewW}" height="${viewH}">`,
    `<div xmlns="http://www.w3.org/1999/xhtml" style="${rootVars}width:${viewW}px;height:${viewH}px;position:relative;overflow:hidden;background-color:${options.backgroundColor};${dotBgCss}font-family:${fontFamily.replace(/"/g, "'")};color:${textColor};-webkit-font-smoothing:antialiased;">`,
    `<style>${safeCss}</style>`,
    `<div style="position:absolute;left:0;top:0;transform-origin:0 0;transform:translate(${tx}px, ${ty}px) scale(${scale.toFixed(5)});">${serializedClone}</div>`,
    `</div>`,
    `</foreignObject>`,
    `</svg>`,
  ].join("");

  // Use data URI (not blob URL) so Safari/Chrome/Electron all keep canvas untainted
  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgXml)}`;

  try {
    const img = await new Promise<(HtmlImageLike & { decode?: () => Promise<void> }) | null>((resolve) => {
      const el = new g.Image!();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = svgDataUrl;
    });
    if (!img) return null;
    if (img.decode) {
      await img.decode().catch(() => undefined);
    }

    const canvas = g.document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext?.("2d");
    if (!ctx || !canvas.toDataURL) return null;

    // Paint solid base background + WYSIWYG live UI layer
    ctx.fillStyle = options.backgroundColor;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, rulerLeft, rulerTop, viewW, viewH);

    // 3. Paint crisp 2D Canvas overlays (AI Set-of-Mark badges, overlap redlines, coordinate rulers, footer)
    const pal = options.palette ?? {
      bg: options.backgroundColor,
      rulerBg: "#0e1017",
      border: "#363c57",
      fgMuted: "#8d96b5",
      accent: "#7aa2f7",
      accentFg: "#11141e",
      warn: "#e0af68",
      danger: "#f7768e",
      purple: "#bb9af7",
    };

    const toScreenX = (wx: number) => rulerLeft + (wx - wb.x) * scale;
    const toScreenY = (wy: number) => rulerTop + (wy - wb.y) * scale;
    const inView = (r: { x: number; y: number; w: number; h: number }) =>
      r.x + r.w >= wb.x - 40 && r.x <= wb.x + wb.w + 40 && r.y + r.h >= wb.y - 40 && r.y <= wb.y + wb.h + 40;

    if (options.annotate) {
      // Overlap dashed red boxes + callouts
      for (const ov of options.overlaps ?? []) {
        if (!inView(ov.rect)) continue;
        const ox = toScreenX(ov.rect.x);
        const oy = toScreenY(ov.rect.y);
        const ow = ov.rect.w * scale;
        const oh = ov.rect.h * scale;
        ctx.save();
        ctx.strokeStyle = pal.danger;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([6, 4]);
        drawRoundedRect2d(ctx, ox, oy, ow, oh, 4);
        ctx.stroke();
        ctx.setLineDash([]);
        const label = `OVERLAP ${ov.a}×${ov.b}`;
        ctx.font = `700 10px ${fontFamily}`;
        const tw = Math.ceil(ctx.measureText(label).width + 12);
        const cx = ox + ow / 2;
        const cy = oy + oh / 2;
        ctx.fillStyle = pal.danger;
        drawRoundedRect2d(ctx, cx - tw / 2, cy - 9, tw, 18, 5);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, cx, cy + 0.5);
        ctx.restore();
      }

      // Set-of-Mark badges
      const drawBadge = (mark: string, bx: number, by: number, bg: string, fg: string) => {
        ctx.save();
        ctx.font = `700 10.5px ${fontFamily}`;
        const bw = Math.max(28, Math.ceil(ctx.measureText(mark).width + 12));
        const bh = 18;
        ctx.fillStyle = bg;
        ctx.strokeStyle = "rgba(0,0,0,0.35)";
        ctx.lineWidth = 0.8;
        drawRoundedRect2d(ctx, bx, by, bw, bh, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(mark, bx + bw / 2, by + bh / 2 + 0.5);
        ctx.restore();
      };

      for (const item of Object.values(options.legend ?? {})) {
        if (item.kind === "control" && options.hideControl) continue;
        if (item.kind === "section" && options.hideSections) continue;
        if (!inView(item.rect)) continue;
        const sx = toScreenX(item.rect.x);
        const sy = toScreenY(item.rect.y);
        if (sx < rulerLeft - 24 || sx > width - 10 || sy < rulerTop - 16 || sy > height - footerHeight - 8) continue;
        if (item.kind === "section") {
          drawBadge(item.mark, Math.max(rulerLeft + 2, sx - 2), Math.max(rulerTop + 2, sy - 20), pal.accent, pal.accentFg);
        } else if (item.kind === "workspace") {
          drawBadge(item.mark, Math.max(rulerLeft + 2, sx + 4), Math.max(rulerTop + 2, sy - 9), pal.danger, "#ffffff");
        } else if (item.kind === "card") {
          ctx.font = `700 10.5px ${fontFamily}`;
          const bw = Math.max(28, Math.ceil(ctx.measureText(item.mark).width + 12));
          const rightAligned = toScreenX(item.rect.x + item.rect.w) - bw - 4;
          const bx = Math.max(rulerLeft + 2, Math.min(width - bw - 4, rightAligned));
          drawBadge(item.mark, bx, Math.max(rulerTop + 2, sy - 10), pal.warn, "#13151d");
        } else if (item.kind === "control") {
          drawBadge(item.mark, Math.max(rulerLeft + 2, sx + 4), Math.max(rulerTop + 2, sy - 9), pal.purple, "#13151d");
        } else if (item.kind === "archive") {
          drawBadge(item.mark, Math.max(rulerLeft + 2, sx + 4), Math.max(rulerTop + 2, sy - 9), pal.fgMuted, pal.bg);
        }
      }

      // Coordinate rulers
      if (rulerLeft > 0 && rulerTop > 0) {
        ctx.save();
        ctx.fillStyle = pal.rulerBg;
        ctx.fillRect(0, 0, width, rulerTop);
        ctx.fillRect(0, 0, rulerLeft, height - footerHeight);
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rulerLeft, rulerTop);
        ctx.lineTo(width, rulerTop);
        ctx.moveTo(rulerLeft, rulerTop);
        ctx.lineTo(rulerLeft, height - footerHeight);
        ctx.stroke();

        ctx.fillStyle = pal.fgMuted;
        ctx.font = `500 9.5px ${fontFamily}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("x/y", rulerLeft / 2, rulerTop / 2);

        const stepX = niceRulerStepDom(wb.w);
        for (let wx = Math.ceil(wb.x / stepX) * stepX; wx <= wb.x + wb.w; wx += stepX) {
          const sx = toScreenX(wx);
          if (sx < rulerLeft + 18 || sx > width - 16) continue;
          ctx.strokeStyle = pal.fgMuted;
          ctx.beginPath();
          ctx.moveTo(sx, rulerTop - 5);
          ctx.lineTo(sx, rulerTop);
          ctx.stroke();
          ctx.fillText(String(Math.round(wx)), sx, rulerTop - 13);
        }

        ctx.textAlign = "right";
        const stepY = niceRulerStepDom(wb.h);
        for (let wy = Math.ceil(wb.y / stepY) * stepY; wy <= wb.y + wb.h; wy += stepY) {
          const sy = toScreenY(wy);
          if (sy < rulerTop + 14 || sy > height - footerHeight - 10) continue;
          ctx.strokeStyle = pal.fgMuted;
          ctx.beginPath();
          ctx.moveTo(rulerLeft - 5, sy);
          ctx.lineTo(rulerLeft, sy);
          ctx.stroke();
          ctx.fillText(String(Math.round(wy)), rulerLeft - 8, sy);
        }
        ctx.restore();
      }
    }

    // Bottom share footer bar
    if (footerHeight > 0 && options.footerLabel) {
      const fy = height - footerHeight;
      ctx.save();
      ctx.fillStyle = pal.rulerBg;
      ctx.fillRect(0, fy, width, footerHeight);
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, fy);
      ctx.lineTo(width, fy);
      ctx.stroke();
      ctx.fillStyle = pal.fgMuted;
      ctx.font = `500 11px ${fontFamily}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(options.footerLabel, 14, fy + footerHeight / 2);
      ctx.textAlign = "right";
      ctx.fillText(`${width}×${height}`, width - 14, fy + footerHeight / 2);
      ctx.restore();
    }

    const dataUrl = canvas.toDataURL("image/png");
    const parsed = splitDataUri(dataUrl);
    if (!parsed) return null;
    return {
      dataUrl,
      base64: parsed.dataBase64,
      bytes: decodeBase64ByteLength(parsed.dataBase64),
    };
  } catch {
    return null;
  }
}

export interface RenderedSvgWire {
  id: string;
  d: string;
  stroke: string;
  strokeWidth: number;
  dashArray?: string;
  opacity: number;
  mutedGroup?: boolean;
  from: { x: number; y: number };
  to: { x: number; y: number };
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  dotRadius: number;
  haloColor?: string;
  showSourcePort?: boolean;
}

/**
 * Web-only inline SVG wire renderer for crisp PCB / flowchart rounded-corner bus traces.
 * Groups quiet idle wires inside a single `<g opacity="0.21">` so overlapping shared trunk
 * segments never double-darken, while active/hovered/alert routes render cleanly on top.
 * Returns null on iOS / Android (native falls back to pure RN View segments).
 */
export function WebSvgLinksLayer({ wires }: { wires: readonly RenderedSvgWire[] }): ReactNode {
  if (Platform.OS !== "web" || wires.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const w of wires) {
    if (w.bounds.minX < minX) minX = w.bounds.minX;
    if (w.bounds.minY < minY) minY = w.bounds.minY;
    if (w.bounds.maxX > maxX) maxX = w.bounds.maxX;
    if (w.bounds.maxY > maxY) maxY = w.bounds.maxY;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

  const pad = 28;
  const vx = Math.floor(minX - pad);
  const vy = Math.floor(minY - pad);
  const vw = Math.max(64, Math.ceil(maxX - minX + pad * 2));
  const vh = Math.max(64, Math.ceil(maxY - minY + pad * 2));

  const muted = wires.filter((w) => w.mutedGroup);
  const bright = wires.filter((w) => !w.mutedGroup);

  const sourcePorts = new Map<string, { x: number; y: number; stroke: string; opacity: number; active: boolean }>();
  for (const w of wires) {
    if (!w.showSourcePort) continue;
    const key = `${Math.round(w.from.x)},${Math.round(w.from.y)}`;
    const prev = sourcePorts.get(key);
    const active = !w.mutedGroup;
    if (!prev || (active && !prev.active)) {
      sourcePorts.set(key, { x: w.from.x, y: w.from.y, stroke: w.stroke, opacity: active ? w.opacity : 0.28, active });
    }
  }

  const children: ReactNode[] = [];

  if (muted.length > 0) {
    const mutedEls: ReactNode[] = [];
    for (const w of muted) {
      mutedEls.push(
        createElement("path", {
          key: `p:${w.id}`,
          d: w.d,
          fill: "none",
          stroke: w.stroke,
          strokeWidth: w.strokeWidth,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          strokeDasharray: w.dashArray,
        }),
        createElement("circle", {
          key: `t:${w.id}`,
          cx: w.to.x,
          cy: w.to.y,
          r: w.dotRadius,
          fill: w.stroke,
        }),
      );
    }
    children.push(
      createElement(
        "g",
        {
          key: "muted-bus",
          opacity: 0.21,
          style: { transition: "opacity 180ms ease" } as never,
        },
        ...mutedEls,
      ),
    );
  }

  for (const w of bright) {
    if (w.haloColor) {
      children.push(
        createElement("path", {
          key: `h:${w.id}`,
          d: w.d,
          fill: "none",
          stroke: w.haloColor,
          strokeWidth: w.strokeWidth + 4.5,
          strokeOpacity: 0.14,
          strokeLinecap: "round",
          strokeLinejoin: "round",
        }),
      );
    }
    children.push(
      createElement("path", {
        key: `p:${w.id}`,
        d: w.d,
        fill: "none",
        stroke: w.stroke,
        strokeWidth: w.strokeWidth,
        strokeOpacity: w.opacity,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        strokeDasharray: w.dashArray,
        style: { transition: "stroke-opacity 180ms ease, stroke-width 180ms ease" } as never,
      }),
      createElement("circle", {
        key: `t:${w.id}`,
        cx: w.to.x,
        cy: w.to.y,
        r: w.dotRadius,
        fill: w.stroke,
        fillOpacity: w.opacity,
      }),
    );
  }

  for (const [key, sp] of sourcePorts) {
    children.push(
      createElement("circle", {
        key: `src:${key}`,
        cx: sp.x,
        cy: sp.y,
        r: sp.active ? 3.8 : 3,
        fill: sp.stroke,
        fillOpacity: sp.opacity,
      }),
    );
  }

  return createElement(
    "svg",
    {
      width: vw,
      height: vh,
      viewBox: `${vx} ${vy} ${vw} ${vh}`,
      style: {
        position: "absolute",
        left: vx,
        top: vy,
        width: vw,
        height: vh,
        overflow: "visible",
        pointerEvents: "none",
      } as never,
    },
    ...children,
  );
}
