import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import type { SidecarStatus } from "../shared/contracts";
import type { AgentView, CardColor, Point } from "../shared/model";
import type { MasterStatus } from "../shared/orchestration";
import { AgentCard, Dot, toneColor } from "./agent-card";
import { ago, prettyModel } from "./format";
import {
  BUCKET_LABEL,
  G,
  workspaceTone,
  type ArchiveLayout,
  type BandLabel,
  type CardLayout,
  type Rect,
  type RegionLayout,
  type SectionLayout,
  type Tone,
  type TreeNode,
  type VisualLink,
} from "./layout";
import { CARD_COLORS, CARD_KIND_META, cardSwatch, chromeSurface, withAlpha } from "./theme-tokens";
import { useDraggable, useRegionDragOffset, type ZoomLevel } from "./viewport";
import { webCursor, webGlass, webShadow } from "./web";

export { Dot } from "./agent-card";

const TONE_ORDER: Tone[] = ["need", "fail", "run", "review", "idle", "archived"];
const TONE_LABEL: Record<Tone, string> = { need: "需介入", fail: "出错", run: "运行中", review: "待查看", idle: "空闲", archived: "已归档" };

function IconAction({
  theme,
  icon,
  label,
  onPress,
  tint,
  size = 14,
}: {
  theme: PluginTheme;
  icon: string;
  label: string;
  onPress(): void;
  tint?: string;
  size?: number;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={(e) => {
        (e as { stopPropagation?: () => void }).stopPropagation?.();
        onPress();
      }}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered === true;
        return [
          {
            width: 26,
            height: 26,
            borderRadius: 7,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: hovered ? withAlpha(c.foreground, 0.08) : "transparent",
          },
          webCursor("pointer"),
        ];
      }}
    >
      <Icon name={icon} size={size} color={tint ?? c.foregroundMuted} />
    </Pressable>
  );
}

function ToneCounts({ theme, tones }: { theme: PluginTheme; tones: Partial<Record<Tone, number>> }) {
  return (
    <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
      {TONE_ORDER.filter((t) => tones[t]).map((t) => (
        <View key={t} style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
          <Dot theme={theme} tone={t} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {tones[t]} {TONE_LABEL[t]}
          </Text>
        </View>
      ))}
    </View>
  );
}

function TreeEdges({ nodes, origin, color }: { nodes: TreeNode[]; origin: Point; color: string }) {
  return (
    <>
      {nodes
        .filter((n) => n.parentRect)
        .map((n) => {
          const p = n.parentRect!;
          const x = p.x - origin.x + 15;
          const yTop = p.y - origin.y + p.h;
          const yMid = n.rect.y - origin.y + 20;
          const targetX = n.rect.x - origin.x;
          return (
            <View key={`e-${n.agent.id}`} pointerEvents="none" style={{ position: "absolute", left: 0, top: 0 }}>
              <View style={{ position: "absolute", left: x, top: yTop, width: 1.5, height: Math.max(0, yMid - yTop), backgroundColor: color }} />
              <View style={{ position: "absolute", left: x, top: yMid, width: Math.max(0, targetX - x), height: 1.5, backgroundColor: color }} />
            </View>
          );
        })}
    </>
  );
}

// ---------- Visual connection wires (pure RN orthogonal segments, cross-platform) ----------

export const VisualLinksLayer = memo(function VisualLinksLayer({
  links,
  theme,
}: {
  links: VisualLink[];
  theme: PluginTheme;
}) {
  if (!links.length) return null;
  const c = theme.colors;
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, zIndex: 2 }}>
      {links.map((link) => {
        const stroke = link.kind === "dispatch" ? withAlpha(c.accent, 0.55) : withAlpha(c.statusWarning, 0.78);
        const midX = (link.from.x + link.to.x) / 2;
        const minY = Math.min(link.from.y, link.to.y);
        const dy = Math.abs(link.to.y - link.from.y);
        const x1 = Math.min(link.from.x, midX);
        const w1 = Math.abs(midX - link.from.x);
        const x2 = Math.min(midX, link.to.x);
        const w2 = Math.abs(link.to.x - midX);
        const styleType = link.kind === "dispatch" ? "dashed" : "dotted";
        return (
          <View key={link.id} style={{ position: "absolute", left: 0, top: 0 }}>
            {w1 > 1 ? (
              <View
                style={{
                  position: "absolute",
                  left: x1,
                  top: link.from.y,
                  width: w1,
                  height: 0,
                  borderTopWidth: 1.5,
                  borderStyle: styleType,
                  borderColor: stroke,
                }}
              />
            ) : null}
            {dy > 1 ? (
              <View
                style={{
                  position: "absolute",
                  left: midX,
                  top: minY,
                  width: 0,
                  height: dy,
                  borderLeftWidth: 1.5,
                  borderStyle: styleType,
                  borderColor: stroke,
                }}
              />
            ) : null}
            {w2 > 1 ? (
              <View
                style={{
                  position: "absolute",
                  left: x2,
                  top: link.to.y,
                  width: w2,
                  height: 0,
                  borderTopWidth: 1.5,
                  borderStyle: styleType,
                  borderColor: stroke,
                }}
              />
            ) : null}
            <View
              style={{
                position: "absolute",
                left: link.to.x - 3.5,
                top: link.to.y - 3.5,
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: stroke,
              }}
            />
          </View>
        );
      })}
    </View>
  );
});

// ---------- Thematic Section frame (Apple Freeform style grouping) ----------

export const SectionView = memo(function SectionView({
  layout,
  theme,
  zoom,
  onToggle,
  onEdit,
  onDrop,
}: {
  layout: SectionLayout;
  theme: PluginTheme;
  zoom: ZoomLevel;
  onToggle(sectionId: string): void;
  onEdit(sectionId: string): void;
  onDrop(key: string, delta: Point): void;
}) {
  const c = theme.colors;
  const { section, rect } = layout;
  const swatch = cardSwatch(theme, section.color ?? "default");
  const alert = Boolean(layout.tones.need || layout.tones.fail);
  const borderColor = alert ? c.statusWarning : section.color && section.color !== "default" ? swatch.border : withAlpha(c.foregroundMuted, 0.55);
  const drag = useDraggable({
    enabled: true,
    onTap: () => onToggle(section.id),
    onDrop: (d) => onDrop(`sec:${section.id}`, d),
  });
  const far = zoom === "far";

  if (layout.collapsed) {
    return (
      <Animated.View
        {...drag.panHandlers}
        style={[
          {
            position: "absolute",
            left: rect.x,
            top: rect.y,
            width: rect.w,
            height: rect.h,
            borderRadius: rect.h / 2,
            borderWidth: alert ? 2 : 1.5,
            borderStyle: "dashed",
            borderColor,
            backgroundColor: withAlpha(swatch.bg, 0.9),
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 18,
            zIndex: drag.dragging ? 18 : 1,
            transform: drag.offset.getTranslateTransform(),
          },
          webShadow("sm"),
          webCursor(drag.dragging ? "grabbing" : "grab"),
        ]}
      >
        <Icon name="Layers" size={far ? 18 : 14} color={alert ? c.statusWarning : swatch.strip} />
        <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 22 : 14, maxWidth: 230 }}>
          {section.title}
        </Text>
        <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
        {!far ? (
          <>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{layout.memberCount} 工作区</Text>
            <ToneCounts theme={theme} tones={layout.tones} />
            {layout.todoTotal > 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                {layout.todoDone}/{layout.todoTotal} 待办
              </Text>
            ) : null}
          </>
        ) : null}
        <View style={{ flex: 1 }} />
        <IconAction theme={theme} icon="Sliders" label="编辑分区" onPress={() => onEdit(section.id)} />
      </Animated.View>
    );
  }

  return (
    <Animated.View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        borderRadius: 24,
        borderWidth: 1.5,
        borderStyle: "dashed",
        borderColor,
        backgroundColor: withAlpha(swatch.bg, 0.35),
        zIndex: drag.dragging ? 15 : 0,
        transform: drag.offset.getTranslateTransform(),
      }}
    >
      <View
        style={{
          position: "absolute",
          top: -15,
          left: 18,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingLeft: 10,
          paddingRight: 6,
          paddingVertical: 3,
          borderRadius: 999,
          borderWidth: 1,
          borderColor,
          backgroundColor: c.surface0,
        }}
      >
        <View {...drag.panHandlers} style={[{ flexDirection: "row", alignItems: "center", gap: 6 }, webCursor("grab")]}>
          <Icon name="Layers" size={far ? 18 : 13} color={swatch.strip} />
          <Text style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 22 : 13 }}>{section.title}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{layout.memberCount}</Text>
        </View>
        <IconAction theme={theme} icon="ChevronDown" label="收起分区" onPress={() => onToggle(section.id)} size={13} />
        <IconAction theme={theme} icon="Sliders" label="编辑分区" onPress={() => onEdit(section.id)} size={13} />
      </View>
      {layout.memberCount === 0 ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 18 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>空分区 · 点击上方设置图标可将工作区加入此分区</Text>
        </View>
      ) : null}
    </Animated.View>
  );
});

// ---------- Workspace region ----------

export const RegionView = memo(function RegionView({
  region,
  theme,
  zoom,
  selected,
  highlightedAgentId,
  compact,
  onSelect,
  onDrop,
  onToggle,
  onUnpin,
  onQuickAddCard,
  onQuickDispatch,
  onOpenWorkspace,
  onOpenAgent,
  onFocusCompact,
}: {
  region: RegionLayout;
  theme: PluginTheme;
  zoom: ZoomLevel;
  selected: boolean;
  highlightedAgentId: string | null;
  compact: boolean;
  onSelect(workspaceId: string): void;
  onDrop(key: string, delta: Point): void;
  onToggle(workspaceId: string): void;
  onUnpin(workspaceId: string): void;
  onQuickAddCard(workspaceId: string): void;
  onQuickDispatch(workspaceId: string): void;
  onOpenWorkspace(workspaceId: string): void;
  onOpenAgent(agentId: string): void;
  onFocusCompact?(workspaceId: string): void;
}) {
  const c = theme.colors;
  const ws = region.workspace;
  const tone: Tone = ws.archived ? "archived" : workspaceTone(ws.status);
  const alert = tone === "need" || tone === "fail";
  const sharedOffset = useRegionDragOffset(ws.id);
  const drag = useDraggable({
    enabled: !ws.archived,
    sharedOffset,
    onTap: () => {
      if (compact && onFocusCompact) onFocusCompact(ws.id);
      else if (region.collapsed) onToggle(ws.id);
      else onSelect(ws.id);
    },
    onDrop: (delta) => onDrop(region.key, delta),
  });
  const r = region.rect;
  const far = zoom === "far";
  const border = selected
    ? c.accent
    : alert
      ? toneColor(theme, tone)
      : tone === "run"
        ? withAlpha(c.accent, 0.72)
        : withAlpha(c.border, 1);

  if (region.collapsed) {
    return (
      <Animated.View
        style={[
          {
            position: "absolute",
            left: r.x,
            top: r.y,
            width: r.w,
            height: r.h,
            borderRadius: r.h / 2,
            borderWidth: alert || selected ? 2 : 1.5,
            borderStyle: "dashed",
            borderColor: border,
            backgroundColor: c.surface1,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingLeft: 16,
            paddingRight: 10,
            opacity: ws.archived ? 0.7 : 1,
            zIndex: drag.dragging ? 24 : 3,
            transform: drag.offset.getTranslateTransform(),
          },
          webShadow("sm"),
        ]}
      >
        <View {...drag.panHandlers} style={[{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10, height: "100%" }, webCursor(drag.dragging ? "grabbing" : "grab")]}>
          <Dot theme={theme} tone={tone} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 22 : 14, maxWidth: 230 }}>
            {ws.name}
          </Text>
          {far ? null : (
            <>
              <ToneCounts theme={theme} tones={region.tones} />
              {region.todoTotal > 0 ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  {region.todoDone}/{region.todoTotal} 待办
                </Text>
              ) : null}
            </>
          )}
        </View>
        {!far ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {region.pinned ? <IconAction theme={theme} icon="PinOff" label="取消固定位置" onPress={() => onUnpin(ws.id)} /> : null}
            <IconAction theme={theme} icon="ChevronRight" label="展开工作区" onPress={() => onToggle(ws.id)} />
            <IconAction theme={theme} icon="ArrowUpRight" label="打开工作区" onPress={() => onOpenWorkspace(ws.id)} tint={c.accent} />
          </View>
        ) : null}
      </Animated.View>
    );
  }

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        {
          position: "absolute",
          left: r.x,
          top: r.y,
          width: r.w,
          height: r.h,
          borderRadius: 20,
          borderWidth: alert || selected ? 2 : 1.5,
          borderStyle: "dashed",
          borderColor: border,
          backgroundColor: withAlpha(c.surface1, 0.94),
          opacity: ws.archived ? 0.75 : drag.dragging ? 0.92 : 1,
          zIndex: drag.dragging ? 24 : selected ? 6 : 3,
          transform: drag.offset.getTranslateTransform(),
        },
        webShadow(drag.dragging ? "lg" : "sm"),
      ]}
    >
      {/* Header: left side drags, right side holds crisp non-conflicting action icons */}
      <View
        style={{
          height: G.regionHeader,
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: 16,
          paddingRight: 10,
          borderBottomWidth: 1,
          borderBottomColor: withAlpha(c.border, 0.55),
          gap: 8,
        }}
      >
        <View
          {...drag.panHandlers}
          style={[{ flex: 1, height: "100%", flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }, webCursor(ws.archived ? "default" : drag.dragging ? "grabbing" : "grab")]}
        >
          <Dot theme={theme} tone={tone} size={far ? 14 : 9} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 26 : 14.5, flexShrink: 1 }}>
            {ws.name}
          </Text>
          {!far ? (
            <>
              <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6, backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 10.5 }}>
                  {ws.kind === "worktree" ? "worktree" : BUCKET_LABEL[ws.status]}
                </Text>
              </View>
              {region.pinned ? <Icon name="Pin" size={12} color={c.accent} /> : null}
            </>
          ) : null}
        </View>
        {!far ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {!ws.archived ? <IconAction theme={theme} icon="Send" label="在此工作区派发任务" onPress={() => onQuickDispatch(ws.id)} /> : null}
            {!ws.archived ? <IconAction theme={theme} icon="Plus" label="在此工作区添加卡片" onPress={() => onQuickAddCard(ws.id)} /> : null}
            {region.pinned && !ws.archived ? <IconAction theme={theme} icon="PinOff" label="取消固定位置" onPress={() => onUnpin(ws.id)} tint={c.accent} /> : null}
            <IconAction theme={theme} icon="ChevronDown" label="收起工作区" onPress={() => onToggle(ws.id)} />
            <IconAction theme={theme} icon="ArrowUpRight" label="打开工作区" onPress={() => onOpenWorkspace(ws.id)} tint={c.accent} />
          </View>
        ) : null}
      </View>

      {/* Agent trees rendered in local coords so they glide with the region during drag */}
      <TreeEdges nodes={region.nodes} origin={r} color={withAlpha(c.border, 0.9)} />
      {region.nodes.map((node) => (
        <AgentCard
          key={node.agent.id}
          node={node}
          theme={theme}
          detail={!far}
          origin={r}
          highlighted={highlightedAgentId === node.agent.id}
          onOpen={onOpenAgent}
        />
      ))}

      {region.nodes.length === 0 && region.cardCount === 0 && !far ? (
        <View style={{ position: "absolute", left: 16, right: 16, top: G.regionHeader + 14, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>还没有 agent，可以直接派发或打开对话</Text>
          {!ws.archived ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => onQuickDispatch(ws.id)}
              style={[{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 7, backgroundColor: withAlpha(c.accent, 0.14), borderWidth: 1, borderColor: withAlpha(c.accent, 0.45) }, webCursor("pointer")]}
            >
              <Icon name="Send" size={11} color={c.accent} />
              <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600" }}>派发</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Footer status bar (matching wireframes v0.4) */}
      {!far ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: G.regionFooter,
            paddingHorizontal: 16,
            borderTopWidth: 1,
            borderTopColor: withAlpha(c.border, 0.45),
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
            {region.agentCount} agent{region.hiddenArchived ? ` (+${region.hiddenArchived} 归档)` : ""}
          </Text>
          {region.todoTotal > 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Icon name="CheckSquare" size={11} color={region.todoDone === region.todoTotal ? c.statusSuccess : c.foregroundMuted} />
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
                {region.todoDone}/{region.todoTotal}
              </Text>
            </View>
          ) : null}
          {region.cardCount - region.todoTotal > 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Icon name="StickyNote" size={11} color={c.foregroundMuted} />
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{region.cardCount - region.todoTotal}</Text>
            </View>
          ) : null}
          {ws.diffStat && (ws.diffStat.additions > 0 || ws.diffStat.deletions > 0) ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Text style={{ color: c.statusSuccess, fontSize: 11, fontVariant: ["tabular-nums"] }}>+{ws.diffStat.additions}</Text>
              <Text style={{ color: c.statusDanger, fontSize: 11, fontVariant: ["tabular-nums"] }}>−{ws.diffStat.deletions}</Text>
            </View>
          ) : null}
          <View style={{ flex: 1 }} />
          {ws.lastActivityAt ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{ago(ws.lastActivityAt)}</Text>
          ) : null}
        </View>
      ) : null}
    </Animated.View>
  );
});

// ---------- Freeform Card (Sticky Note / Todo / Link / File) with Contextual Action Bar ----------

export const CardView = memo(function CardView({
  layout,
  theme,
  zoom,
  selected,
  onSelect,
  onDrop,
  onEdit,
  onToggleDone,
  onOpenUrl,
  onRecolor,
  onDuplicate,
  onDetach,
  onDelete,
}: {
  layout: CardLayout;
  theme: PluginTheme;
  zoom: ZoomLevel;
  selected: boolean;
  onSelect(cardId: string): void;
  onDrop(key: string, delta: Point): void;
  onEdit(cardId: string): void;
  onToggleDone(cardId: string): void;
  onOpenUrl(url: string): void;
  onRecolor(cardId: string, color: CardColor): void;
  onDuplicate(cardId: string): void;
  onDetach(cardId: string): void;
  onDelete(cardId: string): void;
}) {
  const c = theme.colors;
  const { card, rect } = layout;
  const key = `card:${card.id}`;
  const regionOffset = useRegionDragOffset(card.workspaceId);
  const drag = useDraggable({
    enabled: true,
    onTap: () => {
      if (selected) onEdit(card.id);
      else onSelect(card.id);
    },
    onDrop: (d) => onDrop(key, d),
  });

  const translateX = regionOffset ? Animated.add(drag.offset.x, regionOffset.x) : drag.offset.x;
  const translateY = regionOffset ? Animated.add(drag.offset.y, regionOffset.y) : drag.offset.y;

  const swatch = cardSwatch(theme, card.color, card.kind);
  const meta = CARD_KIND_META[card.kind] ?? CARD_KIND_META.note;
  const sourceLabel =
    card.source === "sidecar"
      ? "Sidecar"
      : card.source === "auto"
        ? "自动"
        : card.createdBy.startsWith("agent:")
          ? "Master"
          : null;
  const glass = chromeSurface(theme);

  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          left: rect.x,
          top: rect.y,
          width: rect.w,
          minHeight: rect.h,
          borderRadius: 12,
          borderWidth: selected ? 2 : 1,
          borderColor: selected ? c.accent : sourceLabel === "Sidecar" ? withAlpha(c.statusWarning, 0.7) : swatch.border,
          backgroundColor: swatch.bg,
          zIndex: drag.dragging ? 34 : selected ? 22 : 8,
          opacity: card.done ? 0.68 : 1,
          overflow: "visible",
          transform: [{ translateX }, { translateY }],
        },
        webShadow(drag.dragging ? "lg" : selected ? "md" : "sm"),
      ]}
    >
      {/* Apple Freeform contextual floating bar right above the selected card */}
      {selected && !drag.dragging && zoom !== "far" ? (
        <View
          style={[
            {
              position: "absolute",
              top: -42,
              left: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: glass.border,
              backgroundColor: glass.bg,
              zIndex: 40,
            },
            webGlass(12),
            webShadow("md"),
          ]}
        >
          {CARD_COLORS.map((col) => {
            const sw = cardSwatch(theme, col, card.kind);
            const active = (card.color ?? (card.kind === "note" ? "amber" : "default")) === col;
            return (
              <Pressable
                key={col}
                accessibilityRole="button"
                accessibilityLabel={`颜色：${sw.label}`}
                onPress={(e) => {
                  (e as { stopPropagation?: () => void }).stopPropagation?.();
                  onRecolor(card.id, col);
                }}
                style={[
                  {
                    width: 16,
                    height: 16,
                    borderRadius: 8,
                    backgroundColor: col === "default" ? c.surface2 : sw.swatch,
                    borderWidth: active ? 2 : 1,
                    borderColor: active ? c.foreground : withAlpha(c.border, 0.8),
                  },
                  webCursor("pointer"),
                ]}
              />
            );
          })}
          <View style={{ width: 1, height: 14, backgroundColor: c.border, marginHorizontal: 2 }} />
          <IconAction theme={theme} icon="Pencil" label="编辑卡片" onPress={() => onEdit(card.id)} size={13} />
          <IconAction theme={theme} icon="Copy" label="复制卡片" onPress={() => onDuplicate(card.id)} size={13} />
          {card.workspaceId ? <IconAction theme={theme} icon="ExternalLink" label="移出工作区变为自由卡片" onPress={() => onDetach(card.id)} size={13} /> : null}
          <IconAction theme={theme} icon="Trash2" label="删除卡片" onPress={() => onDelete(card.id)} tint={c.statusDanger} size={13} />
        </View>
      ) : null}

      {/* Top accent strip for sticky notes */}
      {card.kind === "note" ? (
        <View
          pointerEvents="none"
          style={{
            height: 4,
            borderTopLeftRadius: 11,
            borderTopRightRadius: 11,
            backgroundColor: withAlpha(swatch.strip, 0.72),
          }}
        />
      ) : null}

      <View style={{ padding: 10, gap: 5, flex: 1 }}>
        {/* Header drag handle */}
        <View
          {...drag.panHandlers}
          style={[{ flexDirection: "row", alignItems: "center", gap: 5 }, webCursor(drag.dragging ? "grabbing" : "grab")]}
        >
          <Icon name={meta.icon} size={12} color={swatch.strip} />
          <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "500" }}>{meta.label}</Text>
          {sourceLabel ? (
            <View
              style={{
                paddingHorizontal: 5,
                paddingVertical: 1,
                borderRadius: 5,
                backgroundColor: withAlpha(sourceLabel === "Sidecar" ? c.statusWarning : c.accent, 0.16),
              }}
            >
              <Text style={{ color: sourceLabel === "Sidecar" ? c.statusWarning : c.accent, fontSize: 9.5, fontWeight: "600" }}>
                {sourceLabel}
              </Text>
            </View>
          ) : null}
          <View style={{ flex: 1 }} />
          {card.agentId ? <Icon name="Link2" size={11} color={c.foregroundMuted} /> : null}
        </View>

        {/* Body */}
        {card.kind === "todo" ? (
          <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: card.done }}
              hitSlop={8}
              onPress={(e) => {
                (e as { stopPropagation?: () => void }).stopPropagation?.();
                onToggleDone(card.id);
              }}
              style={[
                {
                  width: 17,
                  height: 17,
                  marginTop: 1,
                  borderRadius: 5,
                  borderWidth: 1.5,
                  borderColor: card.done ? c.statusSuccess : c.foregroundMuted,
                  backgroundColor: card.done ? c.statusSuccess : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                },
                webCursor("pointer"),
              ]}
            >
              {card.done ? <Icon name="Check" size={11} color={c.accentForeground} /> : null}
            </Pressable>
            <View {...drag.panHandlers} style={[{ flex: 1, gap: 2 }, webCursor(drag.dragging ? "grabbing" : "grab")]}>
              {card.title ? (
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>
                  {card.title}
                </Text>
              ) : null}
              <Text
                numberOfLines={3}
                style={{
                  color: c.foreground,
                  fontSize: zoom === "far" ? 18 : 13,
                  lineHeight: zoom === "far" ? 22 : 18,
                  textDecorationLine: card.done ? "line-through" : "none",
                }}
              >
                {card.text || "（空待办）"}
              </Text>
            </View>
          </View>
        ) : card.kind === "file" ? (
          <View {...drag.panHandlers} style={[{ gap: 3 }, webCursor(drag.dragging ? "grabbing" : "grab")]}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: zoom === "far" ? 17 : 12.5, fontWeight: "600" }}>
              {card.filePath || card.title || card.text || "（未指定文件）"}
            </Text>
            {card.filePath && card.text && card.text !== card.filePath ? (
              <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>
                {card.text}
              </Text>
            ) : null}
          </View>
        ) : (
          <View {...drag.panHandlers} style={[{ gap: 3 }, webCursor(drag.dragging ? "grabbing" : "grab")]}>
            {card.title ? (
              <Text numberOfLines={1} style={{ color: c.foreground, fontSize: zoom === "far" ? 19 : 13.5, fontWeight: "600" }}>
                {card.title}
              </Text>
            ) : null}
            <Text
              numberOfLines={card.kind === "note" ? 4 : 2}
              style={{ color: c.foreground, fontSize: zoom === "far" ? 18 : 13, lineHeight: zoom === "far" ? 22 : 18 }}
            >
              {card.text || (card.kind === "link" ? card.url ?? "（空链接）" : "（空便签）")}
            </Text>
          </View>
        )}

        {card.kind === "link" && card.url ? (
          <Pressable
            accessibilityRole="link"
            hitSlop={6}
            onPress={(e) => {
              (e as { stopPropagation?: () => void }).stopPropagation?.();
              onOpenUrl(card.url!);
            }}
            style={[{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 }, webCursor("pointer")]}
          >
            <Text numberOfLines={1} style={{ color: c.accent, fontSize: 11.5, flex: 1 }}>
              {card.url.replace(/^https?:\/\//i, "")}
            </Text>
            <Icon name="ArrowUpRight" size={12} color={c.accent} />
          </Pressable>
        ) : null}
      </View>
    </Animated.View>
  );
});

// ---------- Mission Control Zone (Master + Sidecar) ----------

export const ControlZone = memo(function ControlZone({
  rect,
  theme,
  stats,
  master,
  masterAgent,
  masterBusy,
  masterError,
  sidecar,
  sidecarBusy,
  onDrop,
  onUnpin,
  onOpenSettings,
  onImport,
  onStartMaster,
  onOpenAgent,
  onDispatchTask,
  onRunSidecar,
  onOpenReports,
  onJumpNeeds,
}: {
  rect: Rect & { pinned: boolean };
  theme: PluginTheme;
  stats: { regions: number; running: number; needs: number; tray: number };
  master: MasterStatus | null;
  masterAgent: AgentView | null;
  masterBusy: boolean;
  masterError: string | null;
  sidecar: SidecarStatus | null;
  sidecarBusy: boolean;
  onDrop(key: string, delta: Point): void;
  onUnpin(): void;
  onOpenSettings(): void;
  onImport(): void;
  onStartMaster(): void;
  onOpenAgent(agentId: string): void;
  onDispatchTask(): void;
  onRunSidecar(): void;
  onOpenReports(): void;
  onJumpNeeds(): void;
}) {
  const c = theme.colors;
  const drag = useDraggable({ enabled: true, onDrop: (d) => onDrop("ctrl", d) });
  const hasMaster = Boolean(master?.agentId);
  const masterRunning = masterAgent?.status === "running" || masterAgent?.status === "initializing";
  const sidecarTone: Tone =
    sidecar?.state === "running" ? "run" : sidecar?.state === "error" ? "fail" : sidecar?.enabled ? "review" : "idle";

  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          left: rect.x,
          top: rect.y,
          width: rect.w,
          minHeight: rect.h,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: withAlpha(c.accent, 0.38),
          backgroundColor: c.surface1,
          padding: 13,
          gap: 10,
          zIndex: drag.dragging ? 30 : 9,
          transform: drag.offset.getTranslateTransform(),
        },
        webShadow("md"),
      ]}
    >
      {/* Header */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View
          {...drag.panHandlers}
          style={[{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 2 }, webCursor(drag.dragging ? "grabbing" : "grab")]}
        >
          <Icon name="Compass" size={14} color={c.accent} />
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>控制区</Text>
          {rect.pinned ? <Icon name="Pin" size={11} color={c.accent} /> : null}
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, marginLeft: 4 }}>
            {stats.regions} 工作区 · {stats.running} 运行
          </Text>
        </View>
        {rect.pinned ? <IconAction theme={theme} icon="PinOff" label="取消固定控制区" onPress={onUnpin} size={13} /> : null}
        <IconAction theme={theme} icon="Settings" label="项目编排设置" onPress={onOpenSettings} size={14} />
      </View>

      {/* Master Card */}
      <View
        style={{
          borderRadius: 12,
          borderWidth: 1,
          borderStyle: hasMaster ? "solid" : "dashed",
          borderColor: hasMaster ? withAlpha(c.accent, 0.55) : c.border,
          backgroundColor: c.surface2,
          padding: 10,
          gap: 7,
        }}
      >
        <Pressable
          accessibilityRole="button"
          disabled={masterBusy}
          onPress={() => (hasMaster ? onOpenAgent(master!.agentId!) : onStartMaster())}
          style={[{ gap: 5 }, webCursor("pointer")]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Dot theme={theme} tone={masterRunning ? "run" : hasMaster ? "review" : "idle"} />
            <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600", flex: 1 }}>Master</Text>
            {master ? (
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 1.5,
                  borderRadius: 6,
                  backgroundColor: withAlpha(c.accent, 0.16),
                }}
              >
                <Text style={{ color: c.accent, fontSize: 10.5, fontWeight: "600" }}>master · {master.level}</Text>
              </View>
            ) : null}
          </View>
          <Text numberOfLines={2} style={{ color: masterError ? c.statusDanger : c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            {masterBusy
              ? "正在启动 Master…"
              : masterError
                ? masterError
                : hasMaster
                  ? `${masterRunning ? "正在处理编排任务" : "待命"} · 点击打开对话`
                  : "点击启动项目总控，负责拆解任务、派发 Main 与整理画布"}
          </Text>
        </Pressable>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {masterAgent ? (
            <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border }}>
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10.5 }}>
                {prettyModel(masterAgent.model, masterAgent.provider)}
              </Text>
            </View>
          ) : null}
          <View style={{ flex: 1 }} />
          <Pressable
            accessibilityRole="button"
            onPress={onDispatchTask}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 7,
                backgroundColor: withAlpha(c.accent, 0.14),
                borderWidth: 1,
                borderColor: withAlpha(c.accent, 0.42),
              },
              webCursor("pointer"),
            ]}
          >
            <Icon name="Send" size={11} color={c.accent} />
            <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600" }}>派发任务</Text>
          </Pressable>
        </View>
      </View>

      {/* Sidecar Patrol Card (wired to shared/contracts.ts backend RPCs) */}
      <View
        style={{
          borderRadius: 12,
          borderWidth: 1,
          borderColor: c.border,
          backgroundColor: c.surface0,
          padding: 10,
          gap: 6,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Dot theme={theme} tone={sidecarTone} />
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>Sidecar 巡检</Text>
          <View
            style={{
              paddingHorizontal: 6,
              paddingVertical: 1.5,
              borderRadius: 6,
              backgroundColor: withAlpha(sidecar?.implemented ? c.statusSuccess : c.foregroundMuted, 0.14),
            }}
          >
            <Text style={{ color: sidecar?.implemented ? c.statusSuccess : c.foregroundMuted, fontSize: 10, fontWeight: "500" }}>
              {sidecar?.implemented ? (sidecar.enabled ? "已启用" : "已关闭") : "接口就绪"}
            </Text>
          </View>
        </View>
        <Text
          numberOfLines={2}
          style={{
            color: sidecar?.state === "error" && sidecar.lastError ? c.statusDanger : c.foregroundMuted,
            fontSize: 11.5,
            lineHeight: 16,
          }}
        >
          {sidecar?.state === "running"
            ? "正在巡检近期对话与待办…"
            : sidecar?.state === "error" && sidecar.lastError
              ? `上次巡检失败：${sidecar.lastError}`
              : sidecar?.lastRunAt
                ? `上次 ${ago(sidecar.lastRunAt)} · 发现 ${sidecar.lastFindingCount} 项遗漏`
                : sidecar?.implemented
                  ? sidecar.enabled
                    ? "等待下一次活动防抖或定时触发巡检"
                    : "在设置中启用后可定期巡检遗漏待办"
                  : "已预留巡检配置与报告接口，待后端接入巡检引擎"}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            disabled={sidecarBusy}
            onPress={onRunSidecar}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 3.5,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: c.border,
                backgroundColor: c.surface1,
                opacity: sidecarBusy ? 0.5 : 1,
              },
              webCursor("pointer"),
            ]}
          >
            <Icon name="Play" size={10} color={c.foreground} />
            <Text style={{ color: c.foreground, fontSize: 11 }}>{sidecarBusy ? "巡检中…" : "立即巡检"}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onOpenReports} style={webCursor("pointer")}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>报告历史</Text>
          </Pressable>
        </View>
      </View>

      {/* Actionable alerts & import CTA */}
      {stats.needs > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={onJumpNeeds}
          style={[
            {
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderRadius: 9,
              backgroundColor: withAlpha(c.statusWarning, 0.14),
              borderWidth: 1,
              borderColor: withAlpha(c.statusWarning, 0.45),
            },
            webCursor("pointer"),
          ]}
        >
          <Icon name="AlertTriangle" size={13} color={c.statusWarning} />
          <Text style={{ color: c.statusWarning, fontSize: 12, fontWeight: "600", flex: 1 }}>
            {stats.needs} 个工作区需要介入
          </Text>
          <Text style={{ color: c.statusWarning, fontSize: 11 }}>定位 ↗</Text>
        </Pressable>
      ) : null}

      {stats.tray > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={onImport}
          style={[
            {
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              borderRadius: 9,
              paddingVertical: 8,
              backgroundColor: c.accent,
            },
            webCursor("pointer"),
          ]}
        >
          <Icon name="FolderPlus" size={13} color={c.accentForeground} />
          <Text style={{ color: c.accentForeground, fontSize: 12, fontWeight: "600" }}>导入 {stats.tray} 个已有工作区</Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
});

// ---------- Band labels & archive ----------

export function BandLabelView({ band, theme, zoom }: { band: BandLabel; theme: PluginTheme; zoom: ZoomLevel }) {
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: band.x, top: band.y, flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Dot theme={theme} tone={workspaceTone(band.bucket)} size={zoom === "far" ? 16 : 9} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: zoom === "far" ? 28 : 13.5, fontWeight: "600" }}>
        {BUCKET_LABEL[band.bucket]} · {band.count}
      </Text>
    </View>
  );
}

export function ArchiveView({ archive, theme, onToggle }: { archive: ArchiveLayout; theme: PluginTheme; onToggle(): void }) {
  const c = theme.colors;
  const r = archive.rect;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onToggle}
      style={[
        {
          position: "absolute",
          left: r.x,
          top: r.y,
          width: r.w,
          height: archive.open ? 44 : r.h,
          borderRadius: archive.open ? 14 : r.h / 2,
          borderWidth: 1.5,
          borderStyle: "dashed",
          borderColor: c.border,
          backgroundColor: withAlpha(c.surface1, 0.7),
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 18,
          gap: 10,
        },
        webCursor("pointer"),
      ]}
    >
      <Icon name="Archive" size={14} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: 13.5, fontWeight: "600" }}>归档区</Text>
      <Icon name={archive.open ? "ChevronDown" : "ChevronRight"} size={14} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{archive.count} 个已归档工作区</Text>
    </Pressable>
  );
}
