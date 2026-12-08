import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import type { SidecarStatus } from "../shared/contracts";
import type { AgentView, Board, Card, Snapshot, WorkspaceStatus } from "../shared/model";
import type { MasterStatus } from "../shared/orchestration";
import { Dot } from "./agent-card";
import { ago, attentionText, modelLabel } from "./format";
import { bucketLabel, cardKindMeta, useLang } from "./i18n";
import { useCardImageUri } from "./image-cache";
import { agentTone, buildTrees, workspaceTone, type CanvasLayout, type Rect, type RegionLayout } from "./layout";
import { ModelIcon } from "./model-icon";
import { NoteMarkdown } from "./note-markdown";
import { cardSwatch, withAlpha } from "./theme-tokens";
import { webCursor } from "./web";

type StatusFilter = "all" | WorkspaceStatus | "archived";

export function OutlineView({
  theme,
  compact,
  board,
  snapshot,
  layout,
  master,
  sidecar,
  onOpenAgent,
  onOpenWorkspace,
  onStartMaster,
  onToggleTodo,
  onEditCard,
  onLocateRect,
  onQuickAddCard,
  onQuickDispatch,
  expandedArchivedWs,
  onToggleArchivedSessions,
}: {
  theme: PluginTheme;
  compact: boolean;
  board: Board;
  snapshot: Snapshot;
  layout: CanvasLayout;
  master: MasterStatus | null;
  sidecar: SidecarStatus | null;
  onOpenAgent(agentId: string): void;
  onOpenWorkspace(workspaceId: string): void;
  onStartMaster(): void;
  onToggleTodo(cardId: string): void;
  onEditCard(cardId: string): void;
  onLocateRect(rect: Rect, selectCardId?: string): void;
  onQuickAddCard(workspaceId: string | null): void;
  onQuickDispatch(workspaceId?: string): void;
  expandedArchivedWs?: ReadonlySet<string>;
  onToggleArchivedSessions?(workspaceId: string): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const q = query.trim().toLowerCase();

  const filters: readonly { id: StatusFilter; label: string }[] = [
    { id: "all", label: L("All", "全部") },
    { id: "needs_input", label: L("Needs input", "需介入") },
    { id: "running", label: L("Running", "运行中") },
    { id: "attention", label: L("Needs review", "待查看") },
    { id: "done", label: L("Done", "已完成") },
    { id: "archived", label: L("Archived", "已归档") },
  ];

  const cardsByWs = useMemo(() => {
    const map = new Map<string, Card[]>();
    for (const card of board.cards) {
      const k = card.workspaceId ?? "__free";
      map.set(k, [...(map.get(k) ?? []), card]);
    }
    return map;
  }, [board.cards]);

  const agentsByWs = useMemo(() => {
    const archivedWs = new Set(snapshot.workspaces.filter((w) => w.archived).map((w) => w.id));
    const map = new Map<string, AgentView[]>();
    for (const a of snapshot.agents) {
      if (!a.workspaceId) continue;
      const showArchivedHere = archivedWs.has(a.workspaceId) || Boolean(expandedArchivedWs?.has(a.workspaceId));
      if (!showArchivedHere && a.archivedAt) continue;
      map.set(a.workspaceId, [...(map.get(a.workspaceId) ?? []), a]);
    }
    return map;
  }, [snapshot.agents, snapshot.workspaces, expandedArchivedWs]);

  const regions = useMemo(() => {
    return layout.regions.filter((r) => {
      if (filter === "archived") {
        if (!r.workspace.archived) return false;
      } else if (filter !== "all") {
        if (r.workspace.archived || r.workspace.status !== filter) return false;
      }
      if (!q) return true;
      if (r.workspace.name.toLowerCase().includes(q)) return true;
      const agents = agentsByWs.get(r.workspace.id) ?? [];
      if (agents.some((a) => (a.title ?? a.id).toLowerCase().includes(q))) return true;
      const cards = cardsByWs.get(r.workspace.id) ?? [];
      return cards.some((card) => `${card.title ?? ""} ${card.text} ${card.filePath ?? ""}`.toLowerCase().includes(q));
    });
  }, [layout.regions, filter, q, agentsByWs, cardsByWs]);

  const freeCards = useMemo(() => {
    const list = cardsByWs.get("__free") ?? [];
    if (!q) return list;
    return list.filter((card) => `${card.title ?? ""} ${card.text} ${card.filePath ?? ""}`.toLowerCase().includes(q));
  }, [cardsByWs, q]);

  const renderAgentTree = (agents: AgentView[]) => {
    const { roots, children } = buildTrees(agents);
    const items: React.ReactNode[] = [];
    const walk = (agent: AgentView, depth: number) => {
      const tone = agentTone(agent);
      const attn = attentionText(agent, isZh);
      items.push(
        <Pressable
          key={agent.id}
          accessibilityRole="button"
          onPress={() => onOpenAgent(agent.id)}
          style={(state) => {
            const hovered = (state as { hovered?: boolean }).hovered === true;
            return [
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingVertical: 7,
                paddingLeft: 12 + depth * 18,
                paddingRight: 10,
                borderRadius: 8,
                backgroundColor: hovered ? c.surface2 : "transparent",
              },
              webCursor("pointer"),
            ];
          }}
        >
          {depth > 0 ? <Text style={{ color: c.border, fontSize: 12 }}>├</Text> : null}
          <Dot theme={theme} tone={tone} size={7} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: depth === 0 ? "500" : "400", flex: 1 }}>
            {agent.title ?? L("Untitled agent", "未命名 agent")}
          </Text>
          {attn ? (
            <Text style={{ color: tone === "fail" ? c.statusDanger : c.statusWarning, fontSize: 11, fontWeight: "600" }}>{attn}</Text>
          ) : null}
          {!compact ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, maxWidth: 165 }}>
              <ModelIcon model={agent.model} provider={agent.provider} size={12} color={c.foregroundMuted} />
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, flexShrink: 1 }}>
                {modelLabel(agent)}
              </Text>
            </View>
          ) : null}
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{ago(agent.updatedAt, isZh)}</Text>
        </Pressable>,
      );
      for (const child of children.get(agent.id) ?? []) walk(child, depth + 1);
    };
    for (const root of roots) walk(root, 0);
    return items;
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{
        paddingTop: compact ? 64 : 74,
        paddingHorizontal: compact ? 12 : 24,
        paddingBottom: compact ? 80 : 40,
        gap: 14,
        maxWidth: 960,
        width: "100%",
        alignSelf: "center",
      }}
    >
      {/* Search & Status Filters */}
      <View style={{ gap: 10 }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 12,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.surface1,
          }}
        >
          <Icon name="Search" size={14} color={c.foregroundMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={L("Filter workspaces, agents, or cards…", "过滤工作区、agent 或卡片…")}
            placeholderTextColor={c.foregroundMuted}
            style={{ flex: 1, color: c.foreground, fontSize: 13.5, paddingVertical: 9 }}
          />
          {query ? (
            <Pressable accessibilityRole="button" onPress={() => setQuery("")} style={webCursor("pointer")}>
              <Icon name="X" size={13} color={c.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {filters.map((f) => {
            const on = filter === f.id;
            return (
              <Pressable
                key={f.id}
                accessibilityRole="button"
                onPress={() => setFilter(f.id)}
                style={[
                  {
                    paddingHorizontal: 11,
                    paddingVertical: 5,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: on ? c.accent : c.border,
                    backgroundColor: on ? withAlpha(c.accent, 0.14) : c.surface1,
                  },
                  webCursor("pointer"),
                ]}
              >
                <Text style={{ color: on ? c.accent : c.foregroundMuted, fontSize: 12, fontWeight: on ? "600" : "400" }}>{f.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* Control Zone summary row */}
      <View
        style={{
          borderRadius: 14,
          borderWidth: 1,
          borderColor: withAlpha(c.accent, 0.4),
          backgroundColor: c.surface1,
          padding: 12,
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "stretch" : "center",
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Icon name="Compass" size={15} color={c.accent} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600" }}>
              {L("Control Zone", "控制区")} · Master {master ? `(${master.level})` : ""}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>
              {master?.agentId ? L("Master ready", "Master 已就绪") : L("Master not started", "尚未启动 Master")} · Sidecar{" "}
              {sidecar?.implemented
                ? sidecar.enabled
                  ? L("Enabled", "已启用")
                  : L("Disabled", "已关闭")
                : L("API ready", "接口就绪")}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => (master?.agentId ? onOpenAgent(master.agentId) : onStartMaster())}
            style={[
              { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: c.accent },
              webCursor("pointer"),
            ]}
          >
            <Text style={{ color: c.accentForeground, fontSize: 12, fontWeight: "600" }}>
              {master?.agentId ? L("Open Master", "打开 Master") : L("Start Master", "启动 Master")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => onQuickDispatch()}
            style={[
              { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface2 },
              webCursor("pointer"),
            ]}
          >
            <Text style={{ color: c.foreground, fontSize: 12 }}>{L("Dispatch task", "派发任务")}</Text>
          </Pressable>
        </View>
      </View>

      {/* Workspace list */}
      {regions.length === 0 ? (
        <View style={{ padding: 28, alignItems: "center", borderRadius: 14, borderWidth: 1, borderStyle: "dashed", borderColor: c.border }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{L("No matching workspaces", "没有匹配的工作区")}</Text>
        </View>
      ) : (
        regions.map((region) => {
          const ws = region.workspace;
          const wsAgents = agentsByWs.get(ws.id) ?? [];
          const wsCards = cardsByWs.get(ws.id) ?? [];
          const tone = ws.archived ? "archived" : workspaceTone(ws.status);
          return (
            <View
              key={region.key}
              style={{
                borderRadius: 14,
                borderWidth: 1,
                borderColor: tone === "need" ? withAlpha(c.statusWarning, 0.7) : c.border,
                backgroundColor: c.surface1,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  borderBottomWidth: wsAgents.length || wsCards.length ? 1 : 0,
                  borderBottomColor: withAlpha(c.border, 0.5),
                }}
              >
                <Dot theme={theme} tone={tone} />
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600", flex: 1 }}>
                  {ws.name}
                </Text>
                {region.locked ? <Icon name="Lock" size={12} color={c.foregroundMuted} /> : null}
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>
                  {ws.archived ? L("Archived", "已归档") : bucketLabel(ws.status, isZh)}
                </Text>
                {!ws.archived && region.archivedCount > 0 && onToggleArchivedSessions ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onToggleArchivedSessions(ws.id)}
                    style={[
                      {
                        paddingHorizontal: 7,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: region.showingArchived ? withAlpha(c.accent, 0.14) : c.surface2,
                      },
                      webCursor("pointer"),
                    ]}
                  >
                    <Text style={{ color: region.showingArchived ? c.accent : c.foregroundMuted, fontSize: 11 }}>
                      {region.showingArchived
                        ? L(`Hide ${region.archivedCount} archived`, `收起 ${region.archivedCount} 归档`)
                        : L(`+${region.hiddenArchived} archived`, `+${region.hiddenArchived} 归档`)}
                    </Text>
                  </Pressable>
                ) : null}
                {ws.diffStat && (ws.diffStat.additions > 0 || ws.diffStat.deletions > 0) ? (
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                    +{ws.diffStat.additions} −{ws.diffStat.deletions}
                  </Text>
                ) : null}
                <Pressable accessibilityRole="button" onPress={() => onLocateRect(region.rect)} style={[{ paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, backgroundColor: c.surface2 }, webCursor("pointer")]}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{L("Locate", "定位")}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => onOpenWorkspace(ws.id)} style={[{ paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, backgroundColor: withAlpha(c.accent, 0.14) }, webCursor("pointer")]}>
                  <Text style={{ color: c.accent, fontSize: 11, fontWeight: "600" }}>{L("Open ↗", "打开 ↗")}</Text>
                </Pressable>
              </View>

              {wsAgents.length ? <View style={{ paddingVertical: 4 }}>{renderAgentTree(wsAgents)}</View> : null}

              {wsCards.length ? (
                <View style={{ padding: 10, paddingTop: 4, gap: 6 }}>
                  {wsCards.map((card) => (
                    <OutlineCardRow key={card.id} projectId={board.projectId} card={card} theme={theme} onToggleTodo={onToggleTodo} onEditCard={onEditCard} />
                  ))}
                </View>
              ) : null}
            </View>
          );
        })
      )}

      {/* Free cards */}
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
            {L(`Free cards (${freeCards.length})`, `自由卡片 (${freeCards.length})`)}
          </Text>
          <Pressable accessibilityRole="button" onPress={() => onQuickAddCard(null)} style={webCursor("pointer")}>
            <Text style={{ color: c.accent, fontSize: 12 }}>{L("+ Add free card", "+ 添加自由卡片")}</Text>
          </Pressable>
        </View>
        {freeCards.map((card) => (
          <OutlineCardRow key={card.id} projectId={board.projectId} card={card} theme={theme} onToggleTodo={onToggleTodo} onEditCard={onEditCard} />
        ))}
      </View>
    </ScrollView>
  );
}

function OutlineImageRow({
  projectId,
  card,
  theme,
  onEditCard,
}: {
  projectId: string;
  card: Card;
  theme: PluginTheme;
  onEditCard(id: string): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const sw = cardSwatch(theme, card.color, card.kind);
  const meta = cardKindMeta(card.kind, isZh);
  const { uri } = useCardImageUri(projectId, card.imageId, card.url);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onEditCard(card.id)}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: sw.border,
          backgroundColor: sw.bg,
        },
        webCursor("pointer"),
      ]}
    >
      <View
        style={{
          width: 44,
          height: 34,
          borderRadius: 6,
          overflow: "hidden",
          backgroundColor: c.surface0,
          borderWidth: 1,
          borderColor: c.border,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {uri ? <Image source={{ uri }} resizeMode="cover" style={{ width: "100%", height: "100%" }} /> : <Icon name="Image" size={14} color={c.foregroundMuted} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>
          {card.title || card.text || L("Image", "图片")}
        </Text>
        {card.imageWidth && card.imageHeight ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
            {card.imageWidth}×{card.imageHeight}
          </Text>
        ) : null}
      </View>
      {card.locked ? <Icon name="Lock" size={12} color={c.foregroundMuted} /> : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{meta.label}</Text>
    </Pressable>
  );
}

function OutlineCardRow({
  projectId,
  card,
  theme,
  onToggleTodo,
  onEditCard,
}: {
  projectId?: string;
  card: Card;
  theme: PluginTheme;
  onToggleTodo(id: string): void;
  onEditCard(id: string): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const sw = cardSwatch(theme, card.color, card.kind);
  const meta = cardKindMeta(card.kind, isZh) ?? cardKindMeta("note", isZh);

  if (card.kind === "image") {
    return <OutlineImageRow projectId={projectId ?? ""} card={card} theme={theme} onEditCard={onEditCard} />;
  }

  if (card.kind === "note") {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => onEditCard(card.id)}
        style={[
          {
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: sw.border,
            backgroundColor: sw.bg,
          },
          webCursor("pointer"),
        ]}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name={meta.icon} size={13} color={sw.strip} />
          {card.title ? (
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", flex: 1 }}>
              {card.title}
            </Text>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          {card.locked ? <Icon name="Lock" size={12} color={c.foregroundMuted} /> : null}
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{meta.label}</Text>
        </View>
        {card.text.trim() ? (
          <NoteMarkdown theme={theme} text={card.text} accentColor={sw.strip} compact />
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{L("(Empty note)", "（空便签）")}</Text>
        )}
      </Pressable>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onEditCard(card.id)}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: sw.border,
          backgroundColor: sw.bg,
          opacity: card.done ? 0.65 : 1,
        },
        webCursor("pointer"),
      ]}
    >
      {card.kind === "todo" ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: card.done }}
          hitSlop={8}
          onPress={(e) => {
            (e as { stopPropagation?: () => void }).stopPropagation?.();
            onToggleTodo(card.id);
          }}
          style={{
            width: 16,
            height: 16,
            borderRadius: 4,
            borderWidth: 1.5,
            borderColor: card.done ? c.statusSuccess : c.foregroundMuted,
            backgroundColor: card.done ? c.statusSuccess : "transparent",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {card.done ? <Icon name="Check" size={10} color={c.accentForeground} /> : null}
        </Pressable>
      ) : (
        <Icon name={meta.icon} size={13} color={sw.strip} />
      )}
      <Text
        numberOfLines={1}
        style={{
          color: c.foreground,
          fontSize: 12.5,
          flex: 1,
          textDecorationLine: card.kind === "todo" && card.done ? "line-through" : "none",
        }}
      >
        {card.title ? `${card.title} · ` : ""}
        {card.text || card.filePath || card.url || L("(Empty card)", "（空卡片）")}
      </Text>
      {card.locked ? <Icon name="Lock" size={12} color={c.foregroundMuted} /> : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{meta.label}</Text>
    </Pressable>
  );
}

// ---------- Compact Mobile Focus Mode (wireframes v0.4 §02b) ----------

export function CompactFocusView({
  projectId,
  theme,
  region,
  cards,
  onBack,
  onOpenWorkspace,
  onOpenAgent,
  onToggleTodo,
  onEditCard,
  onAddTodo,
  onDispatch,
}: {
  projectId?: string;
  theme: PluginTheme;
  region: RegionLayout;
  cards: Card[];
  onBack(): void;
  onOpenWorkspace(workspaceId: string): void;
  onOpenAgent(agentId: string): void;
  onToggleTodo(cardId: string): void;
  onEditCard(cardId: string): void;
  onAddTodo(): void;
  onDispatch(): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const ws = region.workspace;
  const tone = ws.archived ? "archived" : workspaceTone(ws.status);
  const { roots, children } = useMemo(() => buildTrees(region.nodes.map((n) => n.agent)), [region.nodes]);

  const renderBranch = (agent: AgentView, depth: number): React.ReactNode => {
    const kids = children.get(agent.id) ?? [];
    const t = agentTone(agent);
    const attn = attentionText(agent, isZh);
    return (
      <View key={agent.id} style={{ gap: 6 }}>
        <Pressable
          accessibilityRole="button"
          onPress={() => onOpenAgent(agent.id)}
          style={{
            borderRadius: 12,
            borderWidth: 1,
            borderColor: t === "need" ? c.statusWarning : c.border,
            backgroundColor: depth === 0 ? c.surface2 : c.surface1,
            padding: 11,
            gap: 4,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Dot theme={theme} tone={t} />
            <Text style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600", flex: 1 }}>
              {agent.title ?? L("Untitled agent", "未命名 agent")}
            </Text>
            {attn ? <Text style={{ color: c.statusWarning, fontSize: 11, fontWeight: "600" }}>{attn}</Text> : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <ModelIcon model={agent.model} provider={agent.provider} size={12} color={c.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flex: 1 }}>
              {modelLabel(agent)} · {ago(agent.updatedAt, isZh)}
            </Text>
          </View>
        </Pressable>
        {kids.length > 0 ? (
          <View style={{ marginLeft: 14, borderLeftWidth: 1.5, borderLeftColor: c.border, paddingLeft: 10, gap: 6 }}>
            {kids.map((k) => renderBranch(k, depth + 1))}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: c.surface1 }}>
        <Pressable accessibilityRole="button" onPress={onBack} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Icon name="ChevronLeft" size={15} color={c.accent} />
          <Text style={{ color: c.accent, fontSize: 13.5, fontWeight: "600" }}>{L("Canvas", "画布")}</Text>
        </Pressable>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14.5, fontWeight: "600", flex: 1 }}>
          {ws.name}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => onOpenWorkspace(ws.id)} style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: 7, backgroundColor: withAlpha(c.accent, 0.14) }}>
          <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{L("Open ↗", "打开 ↗")}</Text>
        </Pressable>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Dot theme={theme} tone={tone} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {bucketLabel(ws.status, isZh)} · {ws.kind}
            {ws.diffStat ? ` · +${ws.diffStat.additions} −${ws.diffStat.deletions}` : ""}
            {ws.lastActivityAt ? ` · ${ago(ws.lastActivityAt, isZh)}` : ""}
          </Text>
        </View>

        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
              {L(`AGENT TREE (${region.agentCount})`, `AGENT 树 (${region.agentCount})`)}
            </Text>
            <Pressable accessibilityRole="button" onPress={onDispatch}>
              <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{L("+ Dispatch task", "+ 派发任务")}</Text>
            </Pressable>
          </View>
          {roots.length ? (
            roots.map((r) => renderBranch(r, 0))
          ) : (
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>{L("No agents in this workspace yet.", "这个工作区还没有 agent。")}</Text>
          )}
        </View>

        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
              {L(`Cards & Todos (${cards.length})`, `卡片与待办 (${cards.length})`)}
            </Text>
            <Pressable accessibilityRole="button" onPress={onAddTodo}>
              <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{L("+ Add card", "+ 添加卡片")}</Text>
            </Pressable>
          </View>
          {cards.length ? (
            cards.map((card) => (
              <OutlineCardRow key={card.id} projectId={projectId} card={card} theme={theme} onToggleTodo={onToggleTodo} onEditCard={onEditCard} />
            ))
          ) : (
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>{L("No cards yet.", "还没有卡片。")}</Text>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
