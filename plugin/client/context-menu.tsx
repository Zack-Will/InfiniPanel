import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { CardColor, CardKind, Point } from "../shared/model";
import { swatchLabel, useLang } from "./i18n";
import { clampContextMenuPosition } from "./layout";
import { CARD_COLORS, cardSwatch, chromeSurface, withAlpha } from "./theme-tokens";
import { attachWebContextMenu, attachWebOutsidePointerDown, webCursor, webGlass, webShadow } from "./web";

export type ContextMenuEntry =
  | {
      kind: "item";
      id: string;
      icon: string;
      label: string;
      hint?: string;
      tone?: "default" | "accent" | "danger";
      disabled?: boolean;
      onPress(): void;
    }
  | {
      kind: "swatches";
      id: string;
      activeColor?: CardColor | null;
      cardKind?: CardKind;
      onPick(color: CardColor): void;
    }
  | { kind: "divider"; id: string };

export interface ContextMenuHeader {
  icon: string;
  title: string;
  badge?: string;
  tint?: string;
}

const DEFAULT_MENU_W = 236;

function estimateMenuHeight(header: ContextMenuHeader | null | undefined, items: readonly ContextMenuEntry[]): number {
  let h = 14;
  if (header) h += 32;
  for (const item of items) {
    if (item.kind === "divider") h += 9;
    else if (item.kind === "swatches") h += 34;
    else h += 32;
  }
  return Math.max(60, h);
}

/**
 * Floating Apple Freeform–style canvas right-click context menu.
 * Automatically flips/clamps within viewport bounds and dismisses on outside pointer-down or Esc.
 */
export function CanvasContextMenu({
  theme,
  open,
  anchor,
  viewportSize,
  header,
  items,
  onClose,
}: {
  theme: PluginTheme;
  open: boolean;
  anchor: Point;
  viewportSize: { w: number; h: number };
  header?: ContextMenuHeader | null;
  items: readonly ContextMenuEntry[];
  onClose(): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const glass = chromeSurface(theme);
  const menuRef = useRef<View | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [measured, setMeasured] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setMeasured(null);
      return;
    }
    const offOutside = attachWebOutsidePointerDown(menuRef.current, () => onCloseRef.current());
    const offCtx = attachWebContextMenu(menuRef.current, () => {}, { stopPropagation: true, allowEditable: true });
    return () => {
      offOutside();
      offCtx();
    };
  }, [open]);

  if (!open || items.length === 0) return null;

  const estSize = measured ?? { w: DEFAULT_MENU_W, h: estimateMenuHeight(header, items) };
  const pos = clampContextMenuPosition(anchor, estSize, viewportSize, 10);

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        zIndex: 110,
      }}
    >
      {Platform.OS !== "web" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={L("Dismiss menu", "关闭菜单")}
          onPress={onClose}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
        />
      ) : null}

      <View
        ref={menuRef}
        onLayout={(e) => {
          const w = Math.ceil(e.nativeEvent.layout.width);
          const h = Math.ceil(e.nativeEvent.layout.height);
          if (w > 0 && h > 0 && (!measured || Math.abs(measured.w - w) > 2 || Math.abs(measured.h - h) > 2)) {
            setMeasured({ w, h });
          }
        }}
        style={[
          {
            position: "absolute",
            left: pos.x,
            top: pos.y,
            width: DEFAULT_MENU_W,
            maxHeight: Math.max(180, viewportSize.h - 24),
            borderRadius: 13,
            borderWidth: 1,
            borderColor: glass.border,
            backgroundColor: glass.bg,
            padding: 5,
            gap: 1,
          },
          webGlass(18),
          webShadow("lg"),
        ]}
      >
        {header ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 8,
              paddingTop: 4,
              paddingBottom: 6,
              marginBottom: 2,
              borderBottomWidth: 1,
              borderBottomColor: withAlpha(c.border, 0.7),
            }}
          >
            <Icon name={header.icon} size={12.5} color={header.tint ?? c.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600", flex: 1 }}>
              {header.title}
            </Text>
            {header.badge ? (
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 999,
                  backgroundColor: withAlpha(c.foreground, 0.08),
                  borderWidth: 1,
                  borderColor: withAlpha(c.foreground, 0.14),
                }}
              >
                <Text style={{ color: c.foregroundMuted, fontSize: 10, fontWeight: "500" }}>{header.badge}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <ScrollView
          style={{ maxHeight: Math.max(140, viewportSize.h - (header ? 68 : 32)) }}
          contentContainerStyle={{ gap: 1 }}
          showsVerticalScrollIndicator={false}
        >
        {items.map((entry) => {
          if (entry.kind === "divider") {
            return <View key={entry.id} style={{ height: 1, backgroundColor: withAlpha(c.border, 0.75), marginVertical: 4, marginHorizontal: 6 }} />;
          }
          if (entry.kind === "swatches") {
            return (
              <View
                key={entry.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  gap: 6,
                }}
              >
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{L("Color", "配色")}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {CARD_COLORS.map((col) => {
                    const sw = cardSwatch(theme, col, entry.cardKind);
                    const active = entry.activeColor === col;
                    return (
                      <Pressable
                        key={col}
                        accessibilityRole="button"
                        accessibilityLabel={L(`Color: ${swatchLabel(col, isZh)}`, `颜色：${swatchLabel(col, isZh)}`)}
                        onPress={() => {
                          entry.onPick(col);
                          onClose();
                        }}
                        style={[
                          {
                            width: 17,
                            height: 17,
                            borderRadius: 9,
                            backgroundColor: col === "default" ? c.surface2 : sw.swatch,
                            borderWidth: active ? 2 : 1,
                            borderColor: active ? c.foreground : withAlpha(c.border, 0.9),
                          },
                          webCursor("pointer"),
                        ]}
                      />
                    );
                  })}
                </View>
              </View>
            );
          }

          const iconColor =
            entry.tone === "danger"
              ? c.statusDanger
              : entry.tone === "accent"
                ? c.accent
                : c.foregroundMuted;
          const labelColor =
            entry.tone === "danger"
              ? c.statusDanger
              : entry.tone === "accent"
                ? c.accent
                : c.foreground;

          return (
            <Pressable
              key={entry.id}
              accessibilityRole="button"
              accessibilityLabel={entry.label}
              disabled={entry.disabled}
              onPress={() => {
                if (entry.disabled) return;
                onClose();
                entry.onPress();
              }}
              style={(state) => {
                const hovered = (state as { hovered?: boolean }).hovered === true && !entry.disabled;
                return [
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 9,
                    paddingHorizontal: 9,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: hovered
                      ? entry.tone === "danger"
                        ? withAlpha(c.statusDanger, 0.12)
                        : withAlpha(c.foreground, 0.08)
                      : "transparent",
                    opacity: entry.disabled ? 0.42 : 1,
                  },
                  webCursor(entry.disabled ? "default" : "pointer"),
                ];
              }}
            >
              <Icon name={entry.icon} size={13.5} color={iconColor} />
              <Text numberOfLines={1} style={{ color: labelColor, fontSize: 12.5, fontWeight: entry.tone === "accent" ? "600" : "400", flex: 1 }}>
                {entry.label}
              </Text>
              {entry.hint ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontVariant: ["tabular-nums"] }}>{entry.hint}</Text>
              ) : null}
            </Pressable>
          );
        })}
        </ScrollView>
      </View>
    </View>
  );
}
