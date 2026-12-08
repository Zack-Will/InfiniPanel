import type { PluginOpenScreenInput, PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { projectsRpc } from "../shared/model";

type ProjectRow = Awaited<ReturnType<ReturnType<typeof useRpc<typeof projectsRpc.input, typeof projectsRpc.output>>>>["projects"][number];

export function createHomeScreen(openScreen: (input: PluginOpenScreenInput) => void) {
  return function HomeScreen({ theme }: PluginScreenProps) {
    const c = theme.colors;
    const listProjects = useRpc(projectsRpc);
    const [rows, setRows] = useState<ProjectRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
      let alive = true;
      listProjects({})
        .then((r) => alive && setRows(r.projects))
        .catch((e: unknown) => alive && setError(String(e instanceof Error ? e.message : e)));
      return () => {
        alive = false;
      };
    }, [listProjects]);

    if (error) return <Text style={{ color: c.statusDanger, padding: 24 }}>加载项目失败：{error}</Text>;
    if (!rows) return <Loading />;

    const sorted = [...rows].sort((a, b) => Number(b.hasBoard) - Number(a.hasBoard) || b.workspaceCount - a.workspaceCount);
    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ padding: 20, gap: 10, maxWidth: 720 }}>
        <Text style={{ color: c.foreground, fontSize: 20, fontWeight: "600" }}>InfiniPanel</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 13, marginBottom: 6 }}>选一个项目打开它的画布。第一次打开时可以导入已有工作区。</Text>
        {sorted.map((p) => (
          <Pressable
            key={p.id}
            accessibilityRole="button"
            accessibilityLabel={`打开 ${p.name} 的画布`}
            onPress={() => openScreen({ screenId: "board", params: { projectId: p.id, name: p.name } })}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              padding: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: c.border,
              backgroundColor: c.surface1,
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{p.name}</Text>
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
                {p.rootPath}
              </Text>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{p.workspaceCount} 工作区</Text>
            <Text style={{ color: p.hasBoard ? c.accent : c.foregroundMuted, fontSize: 12 }}>{p.hasBoard ? "已有画布" : "新建画布"}</Text>
          </Pressable>
        ))}
      </ScrollView>
    );
  };
}
