import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { InboxItem, SidecarReport } from "../shared/contracts";
import type { LogEntry } from "../shared/model";
import { Dot } from "./agent-card";
import { ago } from "./format";
import { useLang } from "./i18n";
import type { Tone } from "./layout";
import { PermissionActionRow, type PermissionRespondHandler } from "./permission-banner";
import { chromeSurface, withAlpha } from "./theme-tokens";
import { webCursor, webGlass, webShadow } from "./web";

export type InboxTab = "inbox" | "log" | "sidecar";
type ReadFilter = "all" | "unread" | "read";

function itemTone(kind: InboxItem["kind"]): Tone {
  switch (kind) {
    case "permission_required":
    case "sidecar_finding":
      return "need";
    case "agent_error":
      return "fail";
    case "agent_finished":
      return "review";
    case "board_change":
    case "master_summary":
      return "run";
  }
}

export function InboxDrawer({
  open,
  compact,
  theme,
  tab,
  onChangeTab,
  items,
  log,
  reports,
  sidecarImplemented,
  sidecarBusy,
  actorName,
  onClose,
  onMarkAllRead,
  onMarkItemRead,
  onItemAction,
  onRespondPermission,
  onOpenAgent,
  onLocateWorkspace,
  onRevertLog,
  onRevertBatch,
  onRunSidecar,
}: {
  open: boolean;
  compact: boolean;
  theme: PluginTheme;
  tab: InboxTab;
  onChangeTab(tab: InboxTab): void;
  items: InboxItem[];
  log: LogEntry[];
  reports: SidecarReport[];
  sidecarImplemented: boolean;
  sidecarBusy: boolean;
  actorName(actor: string): string;
  onClose(): void;
  onMarkAllRead(): void;
  onMarkItemRead?(itemId: string): void;
  onItemAction(itemId: string, action: "convert_to_todo" | "send_to_master" | "dismiss" | "revert"): void;
  onRespondPermission: PermissionRespondHandler;
  onOpenAgent(agentId: string): void;
  onLocateWorkspace(workspaceId: string): void;
  onRevertLog(logId: string): void;
  onRevertBatch(batchId: string): void;
  onRunSidecar(): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const glass = chromeSurface(theme);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [readFilter, setReadFilter] = useState<ReadFilter>("all");

  if (!open) return null;

  const unreadCount = items.filter((i) => !i.read).length;
  const readCount = items.length - unreadCount;
  const visibleItems =
    readFilter === "unread" ? items.filter((i) => !i.read) : readFilter === "read" ? items.filter((i) => i.read) : items;

  const content = (
    <View style={{ flex: 1, gap: 10, minHeight: 0 }}>
      {/* Full-width top tabs (stable geometry across all sub-pages) */}
      <View style={{ flexDirection: "row", backgroundColor: c.surface0, borderRadius: 9, padding: 2 }}>
        {(
          [
            { id: "inbox", label: L(`Inbox (${items.length})`, `通知 (${items.length})`) },
            { id: "log", label: L(`History (${log.length})`, `历史 (${log.length})`) },
            { id: "sidecar", label: L("Patrol", "巡检报告") },
          ] as const
        ).map((t) => {
          const on = tab === t.id;
          return (
            <Pressable
              key={t.id}
              accessibilityRole="button"
              onPress={() => onChangeTab(t.id)}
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
              <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontWeight: on ? "600" : "400" }}>{t.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {/* Sub-page toolbar inside Inbox: read-state filter + mark-all-read action */}
      {tab === "inbox" ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            {(
              [
                { id: "all", label: L(`All (${items.length})`, `全部 (${items.length})`) },
                { id: "unread", label: L(`Unread (${unreadCount})`, `未读 (${unreadCount})`) },
                { id: "read", label: L(`Read (${readCount})`, `已读 (${readCount})`) },
              ] as const
            ).map((f) => {
              const on = readFilter === f.id;
              return (
                <Pressable
                  key={f.id}
                  accessibilityRole="button"
                  onPress={() => setReadFilter(f.id)}
                  style={[
                    {
                      paddingHorizontal: 7.5,
                      paddingVertical: 3,
                      borderRadius: 7,
                      borderWidth: 1,
                      borderColor: on ? withAlpha(c.accent, 0.5) : c.border,
                      backgroundColor: on ? withAlpha(c.accent, 0.14) : c.surface0,
                    },
                    webCursor("pointer"),
                  ]}
                >
                  <Text style={{ color: on ? c.accent : c.foregroundMuted, fontSize: 11, fontWeight: on ? "600" : "400" }}>
                    {f.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={unreadCount === 0}
            onPress={onMarkAllRead}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 3.5,
                borderRadius: 7,
                backgroundColor: unreadCount > 0 ? withAlpha(c.accent, 0.12) : "transparent",
                opacity: unreadCount > 0 ? 1 : 0.45,
              },
              webCursor(unreadCount > 0 ? "pointer" : "default"),
            ]}
          >
            <Icon name="Check" size={11} color={unreadCount > 0 ? c.accent : c.foregroundMuted} />
            <Text style={{ color: unreadCount > 0 ? c.accent : c.foregroundMuted, fontSize: 11, fontWeight: unreadCount > 0 ? "600" : "400" }}>
              {unreadCount > 0 ? L("Mark all read", "全部已读") : L("All read", "已全部已读")}
            </Text>
          </Pressable>
        </View>
      ) : null}

      <ScrollView style={{ flex: 1, maxHeight: compact ? 400 : 395 }} contentContainerStyle={{ gap: 8, paddingBottom: 6 }}>
        {tab === "inbox" ? (
          visibleItems.length === 0 ? (
            <View style={{ padding: 24, alignItems: "center", gap: 6 }}>
              <Icon name="Inbox" size={22} color={c.foregroundMuted} />
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>
                {items.length === 0
                  ? L("No pending notifications or alerts", "暂无未处理的通知或告警")
                  : readFilter === "unread"
                    ? L("No unread notifications", "没有未读通知")
                    : L("No read notifications", "暂无已读通知")}
              </Text>
            </View>
          ) : (
            visibleItems.map((item) => {
              const tone = itemTone(item.kind);
              const isBusy = busyId === item.id;
              const isBatch = Boolean(item.batchId && (item.batchCount ?? 1) > 1);
              const run = (act: "convert_to_todo" | "send_to_master" | "dismiss" | "revert") => {
                setBusyId(item.id);
                onItemAction(item.id, act);
                setTimeout(() => setBusyId((cur) => (cur === item.id ? null : cur)), 400);
              };
              return (
                <View
                  key={item.id}
                  style={{
                    borderRadius: 11,
                    borderWidth: 1,
                    borderColor: item.read ? c.border : withAlpha(tone === "need" ? c.statusWarning : c.accent, 0.5),
                    backgroundColor: item.read ? c.surface0 : c.surface2,
                    padding: 10,
                    gap: 7,
                    opacity: isBusy ? 0.6 : 1,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <View style={{ paddingTop: 5 }}>
                      <Dot theme={theme} tone={tone} size={7} />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", flexShrink: 1 }}>{item.title}</Text>
                        {isBatch ? (
                          <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5, backgroundColor: withAlpha(c.accent, 0.16) }}>
                            <Text style={{ color: c.accent, fontSize: 10, fontWeight: "600" }}>
                              {L(`${item.batchCount} items`, `${item.batchCount} 处`)}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>{item.detail}</Text>
                    </View>
                    <Text style={{ color: c.foregroundMuted, fontSize: 10.5 }}>{ago(item.createdAt, isZh)}</Text>
                  </View>

                  {/* Inline permission quick-approval buttons */}
                  {item.kind === "permission_required" && item.agentId && item.permissionRequestId ? (
                    <View style={{ paddingLeft: 15 }}>
                      <PermissionActionRow
                        theme={theme}
                        agentId={item.agentId}
                        requestId={item.permissionRequestId}
                        actions={item.permissionActions}
                        onRespond={onRespondPermission}
                      />
                    </View>
                  ) : null}

                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 15 }}>
                    {item.agentId && item.actions.includes("open_agent") ? (
                      <MiniChip theme={theme} label={L("Open chat", "查看对话")} accent onPress={() => onOpenAgent(item.agentId!)} />
                    ) : null}
                    {item.workspaceId && item.actions.includes("locate") ? (
                      <MiniChip
                        theme={theme}
                        label={L("Locate", "定位")}
                        onPress={() => {
                          onLocateWorkspace(item.workspaceId!);
                          onClose();
                        }}
                      />
                    ) : null}
                    {isBatch && item.batchId ? (
                      <MiniChip
                        theme={theme}
                        label={L(`Undo batch (${item.batchCount})`, `撤销整批 (${item.batchCount})`)}
                        accent
                        onPress={() => (item.actions.includes("revert") ? run("revert") : onRevertBatch(item.batchId!))}
                      />
                    ) : item.logId && item.actions.includes("revert") ? (
                      <MiniChip theme={theme} label={L("Undo", "撤销")} accent onPress={() => run("revert")} />
                    ) : null}
                    {item.actions.includes("convert_to_todo") ? (
                      <MiniChip theme={theme} label={L("Create todo", "转待办")} onPress={() => run("convert_to_todo")} />
                    ) : null}
                    {item.actions.includes("send_to_master") ? (
                      <MiniChip theme={theme} label={L("Send to Master", "发给 Master")} onPress={() => run("send_to_master")} />
                    ) : null}
                    {!item.read && onMarkItemRead ? (
                      <MiniChip theme={theme} label={L("Mark read", "标为已读")} onPress={() => onMarkItemRead(item.id)} />
                    ) : null}
                    {item.actions.includes("dismiss") ? (
                      <MiniChip theme={theme} label={L("Dismiss", "忽略")} onPress={() => run("dismiss")} />
                    ) : null}
                  </View>
                </View>
              );
            })
          )
        ) : tab === "log" ? (
          log.length === 0 ? (
            <View style={{ padding: 24, alignItems: "center" }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>{L("No canvas history yet", "还没有画布操作历史")}</Text>
            </View>
          ) : (
            [...log].reverse().map((entry) => {
              const isAgent = entry.actor.startsWith("agent:");
              const hasBatch = Boolean(entry.batchId && (entry.batchCount ?? 1) > 1);
              return (
                <View
                  key={entry.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    padding: 9,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: c.border,
                    backgroundColor: c.surface0,
                  }}
                >
                  <View
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      borderRadius: 6,
                      backgroundColor: withAlpha(isAgent ? c.accent : c.foregroundMuted, 0.14),
                    }}
                  >
                    <Text style={{ color: isAgent ? c.accent : c.foregroundMuted, fontSize: 10.5, fontWeight: "600" }}>
                      {isAgent ? actorName(entry.actor) : L("User", "用户")}
                    </Text>
                  </View>
                  <View style={{ flex: 1, gap: 1 }}>
                    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5 }}>
                      {entry.label}
                    </Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 10.5 }}>
                      {ago(entry.at, isZh)}
                      {hasBatch ? L(` · step ${entry.batchCount} in batch`, ` · 批次内第 ${entry.batchCount} 步`) : ""}
                    </Text>
                  </View>
                  {hasBatch && entry.batchId ? (
                    <MiniChip theme={theme} label={L("Undo batch", "整批撤销")} accent onPress={() => onRevertBatch(entry.batchId!)} />
                  ) : null}
                  <MiniChip theme={theme} label={L("Undo", "撤销")} onPress={() => onRevertLog(entry.id)} />
                </View>
              );
            })
          )
        ) : (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 10, borderRadius: 10, backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{L("Sidecar Patrol Reports", "Sidecar 巡检报告")}</Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  {sidecarImplemented
                    ? L("Patrols project gaps on a schedule or after activity", "定时或按活动防抖巡检项目遗漏项")
                    : L("Waiting for Sidecar patrol engine", "等待 Sidecar 巡检引擎接入")}
                </Text>
              </View>
              <MiniChip theme={theme} label={sidecarBusy ? L("Running…", "巡检中…") : L("Run now", "立即巡检")} accent onPress={onRunSidecar} />
            </View>
            {reports.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12, textAlign: "center", paddingVertical: 18 }}>
                {L("No patrol reports yet", "暂无巡检报告记录")}
              </Text>
            ) : (
              reports.map((rep) => (
                <View key={rep.id} style={{ padding: 10, borderRadius: 10, borderWidth: 1, borderColor: rep.status === "failed" ? withAlpha(c.statusDanger, 0.5) : c.border, backgroundColor: c.surface0, gap: 5 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Text style={{ color: rep.status === "failed" ? c.statusDanger : c.foreground, fontSize: 12.5, fontWeight: "600" }}>
                      {rep.status === "failed"
                        ? L("Patrol failed", "巡检失败")
                        : L(
                            `Inspected ${rep.inspectedAgents} ${rep.inspectedAgents === 1 ? "agent" : "agents"} · ${rep.findings.length} ${rep.findings.length === 1 ? "finding" : "findings"}`,
                            `巡检 ${rep.inspectedAgents} agent · 发现 ${rep.findings.length} 项`,
                          )}
                    </Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{ago(rep.startedAt, isZh)}</Text>
                  </View>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{rep.summary}</Text>
                </View>
              ))
            )}
          </View>
        )}
      </ScrollView>
    </View>
  );

  if (compact) {
    return (
      <Modal title={L("Inbox & History", "Inbox 与历史")} open={open} onOpenChange={(o) => !o && onClose()}>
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
          width: 372,
          maxHeight: 540,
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
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Inbox" size={14} color={c.accent} />
          <Text style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600" }}>{L("Inbox & Activity", "Inbox 与动态")}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={L("Close Inbox", "关闭 Inbox")} onPress={onClose} style={webCursor("pointer")}>
          <Icon name="X" size={14} color={c.foregroundMuted} />
        </Pressable>
      </View>
      {content}
    </View>
  );
}

function MiniChip({
  theme,
  label,
  accent,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  accent?: boolean;
  onPress(): void;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[
        {
          paddingHorizontal: 8,
          paddingVertical: 3.5,
          borderRadius: 7,
          borderWidth: 1,
          borderColor: accent ? withAlpha(c.accent, 0.5) : c.border,
          backgroundColor: accent ? withAlpha(c.accent, 0.14) : c.surface1,
        },
        webCursor("pointer"),
      ]}
    >
      <Text style={{ color: accent ? c.accent : c.foregroundMuted, fontSize: 11, fontWeight: accent ? "600" : "400" }}>{label}</Text>
    </Pressable>
  );
}
