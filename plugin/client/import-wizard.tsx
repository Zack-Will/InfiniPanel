import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Board, Section, Snapshot } from "../shared/model";
import { Dot } from "./elements";
import { useLang } from "./i18n";
import { applyImport } from "./import-logic";
import { trayWorkspaces, workspaceTone } from "./layout";
import { withAlpha } from "./theme-tokens";
import { webCursor } from "./web";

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
      style={[
        {
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: on ? c.accent : c.border,
          backgroundColor: on ? withAlpha(c.accent, 0.14) : "transparent",
        },
        webCursor("pointer"),
      ]}
    >
      <Text style={{ color: on ? c.accent : c.foregroundMuted, fontSize: 12, fontWeight: on ? "600" : "400" }}>{label}</Text>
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
  const { isZh, L } = useLang();
  const tray = useMemo(() => trayWorkspaces(board, snapshot), [board, snapshot]);
  const hasLive = useMemo(() => tray.some((w) => !w.archived && w.status !== "done"), [tray]);

  const [status, setStatus] = useState<StatusFilter>(hasLive ? "live" : "all");
  const [range, setRange] = useState<RangeFilter>("all");
  const [query, setQuery] = useState("");
  const [groupIntoSection, setGroupIntoSection] = useState(false);
  const [sectionTitle, setSectionTitle] = useState("");
  const [deselected, setDeselected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setStatus(hasLive ? "live" : "all");
    setRange("all");
    setQuery("");
    setGroupIntoSection(false);
    setSectionTitle("");
    setDeselected(new Set());
  }, [open, hasLive]);

  const agentCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of snapshot.agents) if (a.workspaceId) m.set(a.workspaceId, (m.get(a.workspaceId) ?? 0) + 1);
    return m;
  }, [snapshot]);

  const visible = useMemo(() => {
    const now = Date.now();
    const q = query.trim().toLowerCase();
    return tray
      .filter((w) => {
        if (status === "live" && (w.archived || w.status === "done")) return false;
        if (status === "done" && (w.archived || w.status !== "done")) return false;
        if (status === "archived" && !w.archived) return false;
        if (range !== "all") {
          const limit = range === "7d" ? 7 : 30;
          if (!w.lastActivityAt || now - Date.parse(w.lastActivityAt) > limit * DAY) return false;
        }
        if (q && !w.name.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""));
  }, [tray, status, range, query]);

  const picked = visible.filter((w) => !deselected.has(w.id));
  const toggle = (id: string) =>
    setDeselected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allOn = visible.length > 0 && picked.length === visible.length;

  const confirm = () => {
    let next = applyImport(board, picked);
    const livePicked = picked.filter((w) => !w.archived).map((w) => w.id);
    if (groupIntoSection && livePicked.length > 0) {
      const section: Section = {
        id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        title: sectionTitle.trim() || L("Imported Workspaces", "导入的工作区"),
        color: "blue",
        workspaceIds: livePicked,
        collapsed: false,
        pos: null,
      };
      next = { ...next, sections: [...(next.sections ?? []), section] };
    }
    onImport(next, picked.length);
  };

  return (
    <Modal title={L("Import Existing Workspaces", "导入已有工作区")} open={open} onOpenChange={(o) => !o && onClose()}>
      <Modal.Content scrollable={false} contentContainerStyle={{ gap: 12, padding: 16 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
          {L(
            `${tray.length} ${tray.length === 1 ? "workspace in this project isn't" : "workspaces in this project aren't"} on the canvas yet. Each appears as a workspace frame, archived ones go to the Archive, and the whole import can be undone in one click.`,
            `这个项目还有 ${tray.length} 个工作区尚未上画布。每个工作区会显示为一个工作区框，已归档的放入归档区，整次导入可一键撤销。`,
          )}
        </Text>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: c.border, borderRadius: 10, paddingHorizontal: 10, backgroundColor: c.surface0 }}>
          <Icon name="Search" size={13} color={c.foregroundMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={L("Filter by name…", "按名称筛选…")}
            placeholderTextColor={c.foregroundMuted}
            style={{ flex: 1, color: c.foreground, fontSize: 12.5, paddingVertical: 7 }}
          />
        </View>

        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, width: isZh ? 36 : 46 }}>{L("Status", "状态")}</Text>
            <Chip theme={theme} label={L("Active", "进行中")} on={status === "live"} onPress={() => setStatus("live")} />
            <Chip theme={theme} label={L("Done", "已完成")} on={status === "done"} onPress={() => setStatus("done")} />
            <Chip theme={theme} label={L("Archived", "已归档")} on={status === "archived"} onPress={() => setStatus("archived")} />
            <Chip theme={theme} label={L("All", "全部")} on={status === "all"} onPress={() => setStatus("all")} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, width: isZh ? 36 : 46 }}>{L("Time", "时间")}</Text>
            <Chip theme={theme} label={L("All", "全部")} on={range === "all"} onPress={() => setRange("all")} />
            <Chip theme={theme} label={L("Last 7 days", "最近 7 天")} on={range === "7d"} onPress={() => setRange("7d")} />
            <Chip theme={theme} label={L("Last 30 days", "最近 30 天")} on={range === "30d"} onPress={() => setRange("30d")} />
          </View>
        </View>

        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
            {L(`Selected ${picked.length} / ${visible.length}`, `已选 ${picked.length} / ${visible.length}`)}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setDeselected(allOn ? new Set(visible.map((w) => w.id)) : new Set())}
            style={webCursor("pointer")}
          >
            <Text style={{ color: c.accent, fontSize: 12, fontWeight: "500" }}>
              {allOn ? L("Deselect all", "全不选") : L("Select all", "全选")}
            </Text>
          </Pressable>
        </View>

        <ScrollView style={{ maxHeight: 260, borderWidth: 1, borderColor: c.border, borderRadius: 11, backgroundColor: c.surface0 }}>
          {visible.length === 0 ? (
            <Text style={{ padding: 18, color: c.foregroundMuted, fontSize: 12, textAlign: "center" }}>
              {L("No matching workspaces.", "没有符合条件的工作区。")}
            </Text>
          ) : (
            visible.map((w) => {
              const on = !deselected.has(w.id);
              const count = agentCount.get(w.id) ?? 0;
              return (
                <Pressable
                  key={w.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggle(w.id)}
                  style={[
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 12,
                      paddingVertical: 9,
                      borderBottomWidth: 1,
                      borderBottomColor: withAlpha(c.border, 0.6),
                    },
                    webCursor("pointer"),
                  ]}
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
                    {on ? <Icon name="Check" size={11} color={c.accentForeground} /> : null}
                  </View>
                  <Dot theme={theme} tone={w.archived ? "archived" : workspaceTone(w.status)} />
                  <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 13 }}>
                    {w.name}
                  </Text>
                  {w.archived ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{L("Archived", "已归档")}</Text> : null}
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, minWidth: 56, textAlign: "right" }}>
                    {L(`${count} ${count === 1 ? "agent" : "agents"}`, `${count} agent`)}
                  </Text>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, width: 40, textAlign: "right" }}>
                    {shortDate(w.lastActivityAt)}
                  </Text>
                </Pressable>
              );
            })
          )}
        </ScrollView>

        {/* Optional Freeform section grouping on import */}
        <View style={{ gap: 6 }}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: groupIntoSection }}
            onPress={() => setGroupIntoSection((v) => !v)}
            style={[{ flexDirection: "row", alignItems: "center", gap: 8 }, webCursor("pointer")]}
          >
            <View
              style={{
                width: 16,
                height: 16,
                borderRadius: 4,
                borderWidth: 1.5,
                borderColor: groupIntoSection ? c.accent : c.foregroundMuted,
                backgroundColor: groupIntoSection ? c.accent : "transparent",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {groupIntoSection ? <Icon name="Check" size={11} color={c.accentForeground} /> : null}
            </View>
            <Text style={{ color: c.foreground, fontSize: 12.5 }}>{L("Group into a new section after import", "导入后放进一个新建主题分区")}</Text>
          </Pressable>
          {groupIntoSection ? (
            <TextInput
              value={sectionTitle}
              onChangeText={setSectionTitle}
              placeholder={L("Section name, e.g. Past experiments", "分区名称，例如：历史实验")}
              placeholderTextColor={c.foregroundMuted}
              style={{
                borderWidth: 1,
                borderColor: c.border,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                color: c.foreground,
                fontSize: 12.5,
                backgroundColor: c.surface0,
              }}
            />
          ) : null}
        </View>

        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10 }}>
          <Pressable accessibilityRole="button" onPress={onClose} style={[{ paddingHorizontal: 14, paddingVertical: 8 }, webCursor("pointer")]}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{board.importOffered ? L("Cancel", "取消") : L("Skip for now", "暂时跳过")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={picked.length === 0}
            onPress={confirm}
            style={[
              {
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderRadius: 9,
                backgroundColor: picked.length ? c.accent : c.surface2,
              },
              webCursor(picked.length ? "pointer" : "default"),
            ]}
          >
            <Text style={{ color: picked.length ? c.accentForeground : c.foregroundMuted, fontSize: 13, fontWeight: "600" }}>
              {L(`Import ${picked.length}`, `导入 ${picked.length} 个`)}
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}
