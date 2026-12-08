import type { PluginTheme } from "@getpaseo/plugin";
import { useMemo, useRef, useState } from "react";
import { PanResponder, Platform, Pressable, Text, View } from "react-native";

export type PaletteKind = "note" | "link" | "todo" | "workspace";

const ITEMS: { kind: PaletteKind; icon: string; label: string; hint: string }[] = [
  { kind: "workspace", icon: "▢", label: "工作区", hint: "新建 Paseo 工作区" },
  { kind: "note", icon: "📝", label: "便签", hint: "文字备注" },
  { kind: "todo", icon: "☐", label: "待办", hint: "可勾选" },
  { kind: "link", icon: "🔗", label: "链接", hint: "外部网址" },
];

const DRAG_SLOP = 6;

function PaletteItem({
  item,
  theme,
  onGhost,
  onDrop,
  onTap,
}: {
  item: (typeof ITEMS)[number];
  theme: PluginTheme;
  onGhost(ghost: { kind: PaletteKind; pageX: number; pageY: number } | null): void;
  onDrop(kind: PaletteKind, pageX: number, pageY: number): void;
  onTap(kind: PaletteKind): void;
}) {
  const c = theme.colors;
  const moved = useRef(false);
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          moved.current = false;
        },
        onPanResponderMove: (e, g) => {
          if (!moved.current && Math.hypot(g.dx, g.dy) < DRAG_SLOP) return;
          moved.current = true;
          onGhost({ kind: item.kind, pageX: e.nativeEvent.pageX, pageY: e.nativeEvent.pageY });
        },
        onPanResponderRelease: (e) => {
          onGhost(null);
          if (moved.current) onDrop(item.kind, e.nativeEvent.pageX, e.nativeEvent.pageY);
          else onTap(item.kind);
        },
        onPanResponderTerminate: () => onGhost(null),
        onPanResponderTerminationRequest: () => false,
      }),
    [item.kind, onGhost, onDrop, onTap],
  );
  return (
    <View
      {...responder.panHandlers}
      accessibilityRole="button"
      accessibilityLabel={`添加${item.label}：拖到画布上，或点击添加到视图中央`}
      style={[
        { alignItems: "center", gap: 3, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 },
        Platform.OS === "web" ? ({ cursor: "grab", userSelect: "none" } as object) : null,
      ]}
    >
      <Text style={{ fontSize: 18, color: c.foreground }}>{item.icon}</Text>
      <Text style={{ fontSize: 11, color: c.foreground }}>{item.label}</Text>
    </View>
  );
}

export function Palette({
  theme,
  compact,
  onDrop,
  onTap,
}: {
  theme: PluginTheme;
  compact: boolean;
  onDrop(kind: PaletteKind, pageX: number, pageY: number): void;
  onTap(kind: PaletteKind): void;
}) {
  const c = theme.colors;
  const [open, setOpen] = useState(!compact);
  const [ghost, setGhost] = useState<{ kind: PaletteKind; pageX: number; pageY: number } | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const container = useRef<View>(null);

  const ghostItem = ghost ? ITEMS.find((i) => i.kind === ghost.kind) : null;
  return (
    <View
      ref={container}
      onLayout={() => container.current?.measureInWindow((x, y) => (origin.current = { x, y }))}
      style={{ width: open ? 76 : 36, borderLeftWidth: 1, borderLeftColor: c.border, backgroundColor: c.surface0, padding: 6, gap: 8, zIndex: 50, overflow: "visible" }}
    >
      <Pressable accessibilityRole="button" accessibilityLabel={open ? "收起元素栏" : "展开元素栏"} onPress={() => setOpen(!open)} style={{ alignItems: "center", paddingVertical: 4 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{open ? "元素 ›" : "‹"}</Text>
      </Pressable>
      {open
        ? ITEMS.map((item) => (
            <PaletteItem
              key={item.kind}
              item={item}
              theme={theme}
              onGhost={(g) => {
                container.current?.measureInWindow((x, y) => (origin.current = { x, y }));
                setGhost(g);
              }}
              onDrop={onDrop}
              onTap={onTap}
            />
          ))
        : null}
      {open ? <Text style={{ color: c.foregroundMuted, fontSize: 10, textAlign: "center" }}>拖到画布，或点击添加</Text> : null}
      {ghost && ghostItem ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: ghost.pageX - origin.current.x - 40,
            top: ghost.pageY - origin.current.y - 20,
            width: 110,
            paddingVertical: 8,
            paddingHorizontal: 10,
            borderRadius: 10,
            borderWidth: 1.5,
            borderStyle: "dashed",
            borderColor: c.accent,
            backgroundColor: c.surface2,
            opacity: 0.92,
          }}
        >
          <Text style={{ color: c.foreground, fontSize: 12 }}>
            {ghostItem.icon} {ghostItem.label}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
