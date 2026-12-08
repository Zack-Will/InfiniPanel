import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { InboxItem, SidecarReport } from "../shared/contracts";
import type { LogEntry } from "../shared/model";
import { Dot } from "./agent-card";
import { ago } from "./format";
import type { Tone } from "./layout";
import { chromeSurface, withAlpha } from "./theme-tokens";
import { webCursor, webGlass, webShadow } from "./web";

export type InboxTab = "inbox" | "log" | "sidecar";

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
  onItemAction,
  onOpenAgent,
  onLocateWorkspace,
  onRevertLog,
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
  onItemAction(itemId: string, action: "convert_to_todo" | "send_to_master" | "dismiss" | "revert"): void;
  onOpenAgent(agentId: string): void;
  onLocateWorkspace(workspaceId: string): void;
  onRevertLog(logId: string): void;
  onRunSidecar(): void;
}) {
  const c = theme.colors;
  const glass = chromeSurface(theme);
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!open) return null;

  const content = (
    <View style={{ flex: 1, gap: 10, minHeight: 0 }}>
      {/* Tabs + Mark all read */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ flexDirection: "row", flex: 1, backgroundColor: c.surface0, borderRadius: 9, padding: 2 }}>
          {(
            [
              { id: "inbox", label: `通知 (${items.length})` },
              { id: "log", label: `历史 (${log.length})` },
              { id: "sidecar", label: "巡检报告" },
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
        {tab === "inbox" && items.some((i) => !i.read) ? (
          <Pressable accessibilityRole="button" onPress={onMarkAllRead} style={webCursor("pointer")}>
            <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600" }}>全部已读</Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView style={{ flex: 1, maxHeight: compact ? 420 : 410 }} contentContainerStyle={{ gap: 8, paddingBottom: 6 }}>
        {tab === "inbox" ? (
          items.length === 0 ? (
            <View style={{ padding: 24, alignItems: "center", gap: 6 }}>
              <Icon name="Inbox" size={22} color={c.foregroundMuted} />
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>暂无未处理的通知或告警</Text>
            </View>
          ) : (
            items.map((item) => {
              const tone = itemTone(item.kind);
              const isBusy = busyId === item.id;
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
                    borderColor: item.read ? c.border : withAlpha(c.accent, 0.45),
                    backgroundColor: item.read ? c.surface0 : c.surface2,
                    padding: 10,
                    gap: 6,
                    opacity: isBusy ? 0.6 : 1,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <View style={{ paddingTop: 5 }}>
                      <Dot theme={theme} tone={tone} size={7} />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{item.title}</Text>
                      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>{item.detail}</Text>
                    </View>
                    <Text style={{ color: c.foregroundMuted, fontSize: 10.5 }}>{ago(item.createdAt)}</Text>
                  </View>

                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 15 }}>
                    {item.agentId && item.actions.includes("open_agent") ? (
                      <MiniChip theme={theme} label="打开对话" accent onPress={() => onOpenAgent(item.agentId!)} />
                    ) : null}
                    {item.workspaceId && item.actions.includes("locate") ? (
                      <MiniChip
                        theme={theme}
                        label="定位"
                        onPress={() => {
                          onLocateWorkspace(item.workspaceId!);
                          onClose();
                        }}
                      />
                    ) : null}
                    {item.logId && item.actions.includes("revert") ? (
                      <MiniChip theme={theme} label="撤销" accent onPress={() => run("revert")} />
                    ) : null}
                    {item.actions.includes("convert_to_todo") ? (
                      <MiniChip theme={theme} label="转待办" onPress={() => run("convert_to_todo")} />
                    ) : null}
                    {item.actions.includes("send_to_master") ? (
                      <MiniChip theme={theme} label="发给 Master" onPress={() => run("send_to_master")} />
                    ) : null}
                    {item.actions.includes("dismiss") ? (
                      <MiniChip theme={theme} label="忽略" onPress={() => run("dismiss")} />
                    ) : null}
                  </View>
                </View>
              );
            })
          )
        ) : tab === "log" ? (
          log.length === 0 ? (
            <View style={{ padding: 24, alignItems: "center" }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>还没有画布操作历史</Text>
            </View>
          ) : (
            [...log].reverse().map((entry) => {
              const isAgent = entry.actor.startsWith("agent:");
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
                      {isAgent ? actorName(entry.actor) : "用户"}
                    </Text>
                  </View>
                  <View style={{ flex: 1, gap: 1 }}>
                    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5 }}>
                      {entry.label}
                    </Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 10.5 }}>{ago(entry.at)}</Text>
                  </View>
                  <MiniChip theme={theme} label="撤销" onPress={() => onRevertLog(entry.id)} />
                </View>
              );
            })
          )
        ) : (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 10, borderRadius: 10, backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>Sidecar 巡检报告</Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  {sidecarImplemented ? "定时或按活动防抖巡检项目遗漏项" : "已接入后端 RPC 契约，等待 Sidecar 巡检引擎实现"}
                </Text>
              </View>
              <MiniChip theme={theme} label={sidecarBusy ? "巡检中…" : "立即巡检"} accent onPress={onRunSidecar} />
            </View>
            {reports.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12, textAlign: "center", paddingVertical: 18 }}>
                暂无巡检报告记录
              </Text>
            ) : (
              reports.map((rep) => (
                <View key={rep.id} style={{ padding: 10, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0, gap: 5 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>
                      巡检 {rep.inspectedAgents} 个 agent · 发现 {rep.findings.length} 项
                    </Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{ago(rep.startedAt)}</Text>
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
      <Modal title="Inbox 与历史" open={open} onOpenChange={(o) => !o && onClose()}>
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
          width: 364,
          maxHeight: 520,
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
          <Text style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600" }}>Inbox 与动态</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭 Inbox" onPress={onClose} style={webCursor("pointer")}>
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
