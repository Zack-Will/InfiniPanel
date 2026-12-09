import { Icon } from "@getpaseo/plugin/client/ui";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Animated,
  PanResponder,
  Platform,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PanResponderGestureState,
} from "react-native";
import type { Point } from "../shared/model";
import type { WheelMode } from "../shared/wheel";
import { useLang } from "./i18n";
import type { Rect } from "./layout";
import { withAlpha } from "./theme-tokens";
import { attachWebContextMenu, attachWebImageDrop, attachWheelListener, dotGridStyle, elementRelativePoint, webCursor, webGlass, webShadow } from "./web";

export type ZoomLevel = "far" | "mid" | "near";
export type CanvasToolMode = "pan" | "select";

export const MIN_SCALE = 0.18;
/** World size in canvas units, centered at WORLD_ORIGIN so all 4 quadrants (including negative coords) work seamlessly. */
export const WORLD = 40000;
export const WORLD_ORIGIN = WORLD / 2;
export const WORLD_MIN = -WORLD_ORIGIN + 1000;
export const WORLD_MAX = WORLD_ORIGIN - 1000;
export const MAX_SCALE = 2.2;
const FAR_BELOW = 0.45;
const NEAR_ABOVE = 1.25;
const LONG_PRESS_MS = 320;
const MOVE_SLOP = 6;

export function zoomLevelOf(scale: number): ZoomLevel {
  if (scale < FAR_BELOW) return "far";
  if (scale > NEAR_ABOVE) return "near";
  return "mid";
}

export interface ViewState {
  x: number;
  y: number;
  scale: number;
}

interface ViewportApi {
  scale(): number;
  panBy(dx: number, dy: number): void;
  setElementActive(active: boolean): void;
  /** Shared live drag offset per workspace region, so anchored cards glide smoothly with their region. */
  regionDragOffset(workspaceId: string): Animated.ValueXY;
}

const ViewportContext = createContext<ViewportApi | null>(null);

export function useViewportApi(): ViewportApi | null {
  return useContext(ViewportContext);
}

export function useRegionDragOffset(workspaceId: string | null): Animated.ValueXY | null {
  const viewport = useContext(ViewportContext);
  if (!viewport || !workspaceId) return null;
  return viewport.regionDragOffset(workspaceId);
}

export interface ViewportHandle {
  setView(view: ViewState): void;
  getView(): ViewState;
  /** Fit a world rect into the viewport. Deferred until measured. */
  fit(rect: Rect): void;
  /** Center and comfortably zoom onto a specific rect (e.g. jump from Outline/Search/Inbox). */
  focusRect(rect: Rect, maxScale?: number): void;
  /** Zoom around viewport center by a relative factor. */
  zoomBy(factor: number): void;
  /** Zoom around viewport center to an absolute scale (e.g. 1.0). */
  zoomTo(scale: number): void;
  /** Window (page) coordinates -> world coordinates, or null when outside the viewport. */
  pageToWorld(pageX: number, pageY: number): Point | null;
  /** Viewport client coordinates (web DOM events) -> local screen & world coordinates. */
  clientToCanvas(clientX: number, clientY: number): { screen: Point; world: Point } | null;
  /** World point at the center of the viewport. */
  centerWorld(): Point;
  /** Current viewport dimensions in CSS px. */
  viewportSize(): { w: number; h: number };
  /** Underlying 1:1 world-coordinate content View ref (used on web for WYSIWYG canvas snapshots). */
  worldNode(): unknown;
}

interface Props {
  children: ReactNode;
  background: string;
  dotColor?: string;
  accentColor?: string;
  toolMode?: CanvasToolMode;
  wheelMode?: WheelMode;
  onZoomLevel(level: ZoomLevel): void;
  onScale?(scale: number): void;
  /** Called after a gesture changes the view (debounce persistence on caller side). */
  onViewChange?(view: ViewState): void;
  /** Called when the user clicks/taps empty canvas background without dragging. */
  onBackgroundTap?(): void;
  /** Called when the user right-clicks anywhere on the canvas viewport (web). */
  onContextMenu?(info: { screen: Point; world: Point }): void;
  /** Called when a marquee drag finishes in select mode (or Shift+drag on web). */
  onMarqueeSelect?(worldRect: Rect): void;
  /** Enables external desktop/browser image drag-and-drop onto the canvas on web. */
  imageDropEnabled?: boolean;
  /** Called when image files are dropped onto the canvas, with exact canvas world coordinates. */
  onImageDrop?(files: readonly unknown[], worldPoint: Point): void;
}

function isPrimaryPointer(e: GestureResponderEvent): boolean {
  const btn = (e.nativeEvent as unknown as { button?: number }).button;
  return btn === undefined || btn === 0;
}

function clampScale(s: number) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

function distance(touches: readonly { pageX: number; pageY: number }[]) {
  const [a, b] = touches;
  return Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
}

export const Viewport = forwardRef<ViewportHandle, Props>(function Viewport(
  {
    children,
    background,
    dotColor,
    accentColor = "#7aa2f7",
    toolMode = "pan",
    wheelMode = "pan",
    onZoomLevel,
    onScale,
    onViewChange,
    onBackgroundTap,
    onContextMenu,
    onMarqueeSelect,
    imageDropEnabled = false,
    onImageDrop,
  },
  handle,
) {
  const { L } = useLang();
  const initialView: ViewState = { x: 40, y: 88, scale: 0.85 };
  const tx = useRef(new Animated.Value(initialView.x - WORLD_ORIGIN * initialView.scale)).current;
  const ty = useRef(new Animated.Value(initialView.y - WORLD_ORIGIN * initialView.scale)).current;
  const sc = useRef(new Animated.Value(initialView.scale)).current;
  const view = useRef<ViewState>(initialView);
  const [gridView, setGridView] = useState<ViewState>(view.current);
  const gridFrame = useRef<ReturnType<typeof setTimeout> | null>(null);
  const size = useRef({ w: 1, h: 1 });
  const origin = useRef({ x: 0, y: 0 });
  const container = useRef<View>(null);
  const worldContent = useRef<View>(null);
  const level = useRef<ZoomLevel>(zoomLevelOf(0.85));
  const elementActive = useRef(false);
  const measured = useRef(false);
  const pendingFit = useRef<Rect | null>(null);
  const [panning, setPanning] = useState(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [dropOverlay, setDropOverlay] = useState<{ x: number; y: number } | null>(null);

  const toolModeRef = useRef<CanvasToolMode>(toolMode);
  toolModeRef.current = toolMode;
  const wheelModeRef = useRef<WheelMode>(wheelMode);
  wheelModeRef.current = wheelMode;
  const onBackgroundTapRef = useRef(onBackgroundTap);
  onBackgroundTapRef.current = onBackgroundTap;
  const onContextMenuRef = useRef(onContextMenu);
  onContextMenuRef.current = onContextMenu;
  const onMarqueeRef = useRef(onMarqueeSelect);
  onMarqueeRef.current = onMarqueeSelect;
  const onImageDropRef = useRef(onImageDrop);
  onImageDropRef.current = onImageDrop;

  const regionOffsets = useRef(new Map<string, Animated.ValueXY>());
  const regionDragOffset = useCallback((workspaceId: string) => {
    let v = regionOffsets.current.get(workspaceId);
    if (!v) {
      v = new Animated.ValueXY({ x: 0, y: 0 });
      regionOffsets.current.set(workspaceId, v);
    }
    return v;
  }, []);

  useEffect(() => {
    return () => {
      if (gridFrame.current) clearTimeout(gridFrame.current);
    };
  }, []);

  const scheduleGridUpdate = useCallback(() => {
    if (Platform.OS !== "web" || !dotColor) return;
    if (gridFrame.current) return;
    gridFrame.current = setTimeout(() => {
      gridFrame.current = null;
      setGridView({ ...view.current });
    }, 16);
  }, [dotColor]);

  const apply = useCallback(
    (next: ViewState) => {
      view.current = next;
      tx.setValue(next.x - WORLD_ORIGIN * next.scale);
      ty.setValue(next.y - WORLD_ORIGIN * next.scale);
      sc.setValue(next.scale);
      scheduleGridUpdate();
      const nextLevel = zoomLevelOf(next.scale);
      if (nextLevel !== level.current) {
        level.current = nextLevel;
        onZoomLevel(nextLevel);
      }
      onScale?.(next.scale);
      onViewChange?.(next);
    },
    [tx, ty, sc, scheduleGridUpdate, onZoomLevel, onScale, onViewChange],
  );

  const fitNow = useCallback(
    (rect: Rect, maxScale = 1, minReadable = 0.5) => {
      const padTop = 84;
      const padX = 56;
      const padBottom = 72;
      const availW = Math.max(120, size.current.w - padX * 2);
      const availH = Math.max(120, size.current.h - padTop - padBottom);
      const raw = Math.min(availW / Math.max(rect.w, 1), availH / Math.max(rect.h, 1));
      const scale = clampScale(Math.min(maxScale, Math.max(minReadable, raw)));
      const fits = raw >= minReadable;
      const x = fits ? padX + (availW - rect.w * scale) / 2 - rect.x * scale : padX - rect.x * scale;
      const y = fits ? padTop + (availH - rect.h * scale) / 2 - rect.y * scale : padTop - rect.y * scale;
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
      zoomTo: (target) => {
        const clamped = clampScale(target);
        zoomAt(clamped / view.current.scale, size.current.w / 2, size.current.h / 2);
      },
      fit: (rect) => {
        if (measured.current) fitNow(rect, 1, 0.5);
        else pendingFit.current = rect;
      },
      focusRect: (rect, maxScale = 1.05) => {
        if (measured.current) fitNow(rect, maxScale, 0.35);
        else pendingFit.current = rect;
      },
      pageToWorld: (pageX, pageY) => {
        const sx = pageX - origin.current.x;
        const sy = pageY - origin.current.y;
        if (sx < 0 || sy < 0 || sx > size.current.w || sy > size.current.h) return null;
        const v = view.current;
        return { x: (sx - v.x) / v.scale, y: (sy - v.y) / v.scale };
      },
      clientToCanvas: (clientX, clientY) => {
        const local = elementRelativePoint(container.current, clientX, clientY);
        const screen = local ?? { x: clientX - origin.current.x, y: clientY - origin.current.y };
        const v = view.current;
        return {
          screen,
          world: { x: (screen.x - v.x) / v.scale, y: (screen.y - v.y) / v.scale },
        };
      },
      centerWorld: () => {
        const v = view.current;
        return { x: (size.current.w / 2 - v.x) / v.scale, y: (size.current.h / 2 - v.y) / v.scale };
      },
      viewportSize: () => ({ ...size.current }),
      worldNode: () => worldContent.current,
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
      regionDragOffset,
    }),
    [apply, regionDragOffset],
  );

  // Background gesture: pan / pinch, or marquee selection in select mode (or Shift+drag on web).
  const gesture = useRef({
    startX: 0,
    startY: 0,
    pinchDist: 0,
    pinchScale: 1,
    moved: false,
    selecting: false,
    anchorX: 0,
    anchorY: 0,
    lastBox: null as Rect | null,
  });

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: (e: GestureResponderEvent) => isPrimaryPointer(e),
        onMoveShouldSetPanResponderCapture: (e: GestureResponderEvent, g: PanResponderGestureState) =>
          isPrimaryPointer(e) &&
          !elementActive.current &&
          (e.nativeEvent.touches.length >= 2 || Math.abs(g.dx) > MOVE_SLOP || Math.abs(g.dy) > MOVE_SLOP),
        onPanResponderGrant: (e) => {
          const shiftHeld = Boolean((e.nativeEvent as unknown as { shiftKey?: boolean }).shiftKey);
          const selecting = (toolModeRef.current === "select" || shiftHeld) && e.nativeEvent.touches.length <= 1;
          const sx = e.nativeEvent.pageX - origin.current.x;
          const sy = e.nativeEvent.pageY - origin.current.y;
          gesture.current = {
            startX: view.current.x,
            startY: view.current.y,
            pinchDist: 0,
            pinchScale: view.current.scale,
            moved: false,
            selecting,
            anchorX: sx,
            anchorY: sy,
            lastBox: null,
          };
          if (!selecting) setPanning(true);
        },
        onPanResponderMove: (e, g) => {
          const touches = e.nativeEvent.touches;
          if (Math.abs(g.dx) > MOVE_SLOP || Math.abs(g.dy) > MOVE_SLOP) gesture.current.moved = true;

          if (gesture.current.selecting && touches.length <= 1) {
            const curX = e.nativeEvent.pageX - origin.current.x;
            const curY = e.nativeEvent.pageY - origin.current.y;
            const box: Rect = {
              x: Math.min(gesture.current.anchorX, curX),
              y: Math.min(gesture.current.anchorY, curY),
              w: Math.abs(curX - gesture.current.anchorX),
              h: Math.abs(curY - gesture.current.anchorY),
            };
            gesture.current.lastBox = box;
            setMarquee(box);
            return;
          }

          if (touches.length >= 2) {
            gesture.current.moved = true;
            gesture.current.selecting = false;
            setMarquee(null);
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
            return;
          }
          if (gesture.current.pinchDist) {
            gesture.current.pinchDist = 0;
            gesture.current.startX = view.current.x - g.dx;
            gesture.current.startY = view.current.y - g.dy;
          }
          apply({ ...view.current, x: gesture.current.startX + g.dx, y: gesture.current.startY + g.dy });
        },
        onPanResponderRelease: () => {
          setPanning(false);
          const box = gesture.current.lastBox;
          const wasSelecting = gesture.current.selecting;
          setMarquee(null);
          gesture.current.lastBox = null;
          gesture.current.selecting = false;
          if (wasSelecting && box && (box.w > 8 || box.h > 8)) {
            const v = view.current;
            onMarqueeRef.current?.({
              x: (box.x - v.x) / v.scale,
              y: (box.y - v.y) / v.scale,
              w: box.w / v.scale,
              h: box.h / v.scale,
            });
          } else if (!gesture.current.moved) {
            onBackgroundTapRef.current?.();
          }
        },
        onPanResponderTerminate: () => {
          setPanning(false);
          setMarquee(null);
          gesture.current.lastBox = null;
          gesture.current.selecting = false;
        },
        onPanResponderTerminationRequest: () => !gesture.current.selecting,
      }),
    [apply, zoomAt],
  );

  // Web wheel/trackpad pan & zoom (DOM logic isolated in client/web.ts).
  useEffect(() => {
    return attachWheelListener(container.current, {
      getWheelMode: () => wheelModeRef.current,
      onPan: (dx, dy) => api.panBy(dx, dy),
      onZoom: (factor, x, y) => zoomAt(factor, x, y),
    });
  }, [api, zoomAt]);

  // Web right-click context menu on the canvas viewport (DOM logic isolated in client/web.ts).
  useEffect(() => {
    return attachWebContextMenu(container.current, ({ localX, localY }) => {
      const v = view.current;
      onContextMenuRef.current?.({
        screen: { x: localX, y: localY },
        world: { x: (localX - v.x) / v.scale, y: (localY - v.y) / v.scale },
      });
    });
  }, []);

  // Web external image file drag-and-drop onto canvas (DOM logic isolated in client/web.ts).
  useEffect(() => {
    if (!imageDropEnabled) {
      setDropOverlay(null);
      return;
    }
    return attachWebImageDrop(container.current, {
      onDragStateChange: (active, localX, localY) => {
        setDropOverlay(active ? { x: localX, y: localY } : null);
      },
      onDropFiles: (files, localX, localY) => {
        const v = view.current;
        const world: Point = { x: (localX - v.x) / v.scale, y: (localY - v.y) / v.scale };
        onImageDropRef.current?.(files, world);
      },
    });
  }, [imageDropEnabled]);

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

  const bgDotStyle = dotColor ? dotGridStyle(dotColor, gridView) : null;

  return (
    <ViewportContext.Provider value={api}>
      <View
        ref={container}
        onLayout={onLayout}
        style={[
          { flex: 1, overflow: "hidden", backgroundColor: background },
          bgDotStyle,
          webCursor(toolMode === "select" ? "crosshair" : panning ? "grabbing" : "grab"),
        ]}
        {...responder.panHandlers}
      >
        <Animated.View
          pointerEvents="box-none"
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
          <View
            ref={worldContent}
            pointerEvents="box-none"
            style={{
              position: "absolute",
              left: WORLD_ORIGIN,
              top: WORLD_ORIGIN,
              width: WORLD - WORLD_ORIGIN,
              height: WORLD - WORLD_ORIGIN,
              overflow: "visible",
            }}
          >
            {children}
          </View>
        </Animated.View>

        {/* Marquee selection overlay in viewport screen coordinates */}
        {marquee ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: marquee.x,
              top: marquee.y,
              width: marquee.w,
              height: marquee.h,
              borderRadius: 6,
              borderWidth: 1.5,
              borderColor: accentColor,
              backgroundColor: withAlpha(accentColor, 0.14),
              zIndex: 90,
            }}
          />
        ) : null}

        {/* External image drag-and-drop target overlay */}
        {dropOverlay ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 14,
              right: 14,
              bottom: 14,
              left: 14,
              borderRadius: 18,
              borderWidth: 2,
              borderStyle: "dashed",
              borderColor: accentColor,
              backgroundColor: withAlpha(accentColor, 0.08),
              alignItems: "center",
              justifyContent: "flex-start",
              paddingTop: 74,
              zIndex: 95,
            }}
          >
            <View
              style={[
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                  borderRadius: 999,
                  borderWidth: 1.5,
                  borderColor: accentColor,
                  backgroundColor: withAlpha(background, 0.92),
                },
                webGlass(12),
                webShadow("lg"),
              ]}
            >
              <Icon name="ImagePlus" size={16} color={accentColor} />
              <Text style={{ color: accentColor, fontSize: 13.5, fontWeight: "600" }}>
                {L("Drop images to place on canvas", "松开鼠标，将图片放置到画布中")}
              </Text>
            </View>
            <View
              style={{
                position: "absolute",
                left: Math.max(12, dropOverlay.x - 14 - 16),
                top: Math.max(12, dropOverlay.y - 14 - 16),
                width: 32,
                height: 32,
                borderRadius: 16,
                borderWidth: 2,
                borderColor: accentColor,
                backgroundColor: withAlpha(accentColor, 0.16),
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: accentColor }} />
            </View>
          </View>
        ) : null}
      </View>
    </ViewportContext.Provider>
  );
});

/**
 * Makes an element draggable in world units. On web a drag starts after a small move; on touch
 * devices it needs a long press, and a quick swipe pans the canvas instead.
 */
export function useDraggable(options: {
  enabled: boolean;
  onTap?(): void;
  onDrop(delta: Point): void;
  onDragMove?(delta: Point): void;
  onDragChange?(dragging: boolean): void;
  sharedOffset?: Animated.ValueXY | null;
}) {
  const viewport = useContext(ViewportContext);
  const localOffset = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const offset = options.sharedOffset ?? localOffset;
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
      onStartShouldSetPanResponder: (e) => isPrimaryPointer(e) && (opts.current.enabled || Boolean(opts.current.onTap)),
      onMoveShouldSetPanResponder: (e, g) =>
        isPrimaryPointer(e) && opts.current.enabled && (Math.abs(g.dx) > MOVE_SLOP || Math.abs(g.dy) > MOVE_SLOP),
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
          const worldDelta = { x: g.dx / scale, y: g.dy / scale };
          offset.setValue(worldDelta);
          opts.current.onDragMove?.(worldDelta);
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
