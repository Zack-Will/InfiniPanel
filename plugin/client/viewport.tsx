import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  forwardRef,
  type ReactNode,
} from "react";
import {
  Animated,
  PanResponder,
  Platform,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PanResponderGestureState,
} from "react-native";
import type { Point } from "../shared/model";

export type ZoomLevel = "far" | "mid" | "near";

export const MIN_SCALE = 0.15;
/** World size in canvas units. Positions are kept non-negative so Android hit-testing reaches every element. */
export const WORLD = 40000;
export const MAX_SCALE = 2;
const FAR_BELOW = 0.45;
const NEAR_ABOVE = 1.25;
const LONG_PRESS_MS = 320;
const MOVE_SLOP = 6;

export function zoomLevelOf(scale: number): ZoomLevel {
  if (scale < FAR_BELOW) return "far";
  if (scale > NEAR_ABOVE) return "near";
  return "mid";
}

interface ViewportApi {
  scale(): number;
  panBy(dx: number, dy: number): void;
  setElementActive(active: boolean): void;
}

const ViewportContext = createContext<ViewportApi | null>(null);

export interface ViewportHandle {
  setView(view: { x: number; y: number; scale: number }): void;
  getView(): { x: number; y: number; scale: number };
  /** Fit a world rect. Deferred until the viewport has been measured. */
  fit(rect: { x: number; y: number; w: number; h: number }): void;
  zoomBy(factor: number): void;
  /** Window (page) coordinates → world coordinates, or null when outside the viewport. */
  pageToWorld(pageX: number, pageY: number): { x: number; y: number } | null;
  /** World point at the center of the viewport. */
  centerWorld(): { x: number; y: number };
}

interface Props {
  children: ReactNode;
  background: string;
  onZoomLevel(level: ZoomLevel): void;
  onScale?(scale: number): void;
  /** Called after a gesture changes the view (debounce on the caller side). */
  onViewChange?(view: { x: number; y: number; scale: number }): void;
}

function clampScale(s: number) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

function distance(touches: readonly { pageX: number; pageY: number }[]) {
  const [a, b] = touches;
  return Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
}

export const Viewport = forwardRef<ViewportHandle, Props>(function Viewport(
  { children, background, onZoomLevel, onScale, onViewChange },
  handle,
) {
  const tx = useRef(new Animated.Value(40)).current;
  const ty = useRef(new Animated.Value(40)).current;
  const sc = useRef(new Animated.Value(0.8)).current;
  const view = useRef({ x: 40, y: 40, scale: 0.8 });
  const size = useRef({ w: 1, h: 1 });
  const origin = useRef({ x: 0, y: 0 });
  const container = useRef<View>(null);
  const level = useRef<ZoomLevel>(zoomLevelOf(0.8));
  const elementActive = useRef(false);
  const measured = useRef(false);
  const pendingFit = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  const apply = useCallback(
    (next: { x: number; y: number; scale: number }) => {
      view.current = next;
      tx.setValue(next.x);
      ty.setValue(next.y);
      sc.setValue(next.scale);
      const nextLevel = zoomLevelOf(next.scale);
      if (nextLevel !== level.current) {
        level.current = nextLevel;
        onZoomLevel(nextLevel);
      }
      onScale?.(next.scale);
      onViewChange?.(next);
    },
    [tx, ty, sc, onZoomLevel, onScale, onViewChange],
  );

  const fitNow = useCallback(
    (rect: { x: number; y: number; w: number; h: number }) => {
      const pad = 48;
      const raw = Math.min((size.current.w - pad * 2) / Math.max(rect.w, 1), (size.current.h - pad * 2) / Math.max(rect.h, 1));
      // Never fit below a readable scale: a huge board starts at its top-left instead of shrinking to dots.
      const scale = Math.min(1, Math.max(0.5, raw));
      const x = raw >= 0.5 ? (size.current.w - rect.w * scale) / 2 - rect.x * scale : pad - rect.x * scale;
      const y = raw >= 0.5 ? (size.current.h - rect.h * scale) / 2 - rect.y * scale : pad - rect.y * scale;
      apply({ x, y, scale });
    },
    [apply],
  );

  const zoomAt = useCallback(
    (factor: number, px: number, py: number) => {
      const v = view.current;
      const scale = clampScale(v.scale * factor);
      const k = scale / v.scale;
      apply({ x: px - (px - v.x) * k, y: py - (py - v.y) * k, scale });
    },
    [apply],
  );

  useImperativeHandle(
    handle,
    () => ({
      setView: apply,
      getView: () => view.current,
      zoomBy: (factor) => zoomAt(factor, size.current.w / 2, size.current.h / 2),
      fit: (rect) => {
        if (measured.current) fitNow(rect);
        else pendingFit.current = rect;
      },
      pageToWorld: (pageX, pageY) => {
        const sx = pageX - origin.current.x;
        const sy = pageY - origin.current.y;
        if (sx < 0 || sy < 0 || sx > size.current.w || sy > size.current.h) return null;
        const v = view.current;
        return { x: (sx - v.x) / v.scale, y: (sy - v.y) / v.scale };
      },
      centerWorld: () => {
        const v = view.current;
        return { x: (size.current.w / 2 - v.x) / v.scale, y: (size.current.h / 2 - v.y) / v.scale };
      },
    }),
    [apply, zoomAt, fitNow],
  );

  const api = useMemo<ViewportApi>(
    () => ({
      scale: () => view.current.scale,
      panBy: (dx, dy) => apply({ ...view.current, x: view.current.x + dx, y: view.current.y + dy }),
      setElementActive: (active) => {
        elementActive.current = active;
      },
    }),
    [apply],
  );

  // Background gesture: one finger pans, two fingers pinch.
  const gesture = useRef({ startX: 0, startY: 0, pinchDist: 0, pinchScale: 1, lastDx: 0, lastDy: 0 });
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: (e: GestureResponderEvent, g: PanResponderGestureState) =>
          !elementActive.current &&
          (e.nativeEvent.touches.length >= 2 || Math.abs(g.dx) > MOVE_SLOP || Math.abs(g.dy) > MOVE_SLOP),
        onPanResponderGrant: () => {
          gesture.current = { ...gesture.current, startX: view.current.x, startY: view.current.y, pinchDist: 0, lastDx: 0, lastDy: 0 };
        },
        onPanResponderMove: (e, g) => {
          const touches = e.nativeEvent.touches;
          if (touches.length >= 2) {
            const d = distance(touches);
            const midX = (touches[0].pageX + touches[1].pageX) / 2 - origin.current.x;
            const midY = (touches[0].pageY + touches[1].pageY) / 2 - origin.current.y;
            if (!gesture.current.pinchDist) {
              gesture.current.pinchDist = d;
              gesture.current.pinchScale = view.current.scale;
              return;
            }
            const target = clampScale(gesture.current.pinchScale * (d / gesture.current.pinchDist));
            zoomAt(target / view.current.scale, midX, midY);
            gesture.current.lastDx = g.dx;
            gesture.current.lastDy = g.dy;
            return;
          }
          if (gesture.current.pinchDist) {
            // Pinch ended with one finger still down: continue as a pan from here.
            gesture.current.pinchDist = 0;
            gesture.current.startX = view.current.x - g.dx;
            gesture.current.startY = view.current.y - g.dy;
          }
          apply({ ...view.current, x: gesture.current.startX + g.dx, y: gesture.current.startY + g.dy });
        },
        onPanResponderTerminationRequest: () => true,
      }),
    [apply, zoomAt],
  );

  // Web: wheel pans, ctrl/cmd + wheel (and trackpad pinch) zooms.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = container.current as unknown as {
      addEventListener?: (type: string, fn: (e: WheelLike) => void, opts?: unknown) => void;
      removeEventListener?: (type: string, fn: (e: WheelLike) => void) => void;
      getBoundingClientRect?: () => { left: number; top: number };
    } | null;
    if (!node?.addEventListener) return;
    const onWheel = (e: WheelLike) => {
      e.preventDefault();
      const box = node.getBoundingClientRect?.() ?? { left: 0, top: 0 };
      if (e.ctrlKey || e.metaKey) {
        zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - box.left, e.clientY - box.top);
      } else {
        api.panBy(-e.deltaX, -e.deltaY);
      }
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener?.("wheel", onWheel);
  }, [api, zoomAt]);

  const onLayout = (e: LayoutChangeEvent) => {
    size.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
    container.current?.measureInWindow((x, y) => {
      origin.current = { x, y };
    });
    if (!measured.current && size.current.w > 10 && size.current.h > 10) {
      measured.current = true;
      if (pendingFit.current) {
        fitNow(pendingFit.current);
        pendingFit.current = null;
      }
    }
  };

  return (
    <ViewportContext.Provider value={api}>
      <View
        ref={container}
        onLayout={onLayout}
        style={[
          { flex: 1, overflow: "hidden", backgroundColor: background },
          // Web: a mouse drag must pan, never start a text selection (which swallows mouse moves).
          Platform.OS === "web" ? ({ userSelect: "none", cursor: "grab" } as object) : null,
        ]}
        {...responder.panHandlers}
      >
        <Animated.View
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: WORLD,
            height: WORLD,
            transformOrigin: "0 0",
            transform: [{ translateX: tx }, { translateY: ty }, { scale: sc }],
          }}
        >
          {children}
        </Animated.View>
      </View>
    </ViewportContext.Provider>
  );
});

interface WheelLike {
  deltaX: number;
  deltaY: number;
  ctrlKey: boolean;
  metaKey: boolean;
  clientX: number;
  clientY: number;
  preventDefault(): void;
}

/**
 * Makes an element draggable in world units. On web a drag starts after a small move; on touch
 * devices it needs a long press, and a quick swipe pans the canvas instead.
 */
export function useDraggable(options: {
  enabled: boolean;
  onTap?(): void;
  onDrop(delta: Point): void;
  onDragChange?(dragging: boolean): void;
}) {
  const viewport = useContext(ViewportContext);
  const offset = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const [dragging, setDragging] = useState(false);
  const opts = useRef(options);
  opts.current = options;
  const state = useRef<{ mode: "pending" | "drag" | "pan"; timer: ReturnType<typeof setTimeout> | null; lastDx: number; lastDy: number }>({
    mode: "pending",
    timer: null,
    lastDx: 0,
    lastDy: 0,
  });

  const responder = useMemo(() => {
    const touch = Platform.OS !== "web";
    const startDrag = () => {
      state.current.mode = "drag";
      setDragging(true);
      opts.current.onDragChange?.(true);
    };
    const finish = (g: PanResponderGestureState | null) => {
      const s = state.current;
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      viewport?.setElementActive(false);
      if (s.mode === "drag" && g) {
        const scale = viewport?.scale() ?? 1;
        opts.current.onDrop({ x: g.dx / scale, y: g.dy / scale });
      } else if (s.mode === "pending" && g && Math.abs(g.dx) < MOVE_SLOP && Math.abs(g.dy) < MOVE_SLOP) {
        opts.current.onTap?.();
      }
      if (s.mode === "drag") opts.current.onDragChange?.(false);
      offset.setValue({ x: 0, y: 0 });
      setDragging(false);
      s.mode = "pending";
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        const s = state.current;
        s.mode = "pending";
        s.lastDx = 0;
        s.lastDy = 0;
        viewport?.setElementActive(true);
        if (touch && opts.current.enabled) s.timer = setTimeout(startDrag, LONG_PRESS_MS);
      },
      onPanResponderMove: (_e, g) => {
        const s = state.current;
        const moved = Math.abs(g.dx) > MOVE_SLOP || Math.abs(g.dy) > MOVE_SLOP;
        if (s.mode === "pending" && moved) {
          if (s.timer) clearTimeout(s.timer);
          s.timer = null;
          if (!touch && opts.current.enabled) startDrag();
          else s.mode = "pan";
        }
        if (s.mode === "drag") {
          const scale = viewport?.scale() ?? 1;
          offset.setValue({ x: g.dx / scale, y: g.dy / scale });
        } else if (s.mode === "pan") {
          viewport?.panBy(g.dx - s.lastDx, g.dy - s.lastDy);
        }
        s.lastDx = g.dx;
        s.lastDy = g.dy;
      },
      onPanResponderRelease: (_e, g) => finish(g),
      onPanResponderTerminate: () => finish(null),
      onPanResponderTerminationRequest: () => state.current.mode !== "drag",
    });
  }, [viewport, offset]);

  return { panHandlers: responder.panHandlers, offset, dragging };
}
