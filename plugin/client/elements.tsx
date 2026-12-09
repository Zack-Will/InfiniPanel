import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useRef, useState } from "react";
import { Animated, Image, Platform, Pressable, Text, View } from "react-native";
import { buildRoundedSvgPath, orthogonalWirePoints, samplePolyline } from "../shared/canvas-activity";
import type { SidecarStatus } from "../shared/contracts";
import { IMAGE_CARD_CHROME_H, IMAGE_CARD_PAD_X } from "../shared/images";
import { stripMarkdown, toggleMarkdownTaskLine } from "../shared/markdown";
import type { AgentView, Card, CardColor, ConnectorEndpoint, Point } from "../shared/model";
import type { MasterStatus } from "../shared/orchestration";
import { AgentCard, Dot, toneColor } from "./agent-card";
import { ago, prettyModel } from "./format";
import { CardResizeHandle } from "./freeform-tools";
import { useCardImageUri } from "./image-cache";
import { ModelIcon } from "./model-icon";
import { NoteMarkdown } from "./note-markdown";
import { bucketLabel, cardKindMeta, swatchLabel, useLang } from "./i18n";
import {
  G,
  WORKSPACE_CARD_SIZE,
  agentSubtreeIds,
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
import { CARD_COLORS, cardSwatch, chromeSurface, withAlpha } from "./theme-tokens";
import { useDraggable, useRegionDragOffset, type ZoomLevel } from "./viewport";
import { WebSvgLinksLayer, attachWebContextMenu, attachWebHover, webBottomFade, webCursor, webGlass, webNoDrag, webShadow, webTransition, type RenderedSvgWire } from "./web";

export { Dot } from "./agent-card";

const TONE_ORDER: Tone[] = ["need", "fail", "run", "review", "idle", "archived"];
function toneLabel(tone: Tone, isZh: boolean): string {
  switch (tone) {
    case "need":
      return isZh ? "需介入" : "needs input";
    case "fail":
      return isZh ? "出错" : "error";
    case "run":
      return isZh ? "运行中" : "running";
    case "review":
      return isZh ? "待查看" : "review";
    case "idle":
      return isZh ? "空闲" : "idle";
    case "archived":
      return isZh ? "已归档" : "archived";
  }
}

function IconAction({
  theme,
  icon,
  label,
  onPress,
  tint,
  active,
  size = 14,
}: {
  theme: PluginTheme;
  icon: string;
  label: string;
  onPress(): void;
  tint?: string;
  active?: boolean;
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
            borderWidth: active ? 1 : 0,
            borderColor: active ? withAlpha(c.foreground, 0.18) : "transparent",
            backgroundColor: active
              ? hovered
                ? withAlpha(c.foreground, 0.15)
                : withAlpha(c.foreground, 0.09)
              : hovered
                ? withAlpha(c.foreground, 0.08)
                : "transparent",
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
  const { isZh } = useLang();
  return (
    <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
      {TONE_ORDER.filter((t) => tones[t]).map((t) => (
        <View key={t} style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
          <Dot theme={theme} tone={t} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {tones[t]} {toneLabel(t, isZh)}
          </Text>
        </View>
      ))}
    </View>
  );
}

function TreeEdges({
  nodes,
  origin,
  color,
  movingIds,
  movingOffset,
}: {
  nodes: TreeNode[];
  origin: Point;
  color: string;
  movingIds?: ReadonlySet<string> | null;
  movingOffset?: Animated.ValueXY | null;
}) {
  return (
    <>
      {nodes
        .filter((n) => n.parentRect)
        .map((n) => {
          const p = n.parentRect!;
          const pLeft = p.x - origin.x;
          const pTop = p.y - origin.y;
          const cLeft = n.rect.x - origin.x;
          const cTop = n.rect.y - origin.y;
          const movesTogether = Boolean(
            movingOffset && movingIds && movingIds.has(n.agent.id) && n.agent.parentId && movingIds.has(n.agent.parentId),
          );
          const wrap = (inner: React.ReactNode) =>
            movesTogether && movingOffset ? (
              <Animated.View
                key={`e-${n.agent.id}`}
                pointerEvents="none"
                style={{ position: "absolute", left: 0, top: 0, zIndex: 30, transform: movingOffset.getTranslateTransform() }}
              >
                {inner}
              </Animated.View>
            ) : (
              <View key={`e-${n.agent.id}`} pointerEvents="none" style={{ position: "absolute", left: 0, top: 0 }}>
                {inner}
              </View>
            );

          const stemX = pLeft + 15;
          const pBottom = pTop + p.h;
          const cMidY = cTop + 20;
          if (cLeft >= stemX && cMidY >= pBottom) {
            return wrap(
              <>
                <View style={{ position: "absolute", left: stemX, top: pBottom, width: 1.5, height: Math.max(0, cMidY - pBottom), backgroundColor: color }} />
                <View style={{ position: "absolute", left: stemX, top: cMidY, width: Math.max(0, cLeft - stemX), height: 1.5, backgroundColor: color }} />
              </>,
            );
          }

          // Flexible 3-segment orthogonal connector when parent/child session cards were manually dragged.
          const pCx = pLeft + p.w / 2;
          const pCy = pTop + p.h / 2;
          const cCx = cLeft + n.rect.w / 2;
          const cCy = cTop + n.rect.h / 2;
          const fromX = cCx >= pCx ? pLeft + p.w : pLeft;
          const fromY = pCy;
          const toX = cCx >= pCx ? cLeft : cLeft + n.rect.w;
          const toY = cCy;
          const midX = (fromX + toX) / 2;
          const x1 = Math.min(fromX, midX);
          const w1 = Math.abs(midX - fromX);
          const minY = Math.min(fromY, toY);
          const dy = Math.abs(toY - fromY);
          const x2 = Math.min(midX, toX);
          const w2 = Math.abs(toX - midX);
          return wrap(
            <>
              {w1 > 1 ? <View style={{ position: "absolute", left: x1, top: fromY, width: w1, height: 1.5, backgroundColor: color }} /> : null}
              {dy > 1 ? <View style={{ position: "absolute", left: midX, top: minY, width: 1.5, height: dy, backgroundColor: color }} /> : null}
              {w2 > 1 ? <View style={{ position: "absolute", left: x2, top: toY, width: w2, height: 1.5, backgroundColor: color }} /> : null}
            </>,
          );
        })}
    </>
  );
}

// ---------- Visual connection wires (PCB gutter-bus rounded SVG on Web, multi-segment fallback on Native) ----------

function wirePointsOf(link: VisualLink): Point[] {
  if (link.points && link.points.length >= 2) return link.points;
  return orthogonalWirePoints(link.from, link.to);
}

function pointsBounds(points: readonly Point[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export const VisualLinksLayer = memo(function VisualLinksLayer({
  links,
  theme,
  selectedConnectorId,
  hoveredWireTarget,
  activePacketLinkIds,
  onSelectConnector,
  onDeleteConnector,
}: {
  links: VisualLink[];
  theme: PluginTheme;
  selectedConnectorId?: string | null;
  /** `"control"` highlights all Master wires; a workspaceId or sectionId highlights its specific bus route. */
  hoveredWireTarget?: string | null;
  /** Link IDs currently carrying an in-flight Packet envelope (transiently illuminated). */
  activePacketLinkIds?: readonly string[];
  onSelectConnector?(connectorId: string): void;
  onDeleteConnector?(connectorId: string): void;
}) {
  const { L } = useLang();
  if (!links.length) return null;
  const c = theme.colors;
  const activePacketSet = activePacketLinkIds?.length ? new Set(activePacketLinkIds) : null;
  const isWeb = Platform.OS === "web";

  const prepared = links.map((link) => {
    const pts = wirePointsOf(link);
    const isCustom = link.kind === "custom";
    const isDispatch = link.kind === "dispatch";
    const isSelected = Boolean(link.connectorId && selectedConnectorId === link.connectorId);
    const isHovered =
      isDispatch &&
      Boolean(
        hoveredWireTarget === "control" ||
          (link.workspaceId && hoveredWireTarget === link.workspaceId) ||
          (link.sectionId && hoveredWireTarget === link.sectionId),
      );
    const hasFlyingPacket = Boolean(activePacketSet?.has(link.id));
    const isAlert = isDispatch && (link.tone === "need" || link.tone === "fail");
    const isBrightDispatch = isDispatch && (Boolean(link.active) || isAlert || isHovered || hasFlyingPacket);

    const baseColor = isSelected
      ? c.accent
      : isCustom
        ? c.accent
        : isDispatch
          ? link.tone === "need"
            ? c.statusWarning
            : link.tone === "fail"
              ? c.statusDanger
              : c.accent
          : c.statusWarning;

    const opacity = isSelected
      ? 0.96
      : isCustom
        ? 0.8
        : isDispatch
          ? isBrightDispatch
            ? isHovered || hasFlyingPacket
              ? 0.92
              : 0.84
            : 0.21
          : 0.82;

    const strokeWidth = isSelected ? 2.5 : isCustom ? 2 : isBrightDispatch ? 1.85 : 1.3;
    const dashArray = isCustom ? undefined : isDispatch ? (isBrightDispatch ? "7,4" : "5,5") : "3,4";
    const mid = samplePolyline(pts, 0.5);

    const svgWire: RenderedSvgWire = {
      id: link.id,
      d: buildRoundedSvgPath(pts, 10),
      stroke: baseColor,
      strokeWidth,
      dashArray,
      opacity,
      mutedGroup: isDispatch && !isBrightDispatch,
      from: pts[0],
      to: pts[pts.length - 1],
      bounds: pointsBounds(pts),
      dotRadius: isBrightDispatch || isCustom ? 3.5 : 2.6,
      haloColor: isBrightDispatch && (Boolean(link.active) || isHovered || hasFlyingPacket) ? baseColor : undefined,
      showSourcePort: isDispatch,
    };

    return {
      link,
      pts,
      mid,
      isCustom,
      isSelected,
      stroke: withAlpha(baseColor, opacity),
      strokeWidth,
      styleType: (isCustom ? "solid" : isDispatch ? "dashed" : "dotted") as "solid" | "dashed" | "dotted",
      svgWire,
    };
  });

  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, overflow: "visible", zIndex: 1 }}>
      {isWeb ? (
        <WebSvgLinksLayer wires={prepared.map((item) => item.svgWire)} />
      ) : (
        prepared.map(({ link, pts, stroke, strokeWidth, styleType }) => (
          <View key={link.id} pointerEvents="none" style={{ position: "absolute", left: 0, top: 0 }}>
            {pts.slice(0, -1).map((a, idx) => {
              const b = pts[idx + 1];
              const dx = Math.abs(b.x - a.x);
              const dy = Math.abs(b.y - a.y);
              if (dx >= dy && dx > 0.5) {
                return (
                  <View
                    key={idx}
                    style={{
                      position: "absolute",
                      left: Math.min(a.x, b.x),
                      top: a.y,
                      width: dx,
                      height: 0,
                      borderTopWidth: strokeWidth,
                      borderStyle: styleType,
                      borderColor: stroke,
                    }}
                  />
                );
              }
              if (dy > 0.5) {
                return (
                  <View
                    key={idx}
                    style={{
                      position: "absolute",
                      left: a.x,
                      top: Math.min(a.y, b.y),
                      width: 0,
                      height: dy,
                      borderLeftWidth: strokeWidth,
                      borderStyle: styleType,
                      borderColor: stroke,
                    }}
                  />
                );
              }
              return null;
            })}
            <View
              style={{
                position: "absolute",
                left: pts[pts.length - 1].x - 3.5,
                top: pts[pts.length - 1].y - 3.5,
                width: 7,
                height: 7,
                borderRadius: 3.5,
                backgroundColor: stroke,
              }}
            />
          </View>
        ))
      )}

      {/* Interactive custom-connector pills stay clickable above the wire paths */}
      {prepared.map(({ link, mid, isCustom, isSelected, stroke }) =>
        isCustom && link.connectorId ? (
          <Pressable
            key={`pill:${link.id}`}
            accessibilityRole="button"
            accessibilityLabel={link.label ? L(`Connector: ${link.label}`, `连线：${link.label}`) : L("Select or delete connector", "选中或删除连线")}
            onPress={(e) => {
              (e as { stopPropagation?: () => void }).stopPropagation?.();
              if (isSelected) onDeleteConnector?.(link.connectorId!);
              else onSelectConnector?.(link.connectorId!);
            }}
            style={[
              {
                position: "absolute",
                left: mid.x - (link.label || isSelected ? 34 : 9),
                top: mid.y - 11,
                minWidth: 18,
                height: 22,
                paddingHorizontal: link.label || isSelected ? 7 : 0,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: isSelected ? c.statusDanger : stroke,
                backgroundColor: isSelected ? withAlpha(c.statusDanger, 0.16) : c.surface0,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
              },
              webCursor("pointer"),
            ]}
          >
            {isSelected ? (
              <>
                <Icon name="Trash2" size={11} color={c.statusDanger} />
                <Text style={{ color: c.statusDanger, fontSize: 10.5, fontWeight: "600" }}>{L("Unlink", "删连线")}</Text>
              </>
            ) : link.label ? (
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10.5 }}>
                {link.label}
              </Text>
            ) : (
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: stroke }} />
            )}
          </Pressable>
        ) : null,
      )}
    </View>
  );
});

// ---------- Thematic Section frame (Apple Freeform style grouping) ----------

export const SectionView = memo(function SectionView({
  layout,
  theme,
  zoom,
  onToggle,
  onToggleLock,
  onEdit,
  onDrop,
  onWireHoverChange,
}: {
  layout: SectionLayout;
  theme: PluginTheme;
  zoom: ZoomLevel;
  onToggle(sectionId: string): void;
  onToggleLock?(sectionId: string): void;
  onEdit(sectionId: string): void;
  onDrop(key: string, delta: Point): void;
  onWireHoverChange?(sectionId: string, hovered: boolean): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const { section, rect } = layout;
  const isLocked = Boolean(section.locked);
  const swatch = cardSwatch(theme, section.color ?? "default");
  const alert = Boolean(layout.tones.need || layout.tones.fail);
  const borderColor = alert ? c.statusWarning : section.color && section.color !== "default" ? swatch.border : withAlpha(c.foregroundMuted, 0.55);
  const collapsedRef = useRef<View | null>(null);
  const onWireHoverRef = useRef(onWireHoverChange);
  onWireHoverRef.current = onWireHoverChange;
  const hasWireHover = Boolean(onWireHoverChange);

  useEffect(() => {
    if (!layout.collapsed || !hasWireHover) return;
    return attachWebHover(collapsedRef.current, (over) => onWireHoverRef.current?.(section.id, over), { ignoreWhilePressed: true });
  }, [layout.collapsed, section.id, hasWireHover]);

  const drag = useDraggable({
    enabled: !isLocked,
    onTap: () => onToggle(section.id),
    onDrop: (d) => {
      if (!isLocked) onDrop(`sec:${section.id}`, d);
    },
  });
  const far = zoom === "far";

  if (layout.collapsed) {
    return (
      <Animated.View
        ref={collapsedRef}
        testID={`infinipanel-section-${section.id}`}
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
            borderStyle: isLocked ? "solid" : "dashed",
            borderColor,
            backgroundColor: withAlpha(swatch.bg, 0.9),
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 18,
            zIndex: drag.dragging ? 18 : 2,
            transform: drag.offset.getTranslateTransform(),
          },
          webShadow("sm"),
          webCursor(isLocked ? "default" : drag.dragging ? "grabbing" : "grab"),
        ]}
      >
        <Icon name="Layers" size={far ? 18 : 14} color={alert ? c.statusWarning : swatch.strip} />
        <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 22 : 14, maxWidth: 230 }}>
          {section.title}
        </Text>
        <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
        {!far ? (
          <>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              {L(`${layout.memberCount} workspace${layout.memberCount === 1 ? "" : "s"}`, `${layout.memberCount} 工作区`)}
            </Text>
            <ToneCounts theme={theme} tones={layout.tones} />
            {layout.todoTotal > 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                {L(`${layout.todoDone}/${layout.todoTotal} todo${layout.todoTotal === 1 ? "" : "s"}`, `${layout.todoDone}/${layout.todoTotal} 待办`)}
              </Text>
            ) : null}
          </>
        ) : null}
        <View style={{ flex: 1 }} />
        {onToggleLock ? (
          <IconAction
            theme={theme}
            icon={isLocked ? "Lock" : "LockOpen"}
            label={isLocked ? L("Unlock section", "解锁分区") : L("Lock section position", "锁定分区位置")}
            onPress={() => onToggleLock(section.id)}
            tint={isLocked ? c.foreground : undefined}
            active={isLocked}
          />
        ) : null}
        <IconAction theme={theme} icon="Sliders" label={L("Edit section", "编辑分区")} onPress={() => onEdit(section.id)} />
      </Animated.View>
    );
  }

  return (
    <Animated.View
      testID={`infinipanel-section-${section.id}`}
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        borderRadius: 24,
        borderWidth: 1.5,
        borderStyle: isLocked ? "solid" : "dashed",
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
        <View {...drag.panHandlers} style={[{ flexDirection: "row", alignItems: "center", gap: 6 }, webCursor(isLocked ? "default" : drag.dragging ? "grabbing" : "grab")]}>
          <Icon name="Layers" size={far ? 18 : 13} color={swatch.strip} />
          <Text style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 22 : 13 }}>{section.title}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{layout.memberCount}</Text>
        </View>
        {onToggleLock ? (
          <IconAction
            theme={theme}
            icon={isLocked ? "Lock" : "LockOpen"}
            label={isLocked ? L("Unlock section", "解锁分区") : L("Lock section position", "锁定分区位置")}
            onPress={() => onToggleLock(section.id)}
            tint={isLocked ? c.foreground : undefined}
            active={isLocked}
            size={13}
          />
        ) : null}
        <IconAction theme={theme} icon="ChevronDown" label={L("Collapse section", "收起分区")} onPress={() => onToggle(section.id)} size={13} />
        <IconAction theme={theme} icon="Sliders" label={L("Edit section", "编辑分区")} onPress={() => onEdit(section.id)} size={13} />
      </View>
      {layout.memberCount === 0 ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 18 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {L("Empty section · Click the settings icon above to add workspaces", "空分区 · 点击上方设置图标可将工作区加入此分区")}
          </Text>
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
  multiSelected,
  connectingMode,
  dropTarget,
  highlightedAgentId,
  previewingAgentId,
  compact,
  onSelect,
  onDrop,
  onToggle,
  onToggleLock,
  onUnpin,
  onResize,
  onQuickAddCard,
  onQuickDispatch,
  onStartConnect,
  onOpenWorkspace,
  onOpenAgent,
  onDropAgent,
  onAgentDragChange,
  onResetWorkspaceAgents,
  onAgentHoverChange,
  onToggleArchivedSessions,
  onFocusCompact,
  onWireHoverChange,
}: {
  region: RegionLayout;
  theme: PluginTheme;
  zoom: ZoomLevel;
  selected: boolean;
  multiSelected?: boolean;
  connectingMode?: boolean;
  /** Highlight cue while dragging a card whose center is over this workspace. */
  dropTarget?: "attach" | "stay" | null;
  highlightedAgentId: string | null;
  previewingAgentId?: string | null;
  compact: boolean;
  onSelect(workspaceId: string): void;
  onDrop(key: string, delta: Point): void;
  onToggle(workspaceId: string): void;
  onToggleLock?(workspaceId: string): void;
  onUnpin(workspaceId: string): void;
  onResize?(workspaceId: string, size: { w: number; h: number } | null): void;
  onQuickAddCard(workspaceId: string): void;
  onQuickDispatch(workspaceId: string): void;
  onStartConnect?(from: ConnectorEndpoint, label: string): void;
  onOpenWorkspace(workspaceId: string): void;
  onOpenAgent(agentId: string): void;
  onDropAgent?(workspaceId: string, agentId: string, delta: Point): void;
  onAgentDragChange?(agentId: string, dragging: boolean): void;
  onResetWorkspaceAgents?(workspaceId: string): void;
  onAgentHoverChange?(agentId: string, hovered: boolean): void;
  onToggleArchivedSessions?(workspaceId: string): void;
  onFocusCompact?(workspaceId: string): void;
  onWireHoverChange?(workspaceId: string, hovered: boolean): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const ws = region.workspace;
  const tone: Tone = ws.archived ? "archived" : workspaceTone(ws.status);
  const alert = tone === "need" || tone === "fail";
  const sharedOffset = useRegionDragOffset(ws.id);
  const subtreeOffset = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const [draggingSubtree, setDraggingSubtree] = useState<{ rootId: string; memberIds: ReadonlySet<string> } | null>(null);
  const draggingSubtreeRef = useRef<{ rootId: string; memberIds: ReadonlySet<string> } | null>(null);
  const [previewSize, setPreviewSize] = useState<{ w: number; h: number } | null>(null);
  const regionRootRef = useRef<View | null>(null);
  const onWireHoverRef = useRef(onWireHoverChange);
  onWireHoverRef.current = onWireHoverChange;
  const hasWireHover = Boolean(onWireHoverChange);

  useEffect(() => {
    if (!hasWireHover) return;
    return attachWebHover(regionRootRef.current, (over) => onWireHoverRef.current?.(ws.id, over), { ignoreWhilePressed: true });
  }, [ws.id, region.collapsed, hasWireHover]);

  const handleAgentDragChange = (agentId: string, active: boolean) => {
    if (active) {
      const memberIds = agentSubtreeIds(region.nodes, agentId);
      if (memberIds.size > 1) {
        subtreeOffset.setValue({ x: 0, y: 0 });
        const next = { rootId: agentId, memberIds };
        draggingSubtreeRef.current = next;
        setDraggingSubtree(next);
      } else {
        draggingSubtreeRef.current = null;
        setDraggingSubtree(null);
      }
    } else {
      subtreeOffset.setValue({ x: 0, y: 0 });
      draggingSubtreeRef.current = null;
      setDraggingSubtree(null);
    }
    onAgentDragChange?.(agentId, active);
  };

  const handleAgentDragMove = (agentId: string, delta: Point) => {
    if (draggingSubtreeRef.current?.rootId === agentId) {
      subtreeOffset.setValue(delta);
    }
  };

  const isLocked = region.locked;
  const drag = useDraggable({
    enabled: !ws.archived && !connectingMode && !isLocked,
    sharedOffset,
    onTap: () => {
      if (connectingMode) onSelect(ws.id);
      else if (compact && onFocusCompact) onFocusCompact(ws.id);
      else if (region.collapsed) onToggle(ws.id);
      else onSelect(ws.id);
    },
    onDrop: (delta) => {
      if (!isLocked) onDrop(region.key, delta);
    },
  });
  const r = region.rect;
  const far = zoom === "far";
  const isActive = selected || Boolean(multiSelected);
  const isDropHighlight = Boolean(dropTarget) && !region.collapsed && !ws.archived;
  const border = isDropHighlight
    ? c.accent
    : connectingMode
      ? withAlpha(c.accent, 0.85)
      : isActive
        ? c.accent
        : alert
          ? toneColor(theme, tone)
          : tone === "run"
            ? withAlpha(c.accent, 0.72)
            : withAlpha(c.border, 1);

  if (region.collapsed) {
    return (
      <Animated.View
        ref={regionRootRef}
        style={[
          {
            position: "absolute",
            left: r.x,
            top: r.y,
            width: r.w,
            height: r.h,
            borderRadius: r.h / 2,
            borderWidth: alert || selected ? 2 : 1.5,
            borderStyle: isLocked ? "solid" : "dashed",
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
        <View {...drag.panHandlers} style={[{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10, height: "100%" }, webCursor(ws.archived || isLocked ? "default" : drag.dragging ? "grabbing" : "grab")]}>
          <Dot theme={theme} tone={tone} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 22 : 14, maxWidth: 230 }}>
            {ws.name}
          </Text>
          {far ? null : (
            <>
              <ToneCounts theme={theme} tones={region.tones} />
              {region.todoTotal > 0 ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  {L(`${region.todoDone}/${region.todoTotal} todo${region.todoTotal === 1 ? "" : "s"}`, `${region.todoDone}/${region.todoTotal} 待办`)}
                </Text>
              ) : null}
            </>
          )}
        </View>
        {!far ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {!ws.archived && onToggleLock ? (
              <IconAction
                theme={theme}
                icon={isLocked ? "Lock" : "LockOpen"}
                label={isLocked ? L("Unlock workspace", "解锁工作区") : L("Lock workspace position", "锁定工作区位置")}
                onPress={() => onToggleLock(ws.id)}
                tint={isLocked ? c.foreground : undefined}
                active={isLocked}
              />
            ) : null}
            {region.pinned && !isLocked ? <IconAction theme={theme} icon="PinOff" label={L("Unpin position", "取消固定位置")} onPress={() => onUnpin(ws.id)} /> : null}
            <IconAction theme={theme} icon="ChevronRight" label={L("Expand workspace", "展开工作区")} onPress={() => onToggle(ws.id)} />
            <IconAction theme={theme} icon="ArrowUpRight" label={L("Open workspace", "打开工作区")} onPress={() => onOpenWorkspace(ws.id)} tint={c.accent} />
          </View>
        ) : null}
      </Animated.View>
    );
  }

  return (
    <Animated.View
      ref={regionRootRef}
      pointerEvents="box-none"
      style={[
        {
          position: "absolute",
          left: r.x,
          top: r.y,
          width: r.w,
          height: r.h,
          borderRadius: 20,
          borderWidth: isDropHighlight ? 2.5 : alert || selected ? 2 : 1.5,
          borderStyle: isDropHighlight ? "dashed" : isLocked ? "solid" : "dashed",
          borderColor: border,
          backgroundColor:
            dropTarget === "attach"
              ? withAlpha(c.accent, 0.08)
              : withAlpha(c.surface1, 0.94),
          opacity: ws.archived ? 0.75 : drag.dragging ? 0.92 : 1,
          zIndex: drag.dragging ? 24 : isDropHighlight ? 10 : selected ? 6 : 3,
          transform: drag.offset.getTranslateTransform(),
        },
        webShadow(drag.dragging || dropTarget === "attach" ? "lg" : "sm"),
        webTransition("border-color 140ms ease, background-color 140ms ease"),
      ]}
    >
      {/* Floating dashed snap cue when dragging a card over this workspace */}
      {isDropHighlight && !far ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: -15,
            left: 0,
            right: 0,
            alignItems: "center",
            zIndex: 40,
          }}
        >
          <View
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 3.5,
                borderRadius: 999,
                borderWidth: 1.5,
                borderStyle: "dashed",
                borderColor: c.accent,
                backgroundColor: dropTarget === "attach" ? c.accent : c.surface0,
              },
              webShadow("md"),
            ]}
          >
            <Icon
              name={dropTarget === "attach" ? "ArrowDownToLine" : "Move"}
              size={11}
              color={dropTarget === "attach" ? c.accentForeground : c.accent}
            />
            <Text
              numberOfLines={1}
              style={{
                color: dropTarget === "attach" ? c.accentForeground : c.accent,
                fontSize: 11,
                fontWeight: "600",
              }}
            >
              {dropTarget === "attach"
                ? L(`Drop to attach to "${ws.name}"`, `松手吸附到「${ws.name}」`)
                : L("Inside workspace · Drag past border to detach", "位于工作区内 · 拖出边框放到底层画布")}
            </Text>
          </View>
        </View>
      ) : null}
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
          style={[{ flex: 1, height: "100%", flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }, webCursor(ws.archived || isLocked ? "default" : drag.dragging ? "grabbing" : "grab")]}
        >
          <Dot theme={theme} tone={tone} size={far ? 14 : 9} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 26 : 14.5, flexShrink: 1 }}>
            {ws.name}
          </Text>
          {!far ? (
            <>
              <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6, backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 10.5 }}>
                  {ws.kind === "worktree" ? "worktree" : bucketLabel(ws.status, isZh)}
                </Text>
              </View>
              {region.pinned && !isLocked ? <Icon name="Pin" size={12} color={c.accent} /> : null}
            </>
          ) : null}
        </View>
        {!far ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {!ws.archived && onStartConnect ? (
              <IconAction
                theme={theme}
                icon="Link2"
                label={L("Connect from this workspace", "从该工作区拉出连线")}
                onPress={() => onStartConnect({ type: "workspace", id: ws.id }, ws.name)}
              />
            ) : null}
            {!ws.archived ? <IconAction theme={theme} icon="Send" label={L("Dispatch task in this workspace", "在此工作区派发任务")} onPress={() => onQuickDispatch(ws.id)} /> : null}
            {!ws.archived ? <IconAction theme={theme} icon="Plus" label={L("Add card to this workspace", "在此工作区添加卡片")} onPress={() => onQuickAddCard(ws.id)} /> : null}
            {region.hasPinnedAgents && !ws.archived && onResetWorkspaceAgents ? (
              <IconAction
                theme={theme}
                icon="LayoutGrid"
                label={L("Auto-arrange sessions in this workspace", "恢复本工作区 session 自动排版")}
                onPress={() => onResetWorkspaceAgents(ws.id)}
                tint={c.accent}
              />
            ) : null}
            {region.pinned && !ws.archived && !isLocked ? <IconAction theme={theme} icon="PinOff" label={L("Unpin position", "取消固定位置")} onPress={() => onUnpin(ws.id)} tint={c.accent} /> : null}
            {!ws.archived && onToggleLock ? (
              <IconAction
                theme={theme}
                icon={isLocked ? "Lock" : "LockOpen"}
                label={isLocked ? L("Unlock workspace", "解锁工作区") : L("Lock workspace position", "锁定工作区位置")}
                onPress={() => onToggleLock(ws.id)}
                tint={isLocked ? c.foreground : undefined}
                active={isLocked}
              />
            ) : null}
            <IconAction theme={theme} icon="ChevronDown" label={L("Collapse workspace", "收起工作区")} onPress={() => onToggle(ws.id)} />
            <IconAction theme={theme} icon="ArrowUpRight" label={L("Open workspace", "打开工作区")} onPress={() => onOpenWorkspace(ws.id)} tint={c.accent} />
          </View>
        ) : null}
      </View>

      {/* Agent trees rendered in local coords so they glide with the region during drag */}
      <TreeEdges
        nodes={region.nodes}
        origin={r}
        color={withAlpha(c.border, 0.9)}
        movingIds={draggingSubtree?.memberIds ?? null}
        movingOffset={draggingSubtree ? subtreeOffset : null}
      />
      {region.nodes.map((node) => {
        const followsParent = Boolean(
          draggingSubtree && draggingSubtree.rootId !== node.agent.id && draggingSubtree.memberIds.has(node.agent.id),
        );
        return (
          <AgentCard
            key={node.agent.id}
            node={node}
            theme={theme}
            detail={!far}
            origin={r}
            highlighted={highlightedAgentId === node.agent.id}
            previewing={previewingAgentId === node.agent.id}
            draggable={!ws.archived && !connectingMode && Boolean(onDropAgent)}
            followOffset={followsParent ? subtreeOffset : null}
            onOpen={onOpenAgent}
            onDrop={
              onDropAgent
                ? (agentId, delta) => {
                    subtreeOffset.setValue({ x: 0, y: 0 });
                    draggingSubtreeRef.current = null;
                    setDraggingSubtree(null);
                    onDropAgent(ws.id, agentId, delta);
                  }
                : undefined
            }
            onDragMove={handleAgentDragMove}
            onDragChange={handleAgentDragChange}
            onHoverChange={onAgentHoverChange}
          />
        );
      })}

      {region.cardDividerX !== null ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: region.cardDividerX,
            top: G.regionHeader + G.regionPad,
            bottom: G.regionFooter + G.regionPad,
            width: 1,
            backgroundColor: withAlpha(c.border, 0.55),
          }}
        />
      ) : null}

      {region.nodes.length === 0 && region.cardCount === 0 && !far ? (
        <View style={{ position: "absolute", left: 16, right: 16, top: G.regionHeader + 14, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>
            {L("No agents yet — dispatch a task or start a chat", "还没有 agent，可以直接派发或打开对话")}
          </Text>
          {!ws.archived ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => onQuickDispatch(ws.id)}
              style={[{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 7, backgroundColor: withAlpha(c.accent, 0.14), borderWidth: 1, borderColor: withAlpha(c.accent, 0.45) }, webCursor("pointer")]}
            >
              <Icon name="Send" size={11} color={c.accent} />
              <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600" }}>{L("Dispatch", "派发")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Footer status bar (matching wireframes v0.4) */}
      {!far ? (
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: G.regionFooter,
            paddingLeft: 16,
            paddingRight: !ws.archived && !isLocked && onResize ? 28 : 16,
            borderTopWidth: 1,
            borderTopColor: withAlpha(c.border, 0.45),
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
          }}
        >
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
            {L(`${region.agentCount} agent${region.agentCount === 1 ? "" : "s"}`, `${region.agentCount} agent`)}
          </Text>
          {!ws.archived && region.archivedCount > 0 ? (
            onToggleArchivedSessions ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  region.showingArchived
                    ? L(
                        `Hide ${region.archivedCount} archived session${region.archivedCount === 1 ? "" : "s"} in this workspace`,
                        `隐藏本工作区 ${region.archivedCount} 个已归档会话`,
                      )
                    : L(
                        `Show ${region.hiddenArchived} archived session${region.hiddenArchived === 1 ? "" : "s"} in this workspace`,
                        `展开本工作区 ${region.hiddenArchived} 个已归档会话`,
                      )
                }
                onPress={(e) => {
                  (e as { stopPropagation?: () => void }).stopPropagation?.();
                  onToggleArchivedSessions(ws.id);
                }}
                style={(state) => {
                  const hovered = (state as { hovered?: boolean }).hovered === true;
                  return [
                    {
                      paddingHorizontal: 6,
                      paddingVertical: 1.5,
                      borderRadius: 6,
                      backgroundColor: region.showingArchived
                        ? withAlpha(c.accent, 0.14)
                        : hovered
                          ? withAlpha(c.foreground, 0.08)
                          : withAlpha(c.foreground, 0.04),
                    },
                    webCursor("pointer"),
                  ];
                }}
              >
                <Text
                  style={{
                    color: region.showingArchived ? c.accent : c.foregroundMuted,
                    fontSize: 10.5,
                    fontWeight: region.showingArchived ? "600" : "400",
                  }}
                >
                  {region.showingArchived
                    ? L(`Hide ${region.archivedCount} archived`, `收起 ${region.archivedCount} 归档`)
                    : L(`+${region.hiddenArchived} archived`, `+${region.hiddenArchived} 归档`)}
                </Text>
              </Pressable>
            ) : (
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                {L(`(+${region.hiddenArchived} archived)`, `(+${region.hiddenArchived} 归档)`)}
              </Text>
            )
          ) : null}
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
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{ago(ws.lastActivityAt, isZh)}</Text>
          ) : null}
        </View>
      ) : null}

      {/* Live dashed resize outline & column hint while dragging the workspace corner handle */}
      {previewSize ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: -1.5,
            top: -1.5,
            width: previewSize.w,
            height: previewSize.h,
            borderRadius: 20,
            borderWidth: 2,
            borderStyle: "dashed",
            borderColor: c.accent,
            backgroundColor: withAlpha(c.accent, 0.05),
            zIndex: 41,
          }}
        >
          <View
            style={[
              {
                position: "absolute",
                right: 12,
                bottom: 10,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 999,
                backgroundColor: c.accent,
              },
              webShadow("sm"),
            ]}
          >
            <Text style={{ color: c.accentForeground, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
              {(() => {
                const cardReserve = region.cardCount > 0 ? WORKSPACE_CARD_SIZE.w + 28 : 0;
                const availW = Math.max(G.mainW, previewSize.w - G.regionPad * 2 - cardReserve);
                const cols = Math.max(1, Math.floor((availW + G.treeGap) / (G.mainW + G.treeGap)));
                return L(`${cols} col · ${previewSize.w}×${previewSize.h}`, `${cols} 列 · ${previewSize.w}×${previewSize.h}`);
              })()}
            </Text>
          </View>
        </View>
      ) : null}

      {/* Manual workspace frame resize handle (hidden when archived, locked, or connecting) */}
      {!ws.archived && !isLocked && !connectingMode && onResize ? (
        <CardResizeHandle
          theme={theme}
          width={r.w}
          height={r.h}
          minWidth={G.regionMinW}
          minHeight={140}
          maxWidth={2600}
          maxHeight={2200}
          large={far}
          subtle={!selected && !previewSize}
          label={L(
            "Drag to resize workspace (double-click to reset auto size)",
            "拖动调整工作区宽/高（双击恢复自动尺寸）",
          )}
          onPreview={setPreviewSize}
          onCommit={(size) => onResize(ws.id, size)}
          onDoubleClick={region.customSized ? () => onResize(ws.id, null) : undefined}
        />
      ) : null}
    </Animated.View>
  );
});

// ---------- Freeform Card (Sticky Note / Todo / Link / File / Image) with Contextual Action Bar ----------

function ImageCardBody({
  projectId,
  card,
  theme,
  width,
  height,
  far,
  dragging,
  locked,
  panHandlers,
}: {
  projectId: string;
  card: Card;
  theme: PluginTheme;
  width: number;
  height: number;
  far: boolean;
  dragging: boolean;
  locked: boolean;
  panHandlers: object;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const { uri, loading, error } = useCardImageUri(projectId, card.imageId, card.url);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [uri]);

  const hasCaption = Boolean(card.text.trim());
  const captionH = hasCaption ? 26 : 0;
  const innerW = Math.max(100, width - IMAGE_CARD_PAD_X);
  const ratio = card.imageWidth && card.imageHeight ? card.imageWidth / card.imageHeight : null;
  const imgH = ratio
    ? Math.max(80, Math.round(innerW / ratio))
    : Math.max(100, height - IMAGE_CARD_CHROME_H - captionH);

  return (
    <View {...panHandlers} style={[{ gap: 5 }, webCursor(locked ? "default" : dragging ? "grabbing" : "grab")]}>
      <View
        style={{
          width: "100%",
          height: imgH,
          borderRadius: 8,
          overflow: "hidden",
          backgroundColor: withAlpha(c.surface0, 0.72),
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {uri && !imgFailed ? (
          <Image
            source={{ uri }}
            resizeMode="contain"
            onError={() => setImgFailed(true)}
            style={[{ width: "100%", height: "100%" }, webNoDrag()]}
          />
        ) : loading ? (
          <View style={{ alignItems: "center", gap: 6, padding: 12 }}>
            <Icon name="Image" size={20} color={c.foregroundMuted} />
            {!far ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{L("Loading image…", "正在加载图片…")}</Text> : null}
          </View>
        ) : (
          <View style={{ alignItems: "center", gap: 6, padding: 12 }}>
            <Icon name="ImageOff" size={20} color={c.foregroundMuted} />
            {!far ? (
              <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11, textAlign: "center" }}>
                {error || imgFailed ? L("Unable to load image", "图片加载失败") : L("No image selected", "尚未选择图片")}
              </Text>
            ) : null}
          </View>
        )}
      </View>
      {hasCaption && !far ? (
        <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 12, lineHeight: 16.5, paddingHorizontal: 2 }}>
          {card.text}
        </Text>
      ) : null}
    </View>
  );
}

export const CardView = memo(function CardView({
  projectId,
  layout,
  theme,
  zoom,
  selected,
  multiSelected,
  connectingMode,
  dragDetaching,
  onSelect,
  onDrop,
  onDragMove,
  onDragEnd,
  onEdit,
  onPreviewImage,
  onInlineSave,
  onResize,
  onResetSize,
  onToggleDone,
  onToggleLock,
  onOpenUrl,
  onRecolor,
  onStartConnect,
  onDuplicate,
  onDetach,
  onDelete,
  onContextMenu,
}: {
  projectId: string;
  layout: CardLayout;
  theme: PluginTheme;
  zoom: ZoomLevel;
  selected: boolean;
  multiSelected?: boolean;
  connectingMode?: boolean;
  /** True while this workspace-anchored card is being dragged outside all workspaces onto the free canvas. */
  dragDetaching?: boolean;
  onSelect(cardId: string): void;
  onDrop(key: string, delta: Point): void;
  onDragMove?(cardId: string, delta: Point): void;
  onDragEnd?(cardId: string): void;
  onEdit(cardId: string): void;
  onPreviewImage?(cardId: string): void;
  onInlineSave(cardId: string, text: string): void;
  onResize(cardId: string, size: { w: number; h: number }): void;
  onResetSize?(cardId: string): void;
  onToggleDone(cardId: string): void;
  onToggleLock?(cardId: string): void;
  onOpenUrl(url: string): void;
  onRecolor(cardId: string, color: CardColor): void;
  onStartConnect(from: ConnectorEndpoint, label: string): void;
  onDuplicate(cardId: string): void;
  onDetach(cardId: string): void;
  onDelete(cardId: string): void;
  onContextMenu?(cardId: string, clientX: number, clientY: number): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const { card, rect } = layout;
  const key = `card:${card.id}`;
  const regionOffset = useRegionDragOffset(card.workspaceId);
  const [inlineEditing, setInlineEditing] = useState(false);
  const [inlineDraft, setInlineDraft] = useState(card.text);
  const [previewSize, setPreviewSize] = useState<{ w: number; h: number } | null>(null);
  const [hovered, setHovered] = useState(false);
  const [contentHeight, setContentHeight] = useState(0);
  const cardShellRef = useRef<View | null>(null);
  const onContextMenuRef = useRef(onContextMenu);
  onContextMenuRef.current = onContextMenu;
  const lastTap = useRef(0);

  useEffect(() => attachWebHover(cardShellRef.current, setHovered), []);
  useEffect(() => {
    if (!onContextMenuRef.current) return;
    return attachWebContextMenu(
      cardShellRef.current,
      ({ clientX, clientY }) => onContextMenuRef.current?.(card.id, clientX, clientY),
      { stopPropagation: true },
    );
  }, [card.id]);

  const canInline = card.kind === "note" || card.kind === "todo";
  const isImage = card.kind === "image";
  const isLocked = Boolean(card.locked);
  const startInline = () => {
    if (isImage) {
      if (onPreviewImage) onPreviewImage(card.id);
      else onEdit(card.id);
      return;
    }
    if (!canInline) {
      onEdit(card.id);
      return;
    }
    setInlineDraft(card.text);
    setInlineEditing(true);
  };
  const commitInline = () => {
    setInlineEditing(false);
    const trimmed = inlineDraft.trim();
    if (trimmed !== card.text) onInlineSave(card.id, trimmed);
  };

  const drag = useDraggable({
    enabled: !inlineEditing && !connectingMode && !isLocked,
    onTap: () => {
      if (connectingMode) {
        onSelect(card.id);
        return;
      }
      const now = Date.now();
      if (selected && now - lastTap.current < 360) {
        startInline();
      } else if (selected) {
        lastTap.current = now;
      } else {
        lastTap.current = now;
        onSelect(card.id);
      }
    },
    onDragMove: (d) => {
      if (!isLocked) onDragMove?.(card.id, d);
    },
    onDragChange: (active) => {
      if (isLocked) return;
      if (active) onDragMove?.(card.id, { x: 0, y: 0 });
      else onDragEnd?.(card.id);
    },
    onDrop: (d) => {
      onDragEnd?.(card.id);
      if (!isLocked) onDrop(key, d);
    },
  });

  const translateX = regionOffset ? Animated.add(drag.offset.x, regionOffset.x) : drag.offset.x;
  const translateY = regionOffset ? Animated.add(drag.offset.y, regionOffset.y) : drag.offset.y;

  const swatch = cardSwatch(theme, card.color, card.kind);
  const meta = cardKindMeta(card.kind, isZh) ?? cardKindMeta("note", isZh);
  const sourceLabel =
    card.source === "sidecar"
      ? "Sidecar"
      : card.source === "auto"
        ? L("Auto", "自动")
        : card.createdBy.startsWith("agent:")
          ? "Master"
          : null;
  const glass = chromeSurface(theme);
  const displayW = previewSize?.w ?? rect.w;
  const displayH = previewSize?.h ?? rect.h;
  const isHighlighted = selected || Boolean(multiSelected);
  const clipLimit = layout.maxHeight;
  const canClip = typeof clipLimit === "number" && !inlineEditing && !previewSize;
  const overflows = canClip && contentHeight > clipLimit + 4;
  const expanded = hovered || selected || inlineEditing || Boolean(previewSize) || drag.dragging;
  const isClipped = overflows && !expanded;
  const shellMaxHeight = overflows ? (isClipped ? clipLimit : Math.max(clipLimit, contentHeight + 6)) : undefined;

  return (
    <Animated.View
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: displayW,
        zIndex: drag.dragging ? 34 : hovered && overflows ? 28 : inlineEditing || selected ? 25 : 8,
        opacity: card.done ? 0.68 : 1,
        overflow: "visible",
        transform: [{ translateX }, { translateY }],
      }}
    >
      {/* Floating cue above card when dragging it outside its workspace onto the underlying canvas */}
      {drag.dragging && dragDetaching && zoom !== "far" ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: -32,
            left: 0,
            right: 0,
            alignItems: "center",
            zIndex: 45,
          }}
        >
          <View
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 3.5,
                borderRadius: 999,
                borderWidth: 1,
                borderStyle: "dashed",
                borderColor: c.statusSuccess,
                backgroundColor: glass.bg,
              },
              webGlass(10),
              webShadow("md"),
            ]}
          >
            <Icon name="ExternalLink" size={11} color={c.statusSuccess} />
            <Text numberOfLines={1} style={{ color: c.statusSuccess, fontSize: 11, fontWeight: "600" }}>
              {L("Release to place on canvas", "松手放到底层画布")}
            </Text>
          </View>
        </View>
      ) : null}

      {/* Apple Freeform contextual floating bar right above the selected card */}
      {selected && !multiSelected && !drag.dragging && !inlineEditing && zoom !== "far" ? (
        <View
          testID="infinipanel-ui-chrome"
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
                accessibilityLabel={L(`Color: ${swatchLabel(col, isZh)}`, `颜色：${swatchLabel(col, isZh)}`)}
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
          {onToggleLock ? (
            <IconAction
              theme={theme}
              icon={isLocked ? "Lock" : "LockOpen"}
              label={isLocked ? L("Unlock card", "解锁卡片") : L("Lock card position", "锁定卡片")}
              onPress={() => onToggleLock(card.id)}
              tint={isLocked ? c.foreground : undefined}
              active={isLocked}
              size={13}
            />
          ) : null}
          {isImage && onPreviewImage ? (
            <IconAction theme={theme} icon="Maximize2" label={L("View full size", "查看大图")} onPress={() => onPreviewImage(card.id)} size={13} />
          ) : null}
          <IconAction theme={theme} icon="Pencil" label={L("Edit card", "编辑卡片")} onPress={() => onEdit(card.id)} size={13} />
          <IconAction
            theme={theme}
            icon="Link2"
            label={L("Connect to another item", "拉出自由连线")}
            onPress={() =>
              onStartConnect(
                { type: "card", id: card.id },
                card.title || stripMarkdown(card.text).slice(0, 14) || meta.label,
              )
            }
            size={13}
          />
          <IconAction theme={theme} icon="Copy" label={L("Duplicate card", "复制卡片")} onPress={() => onDuplicate(card.id)} size={13} />
          {card.workspaceId && !isLocked ? (
            <IconAction theme={theme} icon="ExternalLink" label={L("Detach to free card", "移出工作区变为自由卡片")} onPress={() => onDetach(card.id)} size={13} />
          ) : null}
          {!isLocked ? (
            <IconAction theme={theme} icon="Trash2" label={L("Delete card", "删除卡片")} onPress={() => onDelete(card.id)} tint={c.statusDanger} size={13} />
          ) : null}
        </View>
      ) : null}

      {/* Rounded clipping shell: dashed border when unlocked (draggable), solid border when locked */}
      <View
        ref={cardShellRef}
        style={[
          {
            width: "100%",
            minHeight: displayH,
            maxHeight: shellMaxHeight,
            borderRadius: 12,
            borderWidth: isHighlighted || connectingMode ? 2 : 1.5,
            borderStyle: connectingMode ? "dashed" : isLocked ? "solid" : "dashed",
            borderColor: connectingMode
              ? c.accent
              : isHighlighted
                ? c.accent
                : hovered && overflows
                  ? withAlpha(swatch.strip, 0.78)
                  : sourceLabel === "Sidecar"
                    ? withAlpha(c.statusWarning, 0.7)
                    : swatch.border,
            backgroundColor: swatch.bg,
            overflow: "hidden",
          },
          webShadow(drag.dragging || (hovered && overflows) ? "lg" : isHighlighted ? "md" : "sm"),
          overflows ? webTransition("max-height 220ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 180ms ease") : webTransition("border-color 140ms ease"),
        ]}
      >
        {/* Natural-flow content wrapper measured independently so clip maxHeight never causes layout flicker */}
        <View
          style={{ flexShrink: 0, minHeight: inlineEditing ? displayH : undefined }}
          onLayout={(e) => {
            const h = Math.ceil(e.nativeEvent.layout.height);
            if (h > 0 && Math.abs(h - contentHeight) >= 2) setContentHeight(h);
          }}
        >
          {/* Top accent strip for sticky notes */}
          {card.kind === "note" ? (
            <View
              pointerEvents="none"
              style={{
                height: 4,
                backgroundColor: withAlpha(swatch.strip, isLocked ? 0.9 : 0.72),
              }}
            />
          ) : null}

          <View style={{ padding: isImage ? 6 : 10, gap: isImage ? 4 : 5, flex: inlineEditing ? 1 : undefined }}>
        {/* Header drag handle */}
        <View
          {...drag.panHandlers}
          style={[
            {
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: isImage ? 3 : 0,
            },
            webCursor(isLocked ? "default" : drag.dragging ? "grabbing" : "grab"),
          ]}
        >
          <Icon name={meta.icon} size={12} color={swatch.strip} />
          <Text numberOfLines={1} style={{ color: isImage && card.title ? c.foreground : c.foregroundMuted, fontSize: 10.5, fontWeight: "500", flexShrink: 1 }}>
            {isImage && card.title ? card.title : meta.label}
          </Text>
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
          {isImage && (hovered || selected) && card.imageWidth && card.imageHeight && zoom !== "far" ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 9.5, fontVariant: ["tabular-nums"] }}>
              {card.imageWidth}×{card.imageHeight}
            </Text>
          ) : null}
          {inlineEditing ? (
            <Pressable
              accessibilityRole="button"
              onPress={commitInline}
              style={[{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, backgroundColor: c.accent }, webCursor("pointer")]}
            >
              <Text style={{ color: c.accentForeground, fontSize: 10, fontWeight: "600" }}>{L("Done", "完成")}</Text>
            </Pressable>
          ) : (
            <>
              {card.agentId ? <Icon name="Link2" size={11} color={c.foregroundMuted} /> : null}
              {onToggleLock && zoom !== "far" ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isLocked ? L("Unlock card", "解锁卡片") : L("Lock card", "锁定卡片")}
                  hitSlop={6}
                  onPress={(e) => {
                    (e as { stopPropagation?: () => void }).stopPropagation?.();
                    onToggleLock(card.id);
                  }}
                  style={(state) => {
                    const btnHover = (state as { hovered?: boolean }).hovered === true;
                    return [
                      {
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 22,
                        height: 20,
                        borderRadius: 6,
                        borderWidth: isLocked ? 1 : 0,
                        borderColor: isLocked ? withAlpha(c.foreground, 0.18) : "transparent",
                        backgroundColor: isLocked
                          ? btnHover
                            ? withAlpha(c.foreground, 0.16)
                            : withAlpha(c.foreground, 0.09)
                          : btnHover
                            ? withAlpha(c.foreground, 0.09)
                            : "transparent",
                        opacity: isLocked ? 1 : hovered || selected || btnHover ? 0.85 : Platform.OS === "web" ? 0.34 : 0.65,
                      },
                      webCursor("pointer"),
                    ];
                  }}
                >
                  <Icon
                    name={isLocked ? "Lock" : "LockOpen"}
                    size={11}
                    color={isLocked ? c.foreground : c.foregroundMuted}
                  />
                </Pressable>
              ) : null}
            </>
          )}
        </View>

        {/* Body */}
        <View testID="infinipanel-redactable" style={{ gap: isImage ? 4 : 5, flex: inlineEditing ? 1 : undefined }}>
        {inlineEditing ? (
          <TextInput
            autoFocus
            multiline={card.kind === "note"}
            value={inlineDraft}
            onChangeText={setInlineDraft}
            onBlur={commitInline}
            onSubmitEditing={card.kind === "todo" ? commitInline : undefined}
            placeholder={meta.placeholder}
            placeholderTextColor={c.foregroundMuted}
            style={{
              flex: 1,
              minHeight: card.kind === "note" ? 88 : 28,
              color: c.foreground,
              fontSize: 12.5,
              lineHeight: 18,
              padding: 7,
              borderRadius: 7,
              backgroundColor: withAlpha(c.surface0, 0.72),
              borderWidth: 1,
              borderColor: c.accent,
              textAlignVertical: "top",
            }}
          />
        ) : card.kind === "todo" ? (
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
            <View {...drag.panHandlers} style={[{ flex: 1, gap: 2 }, webCursor(isLocked ? "default" : drag.dragging ? "grabbing" : "grab")]}>
              {card.title ? (
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>
                  {card.title}
                </Text>
              ) : null}
              <Text
                numberOfLines={canClip ? undefined : card.size ? 12 : 3}
                style={{
                  color: c.foreground,
                  fontSize: zoom === "far" ? 18 : 13,
                  lineHeight: zoom === "far" ? 22 : 18,
                  textDecorationLine: card.done ? "line-through" : "none",
                }}
              >
                {card.text || L("(Empty todo)", "（空待办）")}
              </Text>
            </View>
          </View>
        ) : card.kind === "image" ? (
          <ImageCardBody
            projectId={projectId}
            card={card}
            theme={theme}
            width={displayW}
            height={displayH}
            far={zoom === "far"}
            dragging={drag.dragging}
            locked={isLocked}
            panHandlers={drag.panHandlers}
          />
        ) : card.kind === "file" ? (
          <View {...drag.panHandlers} style={[{ gap: 3 }, webCursor(isLocked ? "default" : drag.dragging ? "grabbing" : "grab")]}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: zoom === "far" ? 17 : 12.5, fontWeight: "600" }}>
              {card.filePath || card.title || card.text || L("(No file path)", "（未指定文件）")}
            </Text>
            {card.filePath && card.text && card.text !== card.filePath ? (
              <Text numberOfLines={canClip ? undefined : card.size ? 8 : 2} style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>
                {card.text}
              </Text>
            ) : null}
          </View>
        ) : (
          <View {...drag.panHandlers} style={[{ gap: 4, flex: 1 }, webCursor(isLocked ? "default" : drag.dragging ? "grabbing" : "grab")]}>
            {card.title ? (
              <Text numberOfLines={1} style={{ color: c.foreground, fontSize: zoom === "far" ? 19 : 13.5, fontWeight: "600" }}>
                {card.title}
              </Text>
            ) : null}
            {card.kind === "note" && zoom !== "far" && card.text.trim() ? (
              <NoteMarkdown
                theme={theme}
                text={card.text}
                accentColor={swatch.strip}
                onOpenUrl={onOpenUrl}
                onToggleTask={(lineIndex) => {
                  const next = toggleMarkdownTaskLine(card.text, lineIndex);
                  if (next !== card.text) onInlineSave(card.id, next);
                }}
              />
            ) : (
              <Text
                numberOfLines={canClip ? undefined : card.kind === "note" ? (card.size ? 16 : 4) : 2}
                style={{ color: c.foreground, fontSize: zoom === "far" ? 18 : 13, lineHeight: zoom === "far" ? 22 : 18 }}
              >
                {(card.kind === "note" ? stripMarkdown(card.text) : card.text) ||
                  (card.kind === "link"
                    ? card.url ?? L("(Empty link)", "（空链接）")
                    : L("(Empty note — double-click for Markdown)", "（空便签，双击输入 Markdown）"))}
              </Text>
            )}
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
          </View>
        </View>

        {/* Bottom gradient veil when clipped above the workspace divider; fades away on hover/select */}
        {isClipped ? (
          <View
            pointerEvents="none"
            style={[
              {
                position: "absolute",
                left: 0,
                right: 0,
                bottom: 0,
                height: 48,
                alignItems: "center",
                justifyContent: "flex-end",
                paddingBottom: 5,
              },
              webBottomFade(withAlpha(swatch.bg, 0.86), swatch.bg),
            ]}
          >
            {Platform.OS !== "web" ? (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: 0,
                  height: 26,
                  backgroundColor: withAlpha(swatch.bg, 0.9),
                }}
              />
            ) : null}
            {zoom !== "far" ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 8,
                  paddingVertical: 1.5,
                  borderRadius: 999,
                  backgroundColor: swatch.bg,
                  borderWidth: 1,
                  borderColor: withAlpha(swatch.border, 0.9),
                }}
              >
                <Icon name="ChevronDown" size={10} color={swatch.strip} />
                <Text style={{ color: c.foregroundMuted, fontSize: 9.5, fontWeight: "500" }}>{L("Hover to expand", "悬停展开")}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Freeform bottom-right resize corner handle (available at all zoom levels when selected & unlocked) */}
      {selected && !multiSelected && !drag.dragging && !inlineEditing && !isLocked ? (
        <CardResizeHandle
          theme={theme}
          width={displayW}
          height={displayH}
          aspectRatio={isImage && card.imageWidth && card.imageHeight ? card.imageWidth / card.imageHeight : null}
          chromeWidth={isImage ? IMAGE_CARD_PAD_X : 0}
          chromeHeight={isImage ? IMAGE_CARD_CHROME_H + (card.text.trim() ? 26 : 0) : 0}
          maxWidth={isImage ? 960 : undefined}
          maxHeight={isImage ? 820 : undefined}
          large={zoom === "far"}
          label={L("Drag to resize card (double-click to reset default size)", "拖动调整卡片大小（双击恢复默认尺寸）")}
          onPreview={setPreviewSize}
          onCommit={(size) => onResize(card.id, size)}
          onDoubleClick={card.size && onResetSize ? () => onResetSize(card.id) : undefined}
        />
      ) : null}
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
  masterPreviewing,
  onAgentHoverChange,
  onDispatchTask,
  onRunSidecar,
  onOpenReports,
  onJumpNeeds,
  onContextMenu,
  onWireHoverChange,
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
  masterPreviewing?: boolean;
  onAgentHoverChange?(agentId: string, hovered: boolean): void;
  onDispatchTask(): void;
  onRunSidecar(): void;
  onOpenReports(): void;
  onJumpNeeds(): void;
  onContextMenu?(clientX: number, clientY: number): void;
  onWireHoverChange?(hovered: boolean): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const drag = useDraggable({ enabled: true, onDrop: (d) => onDrop("ctrl", d) });
  const masterAgentId = master?.agentId ?? null;
  const hasMaster = Boolean(masterAgentId);
  const masterRunning = masterAgent?.status === "running" || masterAgent?.status === "initializing";
  const sidecarTone: Tone =
    sidecar?.state === "running" ? "run" : sidecar?.state === "error" ? "fail" : sidecar?.enabled ? "review" : "idle";

  const ctrlRef = useRef<View | null>(null);
  const onContextMenuRef = useRef(onContextMenu);
  onContextMenuRef.current = onContextMenu;
  const masterCardRef = useRef<View | null>(null);
  const onHoverRef = useRef(onAgentHoverChange);
  onHoverRef.current = onAgentHoverChange;
  const hasHover = Boolean(onAgentHoverChange);
  const onWireHoverRef = useRef(onWireHoverChange);
  onWireHoverRef.current = onWireHoverChange;
  const hasWireHover = Boolean(onWireHoverChange);

  useEffect(() => {
    if (!onContextMenuRef.current) return;
    return attachWebContextMenu(
      ctrlRef.current,
      ({ clientX, clientY }) => onContextMenuRef.current?.(clientX, clientY),
      { stopPropagation: true },
    );
  }, []);

  useEffect(() => {
    if (!hasWireHover) return;
    return attachWebHover(ctrlRef.current, (over) => onWireHoverRef.current?.(over), { ignoreWhilePressed: true });
  }, [hasWireHover]);

  useEffect(() => {
    if (!masterAgentId || !hasHover) return;
    return attachWebHover(masterCardRef.current, (over) => onHoverRef.current?.(masterAgentId, over), { ignoreWhilePressed: true });
  }, [masterAgentId, hasHover]);

  return (
    <Animated.View
      ref={ctrlRef}
      testID="infinipanel-control-zone"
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
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600", flexShrink: 0 }}>
            {L("Control Zone", "控制区")}
          </Text>
          {rect.pinned ? <Icon name="Pin" size={11} color={c.accent} /> : null}
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, marginLeft: 3, flex: 1 }}>
            {L(`${stats.regions} ws · ${stats.running} live`, `${stats.regions} 工作区 · ${stats.running} 运行`)}
          </Text>
        </View>
        {rect.pinned ? <IconAction theme={theme} icon="PinOff" label={L("Unpin control zone", "取消固定控制区")} onPress={onUnpin} size={13} /> : null}
        <IconAction theme={theme} icon="Settings" label={L("Project orchestration settings", "项目编排设置")} onPress={onOpenSettings} size={14} />
      </View>

      {/* Master Card */}
      <View
        ref={masterCardRef}
        style={[
          {
            borderRadius: 12,
            borderWidth: masterPreviewing ? 1.5 : 1,
            borderStyle: masterPreviewing || !hasMaster ? "dashed" : "solid",
            borderColor: masterPreviewing ? c.accent : hasMaster ? withAlpha(c.accent, 0.55) : c.border,
            backgroundColor: c.surface2,
            padding: 10,
            gap: 7,
          },
          webTransition("border-color 140ms ease"),
        ]}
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
            {masterPreviewing ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 5,
                  paddingVertical: 1.5,
                  borderRadius: 6,
                  backgroundColor: withAlpha(c.accent, 0.16),
                }}
              >
                <Icon name="Eye" size={10} color={c.accent} />
                <Text style={{ color: c.accent, fontSize: 10, fontWeight: "600" }}>{L("Preview", "预览")}</Text>
              </View>
            ) : null}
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
              ? L("Starting Master…", "正在启动 Master…")
              : masterError
                ? masterError
                : hasMaster
                  ? L(
                      `${masterRunning ? "Orchestrating tasks" : "Standby"} · Click to open chat`,
                      `${masterRunning ? "正在处理编排任务" : "待命"} · 点击打开对话`,
                    )
                  : L(
                      "Click to start the project Master to break down tasks, dispatch Main agents, and organize the canvas",
                      "点击启动项目总控，负责拆解任务、派发 Main 与整理画布",
                    )}
          </Text>
        </Pressable>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {masterAgent ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 7,
                paddingVertical: 2.5,
                borderRadius: 6,
                backgroundColor: c.surface0,
                borderWidth: 1,
                borderColor: c.border,
              }}
            >
              <ModelIcon model={masterAgent.model} provider={masterAgent.provider} size={12} color={c.foreground} />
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
            <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600" }}>{L("Dispatch task", "派发任务")}</Text>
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
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>{L("Sidecar Patrol", "Sidecar 巡检")}</Text>
          <View
            style={{
              paddingHorizontal: 6,
              paddingVertical: 1.5,
              borderRadius: 6,
              backgroundColor: withAlpha(sidecar?.implemented ? c.statusSuccess : c.foregroundMuted, 0.14),
            }}
          >
            <Text style={{ color: sidecar?.implemented ? c.statusSuccess : c.foregroundMuted, fontSize: 10, fontWeight: "500" }}>
              {sidecar?.implemented ? (sidecar.enabled ? L("Enabled", "已启用") : L("Disabled", "已关闭")) : L("API ready", "接口就绪")}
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
            ? L("Scanning recent chats and todos…", "正在巡检近期对话与待办…")
            : sidecar?.state === "error" && sidecar.lastError
              ? L(`Last patrol failed: ${sidecar.lastError}`, `上次巡检失败：${sidecar.lastError}`)
              : sidecar?.lastRunAt
                ? L(
                    `Last run ${ago(sidecar.lastRunAt, isZh)} · ${sidecar.lastFindingCount} finding${sidecar.lastFindingCount === 1 ? "" : "s"}`,
                    `上次 ${ago(sidecar.lastRunAt, isZh)} · 发现 ${sidecar.lastFindingCount} 项遗漏`,
                  )
                : sidecar?.implemented
                  ? sidecar.enabled
                    ? L("Waiting for next activity debounce or scheduled patrol", "等待下一次活动防抖或定时触发巡检")
                    : L("Enable in Settings to periodically catch missed todos", "在设置中启用后可定期巡检遗漏待办")
                  : L("Patrol config & report APIs ready; awaiting backend engine", "已预留巡检配置与报告接口，待后端接入巡检引擎")}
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
            <Text style={{ color: c.foreground, fontSize: 11 }}>{sidecarBusy ? L("Scanning…", "巡检中…") : L("Run now", "立即巡检")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onOpenReports} style={webCursor("pointer")}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{L("Report history", "报告历史")}</Text>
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
            {L(`${stats.needs} workspace${stats.needs === 1 ? "" : "s"} need${stats.needs === 1 ? "s" : ""} input`, `${stats.needs} 个工作区需要介入`)}
          </Text>
          <Text style={{ color: c.statusWarning, fontSize: 11 }}>{L("Locate ↗", "定位 ↗")}</Text>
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
          <Text style={{ color: c.accentForeground, fontSize: 12, fontWeight: "600" }}>
            {L(`Import ${stats.tray} existing workspace${stats.tray === 1 ? "" : "s"}`, `导入 ${stats.tray} 个已有工作区`)}
          </Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
});

// ---------- Band labels & archive ----------

export function BandLabelView({ band, theme, zoom }: { band: BandLabel; theme: PluginTheme; zoom: ZoomLevel }) {
  const { isZh } = useLang();
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: band.x, top: band.y, flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Dot theme={theme} tone={workspaceTone(band.bucket)} size={zoom === "far" ? 16 : 9} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: zoom === "far" ? 28 : 13.5, fontWeight: "600" }}>
        {bucketLabel(band.bucket, isZh)} · {band.count}
      </Text>
    </View>
  );
}

export function ArchiveView({ archive, theme, onToggle }: { archive: ArchiveLayout; theme: PluginTheme; onToggle(): void }) {
  const c = theme.colors;
  const { L } = useLang();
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
      <Text style={{ color: c.foregroundMuted, fontSize: 13.5, fontWeight: "600" }}>{L("Archive", "归档区")}</Text>
      <Icon name={archive.open ? "ChevronDown" : "ChevronRight"} size={14} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
        {L(`${archive.count} archived workspace${archive.count === 1 ? "" : "s"}`, `${archive.count} 个已归档工作区`)}
      </Text>
    </Pressable>
  );
}
