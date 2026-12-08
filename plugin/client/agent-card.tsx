import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AgentView } from "../shared/model";
import { agentTone, type Tone, type TreeNode } from "./layout";
import { ago, attentionText, clock, dateTime, duration, modelLabel, providerGlyph } from "./format";

export function toneColor(theme: PluginTheme, tone: Tone): string {
  const c = theme.colors;
  switch (tone) {
    case "need":
      return c.statusWarning;
    case "run":
      return c.accent;
    case "review":
      return c.statusSuccess;
    case "fail":
      return c.statusDanger;
    default:
      return c.foregroundMuted;
  }
}

export function Dot({ theme, tone, size = 8 }: { theme: PluginTheme; tone: Tone; size?: number }) {
  const color = toneColor(theme, tone);
  if (tone === "run") {
    // Running: a ring, like Paseo's own lists.
    return <View style={{ width: size + 2, height: size + 2, borderRadius: (size + 2) / 2, borderWidth: 2, borderColor: color }} />;
  }
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

function Ticker({ since, color }: { since: string; color: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return <Text style={{ color, fontSize: 11, fontVariant: ["tabular-nums"] }}>⏳ {duration(now - Date.parse(since))}</Text>;
}

function Chip({ theme, children, tint }: { theme: PluginTheme; children: React.ReactNode; tint?: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 7,
        backgroundColor: theme.colors.surface0,
        borderWidth: 1,
        borderColor: tint ?? theme.colors.border,
      }}
    >
      {children}
    </View>
  );
}

function ContextBar({ theme, used, max }: { theme: PluginTheme; used: number; max: number }) {
  const pct = Math.max(0, Math.min(1, used / max));
  const color = pct > 0.85 ? theme.colors.statusDanger : pct > 0.6 ? theme.colors.statusWarning : theme.colors.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <View style={{ width: 34, height: 4, borderRadius: 2, backgroundColor: theme.colors.surface0, overflow: "hidden" }}>
        <View style={{ width: 34 * pct, height: 4, backgroundColor: color }} />
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontVariant: ["tabular-nums"] }}>{Math.round(pct * 100)}%</Text>
    </View>
  );
}

function childCounts(children: AgentView[]) {
  let run = 0;
  let review = 0;
  let need = 0;
  for (const child of children) {
    const t = agentTone(child);
    if (t === "run") run++;
    else if (t === "review") review++;
    else if (t === "need") need++;
  }
  return { run, review, need, total: children.length };
}

export const AgentCard = memo(function AgentCard({
  node,
  theme,
  detail,
  onOpen,
}: {
  node: TreeNode;
  theme: PluginTheme;
  /** false at far zoom: title only. */
  detail: boolean;
  onOpen(agentId: string): void;
}) {
  const { agent, rect, depth } = node;
  const c = theme.colors;
  const tone = agentTone(agent);
  const main = depth === 0;
  const attention = attentionText(agent);
  const kids = childCounts(node.children);
  const providerTint = agent.provider === "claude" ? c.statusWarning : c.border;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`打开 ${agent.title ?? agent.id}`}
      onPress={() => onOpen(agent.id)}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered === true;
        return {
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        borderRadius: 10,
        borderWidth: tone === "need" ? 1.5 : 1,
        borderStyle: agent.role === "master" ? "dashed" : "solid",
        borderColor: tone === "need" ? c.statusWarning : hovered ? c.accent : c.border,
        backgroundColor: main ? c.surface2 : c.surface1,
        paddingHorizontal: 10,
        paddingVertical: 8,
        gap: 4,
        opacity: tone === "archived" ? 0.5 : 1,
        };
      }}
    >
      {detail ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 15 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11 }}>
            {node.parentTitle ? `↳ ${node.parentTitle}` : agent.dispatchedBy ? "◆ 由 Master 派发" : main ? "Main" : "Sub"}
          </Text>
          {attention ? <Text style={{ color: tone === "fail" ? c.statusDanger : c.statusWarning, fontSize: 11, fontWeight: "600" }}>{attention}</Text> : null}
        </View>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
        <View style={{ paddingTop: 5 }}>
          <Dot theme={theme} tone={tone} />
        </View>
        <Text
          numberOfLines={main ? 2 : 1}
          style={{ flex: 1, color: c.foreground, fontSize: detail ? (main ? 14 : 13) : 18, fontWeight: main ? "600" : "500", lineHeight: detail ? 19 : 24 }}
        >
          {agent.title ?? "未命名 agent"}
        </Text>
      </View>

      {detail ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "nowrap" }}>
            <Chip theme={theme} tint={providerTint}>
              <Text style={{ color: agent.provider === "claude" ? c.statusWarning : c.foregroundMuted, fontSize: 11 }}>{providerGlyph(agent.provider)}</Text>
              <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 11 }}>
                {modelLabel(agent)}
              </Text>
            </Chip>
            {kids.total ? (
              <Chip theme={theme}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>⑂</Text>
                {kids.run ? <Text style={{ color: c.accent, fontSize: 11 }}>◉ {kids.run}</Text> : null}
                {kids.need ? <Text style={{ color: c.statusWarning, fontSize: 11 }}>● {kids.need}</Text> : null}
                {kids.review ? <Text style={{ color: c.statusSuccess, fontSize: 11 }}>● {kids.review}</Text> : null}
                {!kids.run && !kids.need && !kids.review ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{kids.total}</Text> : null}
              </Chip>
            ) : null}
          </View>
          <View style={{ flex: 1 }} />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            {agent.turnStartedAt ? (
              <>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>🕒 {clock(agent.turnStartedAt)}</Text>
                <Ticker since={agent.turnStartedAt} color={c.foregroundMuted} />
              </>
            ) : (
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
                {ago(agent.updatedAt)} · {dateTime(agent.updatedAt)}
              </Text>
            )}
            <View style={{ flex: 1 }} />
            {agent.contextUsed && agent.contextMax ? <ContextBar theme={theme} used={agent.contextUsed} max={agent.contextMax} /> : null}
          </View>
        </>
      ) : null}
    </Pressable>
  );
});
