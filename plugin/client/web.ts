import { Platform } from "react-native";
import { MAX_IMAGE_BYTES, normalizeImageMime, stripImageExtension } from "../shared/images";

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
