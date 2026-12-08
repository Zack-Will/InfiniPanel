import type { PluginOpenScreenInput, PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { projectsRpc } from "../shared/model";
import { useLang, useLanguageControl } from "./i18n";
import { withAlpha } from "./theme-tokens";
import { webCursor, webShadow } from "./web";

type ProjectRow = Awaited<ReturnType<ReturnType<typeof useRpc<typeof projectsRpc.input, typeof projectsRpc.output>>>>["projects"][number];

export function createHomeScreen(openScreen: (input: PluginOpenScreenInput) => void, openGlobalSettings?: () => void) {
  return function HomeScreen({ theme, layout }: PluginScreenProps) {
    const c = theme.colors;
    const { isZh, L } = useLang();
    const { setLanguage } = useLanguageControl();
    const listProjects = useRpc(projectsRpc);
    const [rows, setRows] = useState<ProjectRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [onlyBoards, setOnlyBoards] = useState(false);

    useEffect(() => {
      let alive = true;
      listProjects({})
        .then((r) => alive && setRows(r.projects))
        .catch((e: unknown) => alive && setError(String(e instanceof Error ? e.message : e)));
      return () => {
        alive = false;
      };
    }, [listProjects]);

    const filtered = useMemo(() => {
      if (!rows) return [];
      const q = query.trim().toLowerCase();
      return [...rows]
        .filter((p) => {
          if (onlyBoards && !p.hasBoard) return false;
          if (!q) return true;
          return p.name.toLowerCase().includes(q) || p.rootPath.toLowerCase().includes(q);
        })
        .sort((a, b) => Number(b.hasBoard) - Number(a.hasBoard) || b.workspaceCount - a.workspaceCount);
    }, [rows, query, onlyBoards]);

    if (error) {
      return (
        <View style={{ flex: 1, backgroundColor: c.surface0, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 }}>
          <Icon name="AlertTriangle" size={24} color={c.statusDanger} />
          <Text style={{ color: c.statusDanger, fontSize: 13.5 }}>{L(`Failed to load projects: ${error}`, `加载项目失败：${error}`)}</Text>
        </View>
      );
    }
    if (!rows) return <Loading />;

    const boardCount = rows.filter((p) => p.hasBoard).length;

    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: c.surface0 }}
        contentContainerStyle={{
          padding: layout.compact ? 16 : 28,
          gap: 18,
          maxWidth: 1020,
          width: "100%",
          alignSelf: "center",
        }}
      >
        {/* Header */}
        <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "stretch" : "flex-end", justifyContent: "space-between", gap: 12 }}>
          <View style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
              <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: withAlpha(c.accent, 0.16), alignItems: "center", justifyContent: "center" }}>
                <Icon name="LayoutDashboard" size={17} color={c.accent} />
              </View>
              <Text style={{ color: c.foreground, fontSize: 22, fontWeight: "700" }}>InfiniPanel</Text>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
              {L(
                `An infinite canvas for every Paseo project · ${rows.length} projects, ${boardCount} active boards`,
                `每个 Paseo 项目一张无限画布 · ${rows.length} 个项目，${boardCount} 张画布已创建`,
              )}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                flex: layout.compact ? 1 : undefined,
                minWidth: layout.compact ? 0 : 220,
                paddingHorizontal: 11,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: c.border,
                backgroundColor: c.surface1,
              }}
            >
              <Icon name="Search" size={13} color={c.foregroundMuted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={L("Search projects…", "搜索项目…")}
                placeholderTextColor={c.foregroundMuted}
                style={{ flex: 1, color: c.foreground, fontSize: 13, paddingVertical: 7 }}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => setOnlyBoards((v) => !v)}
              style={[
                {
                  paddingHorizontal: 11,
                  paddingVertical: 8,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: onlyBoards ? c.accent : c.border,
                  backgroundColor: onlyBoards ? withAlpha(c.accent, 0.14) : c.surface1,
                },
                webCursor("pointer"),
              ]}
            >
              <Text style={{ color: onlyBoards ? c.accent : c.foregroundMuted, fontSize: 12.5, fontWeight: onlyBoards ? "600" : "400" }}>
                {L("Boards only", "仅看已有画布")}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={L("Switch language (Chinese / English)", "切换中英文")}
              onPress={() => void setLanguage(isZh ? "en" : "zh-CN")}
              style={(state) => {
                const hovered = (state as { hovered?: boolean }).hovered === true;
                return [
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: hovered ? c.accent : c.border,
                    backgroundColor: hovered ? withAlpha(c.accent, 0.1) : c.surface1,
                  },
                  webCursor("pointer"),
                ];
              }}
            >
              <Icon name="Globe" size={14} color={c.foregroundMuted} />
              <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>{isZh ? "中文 / EN" : "EN / 中文"}</Text>
            </Pressable>
            {openGlobalSettings ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={L("Open global settings", "打开全局设置")}
                onPress={openGlobalSettings}
                style={(state) => {
                  const hovered = (state as { hovered?: boolean }).hovered === true;
                  return [
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: hovered ? c.accent : c.border,
                      backgroundColor: hovered ? withAlpha(c.accent, 0.1) : c.surface1,
                    },
                    webCursor("pointer"),
                  ];
                }}
              >
                <Icon name="Settings" size={14} color={c.foreground} />
                {!layout.compact ? (
                  <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>{L("Global settings", "全局设置")}</Text>
                ) : null}
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Project Gallery Grid */}
        {filtered.length === 0 ? (
          <View style={{ padding: 36, alignItems: "center", borderRadius: 16, borderWidth: 1, borderStyle: "dashed", borderColor: c.border, gap: 6 }}>
            <Icon name="Folder" size={24} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{L("No matching projects found", "没有找到匹配的项目")}</Text>
          </View>
        ) : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
            {filtered.map((p) => (
              <Pressable
                key={p.id}
                accessibilityRole="button"
                accessibilityLabel={L(`Open ${p.name} canvas`, `打开 ${p.name} 的画布`)}
                onPress={() => openScreen({ screenId: "board", params: { projectId: p.id, name: p.name } })}
                style={(state) => {
                  const hovered = (state as { hovered?: boolean }).hovered === true;
                  return [
                    {
                      width: layout.compact ? "100%" : "48.8%",
                      minWidth: layout.compact ? undefined : 290,
                      flexGrow: 1,
                      padding: 15,
                      borderRadius: 15,
                      borderWidth: 1,
                      borderColor: hovered ? c.accent : p.hasBoard ? withAlpha(c.accent, 0.35) : c.border,
                      backgroundColor: c.surface1,
                      gap: 10,
                    },
                    webShadow(hovered ? "md" : "sm"),
                    webCursor("pointer"),
                  ];
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <View
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      backgroundColor: p.hasBoard ? withAlpha(c.accent, 0.15) : c.surface2,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name={p.kind === "git" ? "GitBranch" : "Folder"} size={16} color={p.hasBoard ? c.accent : c.foregroundMuted} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>
                      {p.name}
                    </Text>
                    <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5 }}>
                      {p.rootPath}
                    </Text>
                  </View>
                  <Icon name="ArrowUpRight" size={15} color={c.foregroundMuted} />
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                    {L(`${p.workspaceCount} workspace${p.workspaceCount === 1 ? "" : "s"}`, `${p.workspaceCount} 个工作区`)}
                  </Text>
                  <View
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: 999,
                      backgroundColor: p.hasBoard ? withAlpha(c.accent, 0.14) : c.surface2,
                    }}
                  >
                    <Text style={{ color: p.hasBoard ? c.accent : c.foregroundMuted, fontSize: 11, fontWeight: p.hasBoard ? "600" : "400" }}>
                      {p.hasBoard ? L("Open canvas", "打开画布") : L("New canvas", "新建画布")}
                    </Text>
                  </View>
                </View>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
    );
  };
}
