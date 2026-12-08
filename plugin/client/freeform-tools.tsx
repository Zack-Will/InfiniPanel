import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Platform, Pressable, Text, View } from "react-native";
import type { CardColor } from "../shared/model";
import { swatchLabel, useLang } from "./i18n";
import { CARD_COLORS, cardSwatch, chromeSurface, withAlpha } from "./theme-tokens";
import { useViewportApi } from "./viewport";
import { attachWebDragHandle, webCursor, webGlass, webShadow } from "./web";

export const CARD_MIN_W = 190;
export const CARD_MAX_W = 640;
export const CARD_MIN_H = 68;
export const CARD_MAX_H = 520;

/**
 * Bottom-right Freeform resize handle for a selected card.
 * Reports live preview dimensions while dragging and commits final dimensions on release.
 */
export function CardResizeHandle({
  theme,
  width,
  height,
  aspectRatio,
  chromeWidth = 0,
  chromeHeight = 0,
  minWidth = CARD_MIN_W,
  minHeight = CARD_MIN_H,
  maxWidth = CARD_MAX_W,
  maxHeight = CARD_MAX_H,
  large = false,
  subtle = false,
  label,
  onPreview,
  onCommit,
  onDoubleClick,
}: {
  theme: PluginTheme;
  width: number;
  height: number;
  /** Optional natural aspect ratio (imgW / imgH) to preserve while resizing image cards. */
  aspectRatio?: number | null;
  chromeWidth?: number;
  chromeHeight?: number;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  /** Larger grip for far zoom or workspace corners. */
  large?: boolean;
  /** Quiet resting appearance until hovered (used for always-available workspace resize corner). */
  subtle?: boolean;
  label?: string;
  onPreview(size: { w: number; h: number } | null): void;
  onCommit(size: { w: number; h: number }): void;
  onDoubleClick?(): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const viewport = useViewportApi();
  const handleRef = useRef<View | null>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const sizeRef = useRef({ w: width, h: height });
  sizeRef.current = { w: width, h: height };
  const limitsRef = useRef({ aspectRatio, chromeWidth, chromeHeight, minWidth, minHeight, maxWidth, maxHeight });
  limitsRef.current = { aspectRatio, chromeWidth, chromeHeight, minWidth, minHeight, maxWidth, maxHeight };
  const start = useRef({ w: width, h: height });
  const latest = useRef({ w: width, h: height });
  const callbacks = useRef({ onPreview, onCommit, onDoubleClick });
  callbacks.current = { onPreview, onCommit, onDoubleClick };
  const [hovered, setHovered] = useState(false);

  const clampSize = (w: number, h: number) => {
    const lim = limitsRef.current;
    if (lim.aspectRatio && lim.aspectRatio > 0) {
      let nextW = Math.max(lim.minWidth, Math.min(lim.maxWidth, Math.round(w)));
      let imgH = (nextW - lim.chromeWidth) / lim.aspectRatio;
      let nextH = Math.round(imgH + lim.chromeHeight);
      if (nextH > lim.maxHeight) {
        nextH = lim.maxHeight;
        nextW = Math.max(lim.minWidth, Math.min(lim.maxWidth, Math.round((nextH - lim.chromeHeight) * lim.aspectRatio + lim.chromeWidth)));
      } else if (nextH < lim.minHeight) {
        nextH = lim.minHeight;
        nextW = Math.max(lim.minWidth, Math.min(lim.maxWidth, Math.round((nextH - lim.chromeHeight) * lim.aspectRatio + lim.chromeWidth)));
      }
      return { w: nextW, h: nextH };
    }
    return {
      w: Math.max(lim.minWidth, Math.min(lim.maxWidth, Math.round(w))),
      h: Math.max(lim.minHeight, Math.min(lim.maxHeight, Math.round(h))),
    };
  };

  // Claim responder on all platforms so parent Viewport never pans/selects when grabbing the corner.
  // On web, real DOM pointer events via attachWebDragHandle drive the drag; on mobile, PanResponder drives it.
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => true,
        onPanResponderGrant: () => {
          if (Platform.OS === "web") return;
          start.current = { ...sizeRef.current };
          latest.current = { ...sizeRef.current };
          viewportRef.current?.setElementActive(true);
        },
        onPanResponderMove: (_e, g) => {
          if (Platform.OS === "web") return;
          const scale = viewportRef.current?.scale() ?? 1;
          const next = clampSize(start.current.w + g.dx / scale, start.current.h + g.dy / scale);
          latest.current = next;
          callbacks.current.onPreview(next);
        },
        onPanResponderRelease: () => {
          if (Platform.OS === "web") return;
          viewportRef.current?.setElementActive(false);
          callbacks.current.onPreview(null);
          if (latest.current.w !== start.current.w || latest.current.h !== start.current.h) {
            callbacks.current.onCommit(latest.current);
          }
        },
        onPanResponderTerminate: () => {
          if (Platform.OS === "web") return;
          viewportRef.current?.setElementActive(false);
          callbacks.current.onPreview(null);
        },
        onPanResponderTerminationRequest: () => false,
      }),
    [],
  );

  useEffect(
    () =>
      attachWebDragHandle(handleRef.current, {
        cursor: "nwse-resize",
        onStart: () => {
          start.current = { ...sizeRef.current };
          latest.current = { ...sizeRef.current };
          viewportRef.current?.setElementActive(true);
        },
        onMove: (dx, dy) => {
          const scale = viewportRef.current?.scale() ?? 1;
          const next = clampSize(start.current.w + dx / scale, start.current.h + dy / scale);
          latest.current = next;
          callbacks.current.onPreview(next);
        },
        onEnd: () => {
          viewportRef.current?.setElementActive(false);
          callbacks.current.onPreview(null);
          if (latest.current.w !== start.current.w || latest.current.h !== start.current.h) {
            callbacks.current.onCommit(latest.current);
          }
        },
        onHoverChange: setHovered,
        onDoubleClick: () => callbacks.current.onDoubleClick?.(),
      }),
    [],
  );

  const boxSize = large ? 24 : 18;
  const glyphSize = large ? 8 : 6;
  const offset = large ? -6 : -5;
  const activeBorder = subtle && !hovered ? withAlpha(c.foregroundMuted, 0.5) : c.accent;
  const activeBg = subtle && !hovered ? withAlpha(c.surface0, 0.85) : c.surface0;

  return (
    <View
      ref={handleRef}
      {...responder.panHandlers}
      accessibilityRole="adjustable"
      accessibilityLabel={label ?? L("Drag to resize card", "拖动调整卡片大小")}
      style={[
        {
          position: "absolute",
          right: offset,
          bottom: offset,
          width: boxSize,
          height: boxSize,
          borderRadius: large ? 7 : 6,
          borderWidth: 1.5,
          borderColor: activeBorder,
          backgroundColor: activeBg,
          opacity: subtle && !hovered ? 0.6 : 1,
          alignItems: "center",
          justifyContent: "center",
          zIndex: 42,
        },
        webCursor("nwse-resize"),
      ]}
    >
      <View
        pointerEvents="none"
        style={{
          width: glyphSize,
          height: glyphSize,
          borderRightWidth: large ? 2 : 1.5,
          borderBottomWidth: large ? 2 : 1.5,
          borderColor: activeBorder,
          borderBottomRightRadius: 1,
        }}
      />
    </View>
  );
}

/** Floating Freeform bar shown when multiple cards or regions are marquee-selected. */
export function MultiSelectBar({
  theme,
  compact,
  cardCount,
  regionCount,
  onBatchRecolor,
  onAlignLeft,
  onAlignTop,
  onStackVertical,
  onGroupSection,
  onBatchDeleteCards,
  onClear,
}: {
  theme: PluginTheme;
  compact: boolean;
  cardCount: number;
  regionCount: number;
  onBatchRecolor(color: CardColor): void;
  onAlignLeft(): void;
  onAlignTop(): void;
  onStackVertical(): void;
  onGroupSection(): void;
  onBatchDeleteCards(): void;
  onClear(): void;
}) {
  const total = cardCount + regionCount;
  const { isZh, L } = useLang();
  if (total < 2) return null;
  const c = theme.colors;
  const glass = chromeSurface(theme);

  const btn = (icon: string, label: string, onPress: () => void, danger?: boolean) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      onPress={onPress}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 8,
          backgroundColor: danger ? withAlpha(c.statusDanger, 0.14) : withAlpha(c.foreground, 0.06),
        },
        webCursor("pointer"),
      ]}
    >
      <Icon name={icon} size={13} color={danger ? c.statusDanger : c.foreground} />
      <Text style={{ color: danger ? c.statusDanger : c.foreground, fontSize: 12, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: compact ? 70 : 18,
        alignItems: "center",
        zIndex: 72,
      }}
    >
      <View
        style={[
          {
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: withAlpha(c.accent, 0.55),
            backgroundColor: glass.bg,
          },
          webGlass(14),
          webShadow("lg"),
        ]}
      >
        <Text style={{ color: c.accent, fontSize: 12.5, fontWeight: "700", marginRight: 2 }}>
          {L(`${total} selected`, `已选 ${total} 项`)}
        </Text>

        {cardCount > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {CARD_COLORS.map((col) => {
              const sw = cardSwatch(theme, col);
              return (
                <Pressable
                  key={col}
                  accessibilityRole="button"
                  accessibilityLabel={L(`Recolor: ${swatchLabel(col, isZh)}`, `批量换色：${swatchLabel(col, isZh)}`)}
                  onPress={() => onBatchRecolor(col)}
                  style={[
                    {
                      width: 16,
                      height: 16,
                      borderRadius: 8,
                      backgroundColor: col === "default" ? c.surface2 : sw.swatch,
                      borderWidth: 1,
                      borderColor: withAlpha(c.foreground, 0.35),
                    },
                    webCursor("pointer"),
                  ]}
                />
              );
            })}
          </View>
        ) : null}

        <View style={{ width: 1, height: 16, backgroundColor: c.border, marginHorizontal: 2 }} />
        {btn("AlignLeft", L("Align left", "左对齐"), onAlignLeft)}
        {btn("ArrowUp", L("Align top", "顶对齐"), onAlignTop)}
        {btn("ListTree", L("Stack", "纵排整理"), onStackVertical)}
        {regionCount > 0 ? btn("Layers", L("Group section", "归入新分区"), onGroupSection) : null}
        {cardCount > 0 ? btn("Trash2", L(`Delete ${cardCount}`, `删 ${cardCount} 卡片`), onBatchDeleteCards, true) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={L("Clear selection", "取消多选")}
          onPress={onClear}
          style={[{ padding: 4, marginLeft: 2 }, webCursor("pointer")]}
        >
          <Icon name="X" size={14} color={c.foregroundMuted} />
        </Pressable>
      </View>
    </View>
  );
}

/** Floating prompt pill when user is picking the destination of a custom Freeform connector. */
export function ConnectingBanner({
  theme,
  fromLabel,
  onCancel,
}: {
  theme: PluginTheme;
  fromLabel: string;
  onCancel(): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const glass = chromeSurface(theme);
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: 64,
        left: 16,
        right: 16,
        alignItems: "center",
        zIndex: 76,
      }}
    >
      <View
        style={[
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderRadius: 999,
            borderWidth: 1.5,
            borderColor: c.accent,
            backgroundColor: glass.bg,
          },
          webGlass(14),
          webShadow("md"),
        ]}
      >
        <Icon name="Link2" size={14} color={c.accent} />
        <Text style={{ color: c.foreground, fontSize: 12.5 }}>
          {L(`Connecting from "${fromLabel}": click a target card or workspace`, `从「${fromLabel}」连线：点击目标卡片或工作区完成连接`)}
        </Text>
        <Pressable accessibilityRole="button" onPress={onCancel} style={webCursor("pointer")}>
          <Text style={{ color: c.accent, fontSize: 12.5, fontWeight: "600" }}>{L("Cancel", "取消")}</Text>
        </Pressable>
      </View>
    </View>
  );
}
