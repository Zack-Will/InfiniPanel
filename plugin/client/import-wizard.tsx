import type { PluginTheme } from "@getpaseo/plugin";
import { Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Board, Snapshot, WorkspaceView } from "../shared/model";
import { applyImport } from "./import-logic";
import { trayWorkspaces, workspaceTone } from "./layout";
import { Dot } from "./elements";

type StatusFilter = "all" | "live" | "done" | "archived";
type RangeFilter = "all" | "7d" | "30d";

const DAY = 86400000;

function shortDate(iso: string | null): string {
  if (!iso) return "—";
  return iso.slice(5, 10);
}

function Chip({ theme, label, on, onPress }: { theme: PluginTheme; label: string; on: boolean; onPress(): void }) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: on ? c.accent : c.border,
        backgroundColor: on ? c.surface2 : "transparent",
      }}
    >
      <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

export function ImportWizard({
  open,
  theme,
  board,
  snapshot,
  onClose,
  onImport,
}: {
  open: boolean;
  theme: PluginTheme;
  board: Board;
  snapshot: Snapshot;
  onClose(): void;
  onImport(next: Board, count: number): void;
}) {
  const c = theme.colors;
  const [status, setStatus] = useState<StatusFilter>("live");
  const [range, setRange] = useState<RangeFilter>("all");
  const [deselected, setDeselected] = useState<Set<string>>(new Set());

  const tray = useMemo(() => trayWorkspaces(board, snapshot), [board, snapshot]);
  const agentCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of snapshot.agents) if (a.workspaceId) m.set(a.workspaceId, (m.get(a.workspaceId) ?? 0) + 1);
    return m;
  }, [snapshot]);

  const visible = useMemo(() => {
    const now = Date.now();
    return tray
      .filter((w) => {
        if (status === "live" && (w.archived || w.status === "done")) return false;
        if (status === "done" && (w.archived || w.status !== "done")) return false;
        if (status === "archived" && !w.archived) return false;
        if (range !== "all") {
          const limit = range === "7d" ? 7 : 30;
          if (!w.lastActivityAt || now - Date.parse(w.lastActivityAt) > limit * DAY) return false;
        }
        return true;
      })
      .sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""));
  }, [tray, status, range]);

  const picked = visible.filter((w) => !deselected.has(w.id));
  const toggle = (id: string) =>
    setDeselected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allOn = picked.length === visible.length;

  return (
    <Modal title="导入已有工作区" open={open} onOpenChange={(o) => !o && onClose()}>
      <Modal.Content scrollable={false} contentContainerStyle={{ gap: 12, padding: 16 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          这个项目还有 {tray.length} 个工作区没有上画布。每个工作区会成为画布上的一个分区，已归档的放进归档区。整次导入可以一键撤销。
        </Text>

        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, width: 40 }}>状态</Text>
            <Chip theme={theme} label="进行中" on={status === "live"} onPress={() => setStatus("live")} />
            <Chip theme={theme} label="已完成" on={status === "done"} onPress={() => setStatus("done")} />
            <Chip theme={theme} label="已归档" on={status === "archived"} onPress={() => setStatus("archived")} />
            <Chip theme={theme} label="全部" on={status === "all"} onPress={() => setStatus("all")} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, width: 40 }}>时间</Text>
            <Chip theme={theme} label="全部" on={range === "all"} onPress={() => setRange("all")} />
            <Chip theme={theme} label="最近 7 天" on={range === "7d"} onPress={() => setRange("7d")} />
            <Chip theme={theme} label="最近 30 天" on={range === "30d"} onPress={() => setRange("30d")} />
          </View>
        </View>

        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
            已选 {picked.length} / {visible.length}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setDeselected(allOn ? new Set(visible.map((w) => w.id)) : new Set())}
          >
            <Text style={{ color: c.accent, fontSize: 12 }}>{allOn ? "全不选" : "全选"}</Text>
          </Pressable>
        </View>

        <ScrollView style={{ maxHeight: 300, borderWidth: 1, borderColor: c.border, borderRadius: 10 }}>
          {visible.length === 0 ? (
            <Text style={{ padding: 16, color: c.foregroundMuted, fontSize: 12 }}>没有符合条件的工作区。</Text>
          ) : (
            visible.map((w) => {
              const on = !deselected.has(w.id);
              return (
                <Pressable
                  key={w.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggle(w.id)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    borderBottomWidth: 1,
                    borderBottomColor: c.border,
                  }}
                >
                  <View
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: 4,
                      borderWidth: 1.5,
                      borderColor: on ? c.accent : c.foregroundMuted,
                      backgroundColor: on ? c.accent : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {on ? <Text style={{ color: c.accentForeground, fontSize: 11, lineHeight: 13 }}>✓</Text> : null}
                  </View>
                  <Dot theme={theme} tone={w.archived ? "archived" : workspaceTone(w.status)} />
                  <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 13 }}>
                    {w.name}
                  </Text>
                  {w.archived ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>已归档</Text> : null}
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, width: 52, textAlign: "right" }}>
                    {agentCount.get(w.id) ?? 0} agent
                  </Text>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, width: 40, textAlign: "right" }}>
                    {shortDate(w.lastActivityAt)}
                  </Text>
                </Pressable>
              );
            })
          )}
        </ScrollView>

        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10 }}>
          <Pressable accessibilityRole="button" onPress={onClose} style={{ paddingHorizontal: 14, paddingVertical: 8 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{board.importOffered ? "取消" : "暂时跳过"}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={picked.length === 0}
            onPress={() => onImport(applyImport(board, picked), picked.length)}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: picked.length ? c.accent : c.surface2,
            }}
          >
            <Text style={{ color: picked.length ? c.accentForeground : c.foregroundMuted, fontSize: 13, fontWeight: "600" }}>
              导入 {picked.length} 个
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}
