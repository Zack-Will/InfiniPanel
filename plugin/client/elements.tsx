import type { PluginTheme } from "@getpaseo/plugin";
import { memo } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import type { AgentView, Point } from "../shared/model";
import type { MasterStatus } from "../shared/orchestration";
import { AgentCard, Dot } from "./agent-card";
import { BUCKET_LABEL, workspaceTone, type ArchiveLayout, type BandLabel, type CardLayout, type RegionLayout, type Rect, type Tone, type TreeNode } from "./layout";
import { useDraggable, type ZoomLevel } from "./viewport";

export { Dot } from "./agent-card";

const TONE_ORDER: Tone[] = ["need", "fail", "run", "review", "idle", "archived"];
const TONE_LABEL: Record<Tone, string> = { need: "需介入", fail: "出错", run: "运行中", review: "待查看", idle: "空闲", archived: "已归档" };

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

function TreeEdges({ nodes, color }: { nodes: TreeNode[]; color: string }) {
  return (
    <>
      {nodes
        .filter((n) => n.parentRect)
        .map((n) => {
          const p = n.parentRect!;
          const x = p.x + 14;
          const yTop = p.y + p.h;
          const yMid = n.rect.y + 18;
          return (
            <View key={`e-${n.agent.id}`} pointerEvents="none" style={{ position: "absolute", left: 0, top: 0 }}>
              <View style={{ position: "absolute", left: x, top: yTop, width: 1.5, height: Math.max(0, yMid - yTop), backgroundColor: color }} />
              <View style={{ position: "absolute", left: x, top: yMid, width: Math.max(0, n.rect.x - x), height: 1.5, backgroundColor: color }} />
            </View>
          );
        })}
    </>
  );
}

// ---------- Workspace region ----------

export const RegionView = memo(function RegionView({
  region,
  theme,
  zoom,
  onDrop,
  onToggle,
  onOpenWorkspace,
  onOpenAgent,
}: {
  region: RegionLayout;
  theme: PluginTheme;
  zoom: ZoomLevel;
  onDrop(key: string, delta: Point): void;
  onToggle(workspaceId: string): void;
  onOpenWorkspace(workspaceId: string): void;
  onOpenAgent(agentId: string): void;
}) {
  const c = theme.colors;
  const ws = region.workspace;
  const tone: Tone = ws.archived ? "archived" : workspaceTone(ws.status);
  const alert = tone === "need" || tone === "fail";
  const drag = useDraggable({
    enabled: !ws.archived,
    onTap: () => onToggle(ws.id),
    onDrop: (delta) => onDrop(region.key, delta),
  });
  const r = region.rect;
  const far = zoom === "far";
  const border = alert ? c.statusWarning : tone === "run" ? c.accent : c.foregroundMuted;

  if (region.collapsed) {
    return (
      <Animated.View
        {...drag.panHandlers}
        style={{
          position: "absolute",
          left: r.x,
          top: r.y,
          width: r.w,
          height: r.h,
          borderRadius: r.h / 2,
          borderWidth: 1.5,
          borderStyle: "dashed",
          borderColor: border,
          backgroundColor: c.surface1,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 18,
          opacity: ws.archived ? 0.7 : 1,
          zIndex: drag.dragging ? 20 : 1,
          transform: drag.offset.getTranslateTransform(),
        }}
      >
        <Dot theme={theme} tone={tone} />
        <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 22 : 14, maxWidth: 260 }}>
          {ws.name} ▸
        </Text>
        {far ? null : <ToneCounts theme={theme} tones={region.tones} />}
      </Animated.View>
    );
  }

  return (
    <>
      <Animated.View
        pointerEvents="box-none"
        style={{
          position: "absolute",
          left: r.x,
          top: r.y,
          width: r.w,
          height: r.h,
          borderRadius: 22,
          borderWidth: alert ? 2 : 1.5,
          borderStyle: "dashed",
          borderColor: border,
          backgroundColor: c.surface1,
          opacity: ws.archived ? 0.75 : drag.dragging ? 0.85 : 1,
          zIndex: drag.dragging ? 20 : 0,
          transform: drag.offset.getTranslateTransform(),
        }}
      >
        <View {...drag.panHandlers} style={{ height: 46, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 18 }}>
          <Dot theme={theme} tone={tone} size={far ? 14 : 9} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: far ? 26 : 15, flexShrink: 1 }}>
            {ws.name} ▾
          </Text>
          {far ? null : (
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>
              {BUCKET_LABEL[ws.status]} · {region.agentCount} agent
              {region.hiddenArchived ? ` · ${region.hiddenArchived} 已归档` : ""}
              {ws.kind === "worktree" ? " · worktree" : ""}
              {region.pinned ? " · 📌" : ""}
            </Text>
          )}
          <View style={{ flex: 1 }} />
          {far ? null : (
            <Pressable accessibilityRole="button" accessibilityLabel="打开工作区" onPress={() => onOpenWorkspace(ws.id)} hitSlop={8}>
              <Text style={{ color: c.accent, fontSize: 12 }}>打开 ↗</Text>
            </Pressable>
          )}
        </View>
        {region.nodes.length === 0 && region.cardCount === 0 ? (
          <Text style={{ marginLeft: 18, color: c.foregroundMuted, fontSize: 12 }}>还没有 agent。点「打开」在这个工作区里开始对话。</Text>
        ) : null}
      </Animated.View>
      {drag.dragging ? null : (
        <>
          <TreeEdges nodes={region.nodes} color={c.border} />
          {region.nodes.map((node) => (
            <AgentCard key={node.agent.id} node={node} theme={theme} detail={!far} onOpen={onOpenAgent} />
          ))}
        </>
      )}
    </>
  );
});

// ---------- Free / region cards ----------

export const CardView = memo(function CardView({
  layout,
  theme,
  zoom,
  onDrop,
  onEdit,
  onToggleDone,
  onOpenUrl,
}: {
  layout: CardLayout;
  theme: PluginTheme;
  zoom: ZoomLevel;
  onDrop(key: string, delta: Point): void;
  onEdit(cardId: string): void;
  onToggleDone(cardId: string): void;
  onOpenUrl(url: string): void;
}) {
  const c = theme.colors;
  const { card, rect } = layout;
  const key = `card:${card.id}`;
  const drag = useDraggable({ enabled: true, onTap: () => onEdit(card.id), onDrop: (d) => onDrop(key, d) });
  const byAgent = card.createdBy.startsWith("agent:");
  const note = card.kind === "note";
  return (
    <Animated.View
      {...drag.panHandlers}
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: byAgent ? c.accent : c.border,
        backgroundColor: note ? c.surface2 : c.surface1,
        padding: 10,
        gap: 4,
        zIndex: drag.dragging ? 30 : 5,
        opacity: card.done ? 0.6 : 1,
        transform: drag.offset.getTranslateTransform(),
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 10 }}>
          {card.kind === "note" ? "📝 便签" : card.kind === "link" ? "🔗 链接" : "☐ 待办"}
          {byAgent ? " · agent 添加" : ""}
        </Text>
      </View>
      {card.kind === "todo" ? (
        <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: card.done }} onPress={() => onToggleDone(card.id)} hitSlop={8}>
            <View
              style={{
                width: 16,
                height: 16,
                marginTop: 1,
                borderRadius: 4,
                borderWidth: 1.5,
                borderColor: card.done ? c.statusSuccess : c.foregroundMuted,
                backgroundColor: card.done ? c.statusSuccess : "transparent",
              }}
            />
          </Pressable>
          <Text numberOfLines={2} style={{ flex: 1, color: c.foreground, fontSize: zoom === "far" ? 18 : 13, textDecorationLine: card.done ? "line-through" : "none" }}>
            {card.text || "（空待办）"}
          </Text>
        </View>
      ) : (
        <Text numberOfLines={card.kind === "note" ? 4 : 1} style={{ color: c.foreground, fontSize: zoom === "far" ? 18 : 13 }}>
          {card.text || (card.kind === "link" ? card.url ?? "（空链接）" : "（空便签）")}
        </Text>
      )}
      {card.kind === "link" && card.url ? (
        <Pressable accessibilityRole="link" onPress={() => onOpenUrl(card.url!)} hitSlop={6}>
          <Text numberOfLines={1} style={{ color: c.accent, fontSize: 11 }}>
            {card.url} ↗
          </Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
});

// ---------- Control zone ----------

export const ControlZone = memo(function ControlZone({
  rect,
  theme,
  stats,
  master,
  masterAgent,
  masterError,
  onDrop,
  onImport,
  onStartMaster,
  onOpenAgent,
}: {
  rect: Rect & { pinned: boolean };
  theme: PluginTheme;
  stats: { regions: number; running: number; needs: number; tray: number };
  master: MasterStatus | null;
  masterAgent: AgentView | null;
  masterError: string | null;
  onDrop(key: string, delta: Point): void;
  onImport(): void;
  onStartMaster(): void;
  onOpenAgent(agentId: string): void;
}) {
  const c = theme.colors;
  const drag = useDraggable({ enabled: true, onDrop: (d) => onDrop("ctrl", d) });
  const hasMaster = Boolean(master?.agentId);
  return (
    <Animated.View
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.w,
        minHeight: rect.h,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface1,
        padding: 12,
        gap: 10,
        zIndex: drag.dragging ? 30 : 6,
        transform: drag.offset.getTranslateTransform(),
      }}
    >
      <View {...drag.panHandlers} style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600" }}>控制区{rect.pinned ? " · 📌" : ""}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {stats.regions} 工作区 · {stats.running} 运行中
        </Text>
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => (hasMaster ? onOpenAgent(master!.agentId!) : onStartMaster())}
        style={{ borderRadius: 10, borderWidth: 1, borderStyle: "dashed", borderColor: hasMaster ? c.accent : c.border, padding: 10, gap: 3 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Text style={{ color: c.accent, fontSize: 13 }}>◆</Text>
          <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600", flex: 1 }}>Master</Text>
          {master ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>权限 {master.level}</Text> : null}
        </View>
        <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {masterError
            ? masterError
            : hasMaster
              ? `${masterAgent?.status === "running" ? "运行中" : "空闲"} · 点击打开对话`
              : "还没有 Master。点击启动，它会接管这张画布的整理和任务派发。"}
        </Text>
      </Pressable>

      {stats.tray > 0 ? (
        <Pressable accessibilityRole="button" onPress={onImport} style={{ borderRadius: 8, paddingVertical: 7, alignItems: "center", backgroundColor: c.accent }}>
          <Text style={{ color: c.accentForeground, fontSize: 12, fontWeight: "600" }}>导入 {stats.tray} 个已有工作区</Text>
        </Pressable>
      ) : null}
      {stats.needs > 0 ? <Text style={{ color: c.statusWarning, fontSize: 12 }}>{stats.needs} 个工作区需要介入</Text> : null}
    </Animated.View>
  );
});

// ---------- Band labels & archive ----------

export function BandLabelView({ band, theme, zoom }: { band: BandLabel; theme: PluginTheme; zoom: ZoomLevel }) {
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: band.x, top: band.y, flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Dot theme={theme} tone={workspaceTone(band.bucket)} size={zoom === "far" ? 16 : 9} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: zoom === "far" ? 28 : 14, fontWeight: "600" }}>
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
      style={{
        position: "absolute",
        left: r.x,
        top: r.y,
        width: r.w,
        height: archive.open ? 44 : r.h,
        borderRadius: archive.open ? 12 : r.h / 2,
        borderWidth: 1.5,
        borderStyle: "dashed",
        borderColor: c.border,
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 18,
        gap: 10,
      }}
    >
      <Text style={{ color: c.foregroundMuted, fontSize: 14, fontWeight: "600" }}>归档区 {archive.open ? "▾" : "▸"}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{archive.count} 个已归档工作区</Text>
    </Pressable>
  );
}
