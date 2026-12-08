/**
 * Aggregated Todo Hub floating panel — shows standalone Todo cards AND Markdown `- [ ]` tasks
 * inside Sticky Notes in one place, clearly separated by location & source, with live checkboxes
 * and 1-click jump to the exact card on the canvas.
 */

import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  filterTodoGroups,
  type TodoSourceFilter,
  type TodoStatusFilter,
  type TodoSummary,
} from "../shared/todos";
import { Dot } from "./agent-card";
import { useLang } from "./i18n";
import { workspaceTone } from "./layout";
import { cardSwatch, chromeSurface, withAlpha } from "./theme-tokens";
import { webCursor, webGlass, webShadow } from "./web";

export function TodoHubDrawer({
  open,
  compact,
  theme,
  summary,
  onClose,
  onToggleCardDone,
  onToggleNoteTask,
  onLocateCard,
  onLocateWorkspace,
  onEditCard,
  onCreateTodo,
}: {
  open: boolean;
  compact: boolean;
  theme: PluginTheme;
  summary: TodoSummary;
  onClose(): void;
  onToggleCardDone(cardId: string): void;
  onToggleNoteTask(cardId: string, lineIndex: number): void;
  onLocateCard(cardId: string): void;
  onLocateWorkspace(workspaceId: string): void;
  onEditCard(cardId: string): void;
  onCreateTodo(): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const glass = chromeSurface(theme);
  const [statusFilter, setStatusFilter] = useState<TodoStatusFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<TodoSourceFilter>("all");

  const filteredGroups = useMemo(
    () => filterTodoGroups(summary.groups, statusFilter, sourceFilter),
    [summary.groups, statusFilter, sourceFilter],
  );

  if (!open) return null;

  const pct = summary.total > 0 ? Math.round((summary.done / summary.total) * 100) : 0;

  const content = (
    <View style={{ flex: 1, gap: 10, minHeight: 0 }}>
      {/* Completion progress strip */}
      {summary.total > 0 ? (
        <View style={{ gap: 5 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>
              {L(`Completed ${summary.done} / ${summary.total} (${pct}%)`, `已完成 ${summary.done} / ${summary.total}（${pct}%）`)}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              {L(
                `${summary.cardTotal} todo ${summary.cardTotal === 1 ? "card" : "cards"} · ${summary.noteTaskTotal} note ${summary.noteTaskTotal === 1 ? "task" : "tasks"}`,
                `${summary.cardTotal} 张待办卡 · ${summary.noteTaskTotal} 条便签任务`,
              )}
            </Text>
          </View>
          <View style={{ height: 4, borderRadius: 2, backgroundColor: c.surface0, overflow: "hidden" }}>
            <View
              style={{
                width: `${pct}%` as `${number}%`,
                height: 4,
                borderRadius: 2,
                backgroundColor: pct === 100 ? c.statusSuccess : c.accent,
              }}
            />
          </View>
        </View>
      ) : null}

      {/* Full-width stable status tabs */}
      <View style={{ flexDirection: "row", backgroundColor: c.surface0, borderRadius: 9, padding: 2 }}>
        {(
          [
            { id: "all", label: L(`All (${summary.total})`, `全部 (${summary.total})`) },
            { id: "pending", label: L(`Pending (${summary.pending})`, `未完成 (${summary.pending})`) },
            { id: "done", label: L(`Done (${summary.done})`, `已完成 (${summary.done})`) },
          ] as const
        ).map((t) => {
          const on = statusFilter === t.id;
          return (
            <Pressable
              key={t.id}
              accessibilityRole="button"
              onPress={() => setStatusFilter(t.id)}
              style={[
                {
                  flex: 1,
                  alignItems: "center",
                  paddingVertical: 5,
                  borderRadius: 7,
                  backgroundColor: on ? c.surface2 : "transparent",
                },
                webCursor("pointer"),
              ]}
            >
              <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontWeight: on ? "600" : "400" }}>
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Source sub-filter bar */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {(
          [
            { id: "all", label: L("All sources", "全部来源") },
            { id: "card", label: L(`Todo cards (${summary.cardTotal})`, `待办卡片 (${summary.cardTotal})`) },
            { id: "note", label: L(`Note tasks (${summary.noteTaskTotal})`, `便签任务 (${summary.noteTaskTotal})`) },
          ] as const
        ).map((s) => {
          const on = sourceFilter === s.id;
          return (
            <Pressable
              key={s.id}
              accessibilityRole="button"
              onPress={() => setSourceFilter(s.id)}
              style={[
                {
                  paddingHorizontal: 8,
                  paddingVertical: 3.5,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: on ? withAlpha(c.accent, 0.55) : c.border,
                  backgroundColor: on ? withAlpha(c.accent, 0.14) : c.surface0,
                },
                webCursor("pointer"),
              ]}
            >
              <Text style={{ color: on ? c.accent : c.foregroundMuted, fontSize: 11, fontWeight: on ? "600" : "400" }}>
                {s.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Grouped Todo List */}
      <ScrollView style={{ flex: 1, maxHeight: compact ? 440 : 410 }} contentContainerStyle={{ gap: 12, paddingBottom: 8 }}>
        {filteredGroups.length === 0 ? (
          <View style={{ padding: 28, alignItems: "center", gap: 8 }}>
            <Icon name="CheckSquare" size={24} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, textAlign: "center" }}>
              {summary.total === 0
                ? L("No todo cards or note tasks on this canvas yet", "当前画布还没有待办卡片或便签任务")
                : statusFilter === "pending"
                  ? L("All todos are complete!", "所有待办都已完成！")
                  : L("No todos match the current filters", "当前筛选条件下暂无匹配待办")}
            </Text>
            {summary.total === 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  onClose();
                  onCreateTodo();
                }}
                style={[
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 8,
                    backgroundColor: withAlpha(c.accent, 0.14),
                    borderWidth: 1,
                    borderColor: withAlpha(c.accent, 0.45),
                  },
                  webCursor("pointer"),
                ]}
              >
                <Icon name="Plus" size={12} color={c.accent} />
                <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{L("New todo card", "新建待办卡片")}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          filteredGroups.map((group) => {
            const hasBoth = group.todoCards.length > 0 && group.noteGroups.length > 0;
            const tone = group.archived ? "archived" : group.status ? workspaceTone(group.status) : null;
            const groupLabel =
              group.workspaceId === null
                ? L("Free Canvas", "自由画布")
                : group.label === "未命名工作区"
                  ? L("Untitled workspace", "未命名工作区")
                  : group.label;
            return (
              <View
                key={group.key}
                style={{
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: c.border,
                  backgroundColor: c.surface0,
                  overflow: "hidden",
                }}
              >
                {/* Location header (Workspace or Free Canvas) */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 7,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    backgroundColor: withAlpha(c.surface2, 0.65),
                    borderBottomWidth: 1,
                    borderBottomColor: withAlpha(c.border, 0.7),
                  }}
                >
                  {tone ? (
                    <Dot theme={theme} tone={tone} size={7} />
                  ) : (
                    <Icon name="LayoutDashboard" size={12} color={c.foregroundMuted} />
                  )}
                  <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12, fontWeight: "600", flex: 1 }}>
                    {groupLabel}
                  </Text>
                  {group.pendingCount > 0 ? (
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        borderRadius: 999,
                        backgroundColor: withAlpha(c.accent, 0.14),
                      }}
                    >
                      <Text style={{ color: c.accent, fontSize: 10, fontWeight: "600" }}>
                        {L(`${group.pendingCount} pending`, `${group.pendingCount} 待办`)}
                      </Text>
                    </View>
                  ) : (
                    <Text style={{ color: c.statusSuccess, fontSize: 10.5, fontWeight: "600" }}>{L("All done", "全部完成")}</Text>
                  )}
                  {group.workspaceId ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={L(`Locate workspace ${groupLabel}`, `定位工作区 ${groupLabel}`)}
                      onPress={() => {
                        onLocateWorkspace(group.workspaceId!);
                        if (compact) onClose();
                      }}
                      style={[
                        {
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 3,
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          borderRadius: 6,
                          backgroundColor: c.surface1,
                          borderWidth: 1,
                          borderColor: c.border,
                        },
                        webCursor("pointer"),
                      ]}
                    >
                      <Icon name="Compass" size={10.5} color={c.foregroundMuted} />
                      <Text style={{ color: c.foregroundMuted, fontSize: 10.5 }}>{L("Workspace", "工作区")}</Text>
                    </Pressable>
                  ) : null}
                </View>

                <View style={{ padding: 8, gap: 8 }}>
                  {/* Section A: Standalone Todo Cards */}
                  {group.todoCards.length > 0 ? (
                    <View style={{ gap: 6 }}>
                      {hasBoth ? (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 2 }}>
                          <Icon name="CheckSquare" size={11} color={c.foregroundMuted} />
                          <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "600" }}>
                            {L(`Standalone todo cards (${group.todoCards.length})`, `独立待办卡片 (${group.todoCards.length})`)}
                          </Text>
                        </View>
                      ) : null}

                      {group.todoCards.map((item) => {
                        const sw = cardSwatch(theme, item.color, "todo");
                        return (
                          <View
                            key={item.id}
                            style={{
                              flexDirection: "row",
                              alignItems: "flex-start",
                              gap: 8,
                              padding: 8,
                              borderRadius: 9,
                              borderWidth: 1,
                              borderColor: sw.border,
                              borderLeftWidth: 3,
                              borderLeftColor: sw.strip,
                              backgroundColor: sw.bg,
                              opacity: item.done ? 0.65 : 1,
                            }}
                          >
                            <Pressable
                              accessibilityRole="checkbox"
                              accessibilityState={{ checked: item.done }}
                              hitSlop={6}
                              onPress={() => onToggleCardDone(item.cardId)}
                              style={[
                                {
                                  width: 16,
                                  height: 16,
                                  marginTop: 1,
                                  borderRadius: 4.5,
                                  borderWidth: 1.5,
                                  borderColor: item.done ? c.statusSuccess : c.foregroundMuted,
                                  backgroundColor: item.done ? c.statusSuccess : "transparent",
                                  alignItems: "center",
                                  justifyContent: "center",
                                },
                                webCursor("pointer"),
                              ]}
                            >
                              {item.done ? <Icon name="Check" size={10} color={c.accentForeground} /> : null}
                            </Pressable>

                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={L(`Locate todo card ${item.title ?? item.text}`, `定位待办卡片 ${item.title ?? item.text}`)}
                              onPress={() => {
                                onLocateCard(item.cardId);
                                if (compact) onClose();
                              }}
                              style={[{ flex: 1, minWidth: 0, gap: 2 }, webCursor("pointer")]}
                            >
                              {item.title ? (
                                <Text
                                  numberOfLines={1}
                                  style={{
                                    color: c.foreground,
                                    fontSize: 12,
                                    fontWeight: "600",
                                    textDecorationLine: item.done ? "line-through" : "none",
                                  }}
                                >
                                  {item.title}
                                </Text>
                              ) : null}
                              <Text
                                numberOfLines={2}
                                style={{
                                  color: item.done ? c.foregroundMuted : c.foreground,
                                  fontSize: 12,
                                  lineHeight: 16.5,
                                  textDecorationLine: item.done ? "line-through" : "none",
                                }}
                              >
                                {item.text || L("(Empty todo)", "（空待办）")}
                              </Text>
                              {item.sourceLabel ? (
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 1 }}>
                                  <View
                                    style={{
                                      paddingHorizontal: 5,
                                      paddingVertical: 0.5,
                                      borderRadius: 4,
                                      backgroundColor: withAlpha(item.sourceLabel === "Sidecar" ? c.statusWarning : c.accent, 0.16),
                                    }}
                                  >
                                    <Text
                                      style={{
                                        color: item.sourceLabel === "Sidecar" ? c.statusWarning : c.accent,
                                        fontSize: 9.5,
                                        fontWeight: "600",
                                      }}
                                    >
                                      {item.sourceLabel === "自动" ? L("Auto", "自动") : item.sourceLabel}
                                    </Text>
                                  </View>
                                </View>
                              ) : null}
                            </Pressable>

                            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={L("Edit todo card", "编辑待办卡片")}
                                hitSlop={4}
                                onPress={() => onEditCard(item.cardId)}
                                style={[
                                  {
                                    width: 24,
                                    height: 24,
                                    borderRadius: 6,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    backgroundColor: withAlpha(c.surface0, 0.7),
                                  },
                                  webCursor("pointer"),
                                ]}
                              >
                                <Icon name="Pencil" size={11.5} color={c.foregroundMuted} />
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={L("Jump to card", "跳转到对应卡片")}
                                onPress={() => {
                                  onLocateCard(item.cardId);
                                  if (compact) onClose();
                                }}
                                style={[
                                  {
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 3,
                                    paddingHorizontal: 7,
                                    paddingVertical: 4,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: withAlpha(c.accent, 0.42),
                                    backgroundColor: withAlpha(c.accent, 0.12),
                                  },
                                  webCursor("pointer"),
                                ]}
                              >
                                <Icon name="ArrowUpRight" size={11} color={c.accent} />
                                <Text style={{ color: c.accent, fontSize: 10.5, fontWeight: "600" }}>{L("Locate", "定位")}</Text>
                              </Pressable>
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {/* Clear divider between standalone Todo cards and Sticky Note Markdown tasks */}
                  {hasBoth ? <View style={{ height: 1, backgroundColor: withAlpha(c.border, 0.65), marginVertical: 2 }} /> : null}

                  {/* Section B: Embedded Sticky Note Markdown Tasks */}
                  {group.noteGroups.length > 0 ? (
                    <View style={{ gap: 6 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 2 }}>
                        <Icon name="StickyNote" size={11} color={c.foregroundMuted} />
                        <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "600" }}>
                          {L(
                            `Note tasks (${group.noteGroups.reduce((s, ng) => s + ng.tasks.length, 0)})`,
                            `便签内任务 (${group.noteGroups.reduce((s, ng) => s + ng.tasks.length, 0)})`,
                          )}
                        </Text>
                      </View>

                      {group.noteGroups.map((ng) => {
                        const sw = cardSwatch(theme, ng.color, "note");
                        const noteTitle = !ng.noteTitle || ng.noteTitle === "未命名便签" ? L("Untitled note", "未命名便签") : ng.noteTitle;
                        return (
                          <View
                            key={ng.cardId}
                            style={{
                              borderRadius: 9,
                              borderWidth: 1,
                              borderColor: sw.border,
                              borderLeftWidth: 3,
                              borderLeftColor: sw.strip,
                              backgroundColor: sw.bg,
                              overflow: "hidden",
                            }}
                          >
                            {/* Parent sticky note header with direct jump */}
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 6,
                                paddingHorizontal: 8,
                                paddingVertical: 6,
                                borderBottomWidth: 1,
                                borderBottomColor: withAlpha(sw.border, 0.65),
                                backgroundColor: withAlpha(c.surface0, 0.35),
                              }}
                            >
                              <Icon name="StickyNote" size={11.5} color={sw.strip} />
                              <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 11.5, fontWeight: "600", flex: 1 }}>
                                {noteTitle}
                              </Text>
                              <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontVariant: ["tabular-nums"] }}>
                                {ng.doneCount}/{ng.totalCount}
                              </Text>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={L(`Jump to note ${noteTitle}`, `跳转到便签 ${noteTitle}`)}
                                onPress={() => {
                                  onLocateCard(ng.cardId);
                                  if (compact) onClose();
                                }}
                                style={[
                                  {
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 2.5,
                                    paddingHorizontal: 6,
                                    paddingVertical: 2.5,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: withAlpha(c.accent, 0.42),
                                    backgroundColor: withAlpha(c.accent, 0.12),
                                  },
                                  webCursor("pointer"),
                                ]}
                              >
                                <Icon name="ArrowUpRight" size={10.5} color={c.accent} />
                                <Text style={{ color: c.accent, fontSize: 10, fontWeight: "600" }}>{L("Locate note", "定位便签")}</Text>
                              </Pressable>
                            </View>

                            {/* Markdown task items inside this sticky note */}
                            <View style={{ padding: 7, gap: 5 }}>
                              {ng.tasks.map((task) => (
                                <View
                                  key={task.id}
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "flex-start",
                                    gap: 7,
                                    paddingLeft: task.indent * 12,
                                  }}
                                >
                                  <Pressable
                                    accessibilityRole="checkbox"
                                    accessibilityState={{ checked: task.done }}
                                    hitSlop={6}
                                    onPress={() => onToggleNoteTask(task.cardId, task.lineIndex)}
                                    style={[
                                      {
                                        width: 15,
                                        height: 15,
                                        marginTop: 1.5,
                                        borderRadius: 4,
                                        borderWidth: 1.5,
                                        borderColor: task.done ? c.statusSuccess : c.foregroundMuted,
                                        backgroundColor: task.done ? c.statusSuccess : "transparent",
                                        alignItems: "center",
                                        justifyContent: "center",
                                      },
                                      webCursor("pointer"),
                                    ]}
                                  >
                                    {task.done ? <Icon name="Check" size={9.5} color={c.accentForeground} /> : null}
                                  </Pressable>
                                  <Pressable
                                    accessibilityRole="button"
                                    onPress={() => {
                                      onLocateCard(task.cardId);
                                      if (compact) onClose();
                                    }}
                                    style={[{ flex: 1, minWidth: 0 }, webCursor("pointer")]}
                                  >
                                    <Text
                                      numberOfLines={2}
                                      style={{
                                        color: task.done ? c.foregroundMuted : c.foreground,
                                        fontSize: 12,
                                        lineHeight: 16.5,
                                        textDecorationLine: task.done ? "line-through" : "none",
                                      }}
                                    >
                                      {task.text}
                                    </Text>
                                  </Pressable>
                                </View>
                              ))}
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );

  if (compact) {
    return (
      <Modal title={L("Todo Hub", "待办总览")} open={open} onOpenChange={(o) => !o && onClose()}>
        <Modal.Content scrollable={false} contentContainerStyle={{ padding: 14, flex: 1 }}>
          {content}
        </Modal.Content>
      </Modal>
    );
  }

  return (
    <View
      style={[
        {
          position: "absolute",
          top: 62,
          right: 14,
          width: 416,
          maxHeight: 590,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: glass.border,
          backgroundColor: glass.bg,
          padding: 12,
          gap: 10,
          zIndex: 82,
        },
        webGlass(16),
        webShadow("lg"),
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="CheckSquare" size={14} color={c.accent} />
          <Text style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600" }}>{L("Todo Hub", "待办总览")}</Text>
          {summary.pending > 0 ? (
            <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: withAlpha(c.accent, 0.16) }}>
              <Text style={{ color: c.accent, fontSize: 10.5, fontWeight: "600" }}>
                {L(`${summary.pending} pending`, `${summary.pending} 待处理`)}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={L("New todo card", "新建待办卡片")}
            onPress={() => {
              onClose();
              onCreateTodo();
            }}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 7,
                backgroundColor: withAlpha(c.accent, 0.14),
              },
              webCursor("pointer"),
            ]}
          >
            <Icon name="Plus" size={12} color={c.accent} />
            <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600" }}>{L("New", "新建")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={L("Close Todo Hub", "关闭待办总览")}
            onPress={onClose}
            style={[{ width: 26, height: 26, borderRadius: 7, alignItems: "center", justifyContent: "center" }, webCursor("pointer")]}
          >
            <Icon name="X" size={14} color={c.foregroundMuted} />
          </Pressable>
        </View>
      </View>
      {content}
    </View>
  );
}
