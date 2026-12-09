import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useRef, useState } from "react";
import { Animated, Text, View } from "react-native";
import type { AgentView, Point } from "../shared/model";
import { ago, attentionText, clock, dateTime, duration, modelLabel } from "./format";
import { useLang } from "./i18n";
import { agentTone, type Tone, type TreeNode } from "./layout";
import { ModelIcon } from "./model-icon";
import { withAlpha } from "./theme-tokens";
import { useDraggable } from "./viewport";
import { attachWebHover, webCursor, webShadow, webTransition } from "./web";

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
    return (
      <View
        style={{
          width: size + 2,
          height: size + 2,
          borderRadius: (size + 2) / 2,
          borderWidth: 2,
          borderColor: color,
          backgroundColor: withAlpha(color, 0.16),
        }}
      />
    );
  }
  const glow = tone === "need" || tone === "fail";
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color,
        borderWidth: glow ? 2 : 0,
        borderColor: glow ? withAlpha(color, 0.28) : "transparent",
      }}
    />
  );
}

function Ticker({ since, color }: { since: string; color: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon name="Clock" size={11} color={color} />
      <Text style={{ color, fontSize: 11, fontVariant: ["tabular-nums"] }}>{duration(now - Date.parse(since))}</Text>
    </View>
  );
}

function Chip({ theme, children, tint, bg }: { theme: PluginTheme; children: React.ReactNode; tint?: string; bg?: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 7,
        paddingVertical: 2.5,
        borderRadius: 7,
        backgroundColor: bg ?? theme.colors.surface0,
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
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: 38, height: 4, borderRadius: 2, backgroundColor: theme.colors.surface0, overflow: "hidden" }}>
        <View style={{ width: Math.max(2, 38 * pct), height: 4, borderRadius: 2, backgroundColor: color }} />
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
  origin,
  highlighted,
  previewing,
  draggable,
  followOffset,
  onOpen,
  onDrop,
  onDragMove,
  onDragChange,
  onHoverChange,
}: {
  node: TreeNode;
  theme: PluginTheme;
  /** false at far zoom: title only. */
  detail: boolean;
  /** Optional parent region world origin; when passed, card positions in region-local coordinates. */
  origin?: Point;
  highlighted?: boolean;
  previewing?: boolean;
  draggable?: boolean;
  /** Shared animated offset when gliding along with a dragged ancestor Main session. */
  followOffset?: Animated.ValueXY | null;
  onOpen(agentId: string): void;
  onDrop?(agentId: string, delta: Point): void;
  onDragMove?(agentId: string, delta: Point): void;
  onDragChange?(agentId: string, dragging: boolean): void;
  onHoverChange?(agentId: string, hovered: boolean): void;
}) {
  const { agent, rect, depth } = node;
  const c = theme.colors;
  const { isZh, L } = useLang();
  const tone = agentTone(agent);
  const main = depth === 0;
  const attention = attentionText(agent, isZh);
  const kids = childCounts(node.children);
  const left = origin ? rect.x - origin.x : rect.x;
  const top = origin ? rect.y - origin.y : rect.y;

  const [hovered, setHovered] = useState(false);
  const cardRef = useRef<View | null>(null);
  const onHoverRef = useRef(onHoverChange);
  onHoverRef.current = onHoverChange;

  const drag = useDraggable({
    enabled: Boolean(draggable && onDrop),
    onTap: () => onOpen(agent.id),
    onDrop: (delta) => onDrop?.(agent.id, delta),
    onDragMove: (delta) => onDragMove?.(agent.id, delta),
    onDragChange: (active) => {
      if (active) {
        setHovered(false);
        onHoverRef.current?.(agent.id, false);
      }
      onDragChange?.(agent.id, active);
    },
  });

  useEffect(() => {
    return attachWebHover(
      cardRef.current,
      (over) => {
        setHovered(over);
        onHoverRef.current?.(agent.id, over);
      },
      { ignoreWhilePressed: true },
    );
  }, [agent.id]);

  const following = Boolean(followOffset);
  const translateX = followOffset ? Animated.add(drag.offset.x, followOffset.x) : drag.offset.x;
  const translateY = followOffset ? Animated.add(drag.offset.y, followOffset.y) : drag.offset.y;

  const borderColor = drag.dragging || highlighted || previewing
    ? c.accent
    : following
      ? withAlpha(c.accent, 0.72)
      : tone === "need"
        ? c.statusWarning
        : tone === "fail"
          ? c.statusDanger
          : hovered
            ? c.accent
            : c.border;

  return (
    <Animated.View
      style={{
        position: "absolute",
        left,
        top,
        width: rect.w,
        height: rect.h,
        zIndex: drag.dragging ? 32 : following ? 31 : previewing || highlighted ? 12 : 2,
        transform: [{ translateX }, { translateY }],
      }}
    >
      <View
        ref={cardRef}
        {...drag.panHandlers}
        accessibilityRole="button"
        accessibilityLabel={L(`Open or drag ${agent.title ?? agent.id}`, `点击打开或拖动 ${agent.title ?? agent.id}`)}
        style={[
          {
            flex: 1,
            borderRadius: 12,
            borderWidth: drag.dragging || following || highlighted || previewing || tone === "need" || tone === "fail" ? 1.5 : 1,
            borderStyle: agent.role === "master" || (previewing && !highlighted && !drag.dragging) ? "dashed" : "solid",
            borderColor,
            backgroundColor: main ? c.surface2 : c.surface1,
            paddingHorizontal: 11,
            paddingVertical: 9,
            gap: 5,
            opacity: tone === "archived" ? 0.55 : drag.dragging ? 0.94 : following ? 0.96 : 1,
          },
          drag.dragging ? webShadow("lg") : following ? webShadow("md") : main ? webShadow("sm") : null,
          webTransition("border-color 140ms ease, background-color 140ms ease"),
          webCursor(drag.dragging ? "grabbing" : "pointer"),
        ]}
      >
        {detail ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 16 }}>
            {agent.dispatchedBy ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flex: 1 }}>
                <Icon name="Sparkles" size={11} color={c.accent} />
                <Text numberOfLines={1} style={{ color: c.accent, fontSize: 11, fontWeight: "500" }}>
                  {L("Master dispatched", "Master 派发")}
                </Text>
              </View>
            ) : (
              <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11 }}>
                {node.parentTitle ? `↳ ${node.parentTitle}` : main ? L("Main · Manual", "Main · 手动") : "Sub"}
              </Text>
            )}
            {node.pinned && !previewing ? <Icon name="Pin" size={10} color={c.foregroundMuted} /> : null}
            {previewing ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 5,
                  paddingVertical: 1,
                  borderRadius: 6,
                  backgroundColor: withAlpha(c.accent, 0.16),
                }}
              >
                <Icon name="Eye" size={10} color={c.accent} />
                {!attention ? (
                  <Text style={{ color: c.accent, fontSize: 10, fontWeight: "600" }}>{L("Preview", "预览")}</Text>
                ) : null}
              </View>
            ) : null}
            {attention ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 6,
                  backgroundColor: withAlpha(tone === "fail" ? c.statusDanger : c.statusWarning, 0.16),
                }}
              >
                <Icon name="AlertTriangle" size={10} color={tone === "fail" ? c.statusDanger : c.statusWarning} />
                <Text style={{ color: tone === "fail" ? c.statusDanger : c.statusWarning, fontSize: 10, fontWeight: "600" }}>
                  {attention}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
          <View style={{ paddingTop: 5 }}>
            <Dot theme={theme} tone={tone} />
          </View>
          <Text
            testID="infinipanel-redactable"
            numberOfLines={main ? 2 : 1}
            style={{
              flex: 1,
              color: c.foreground,
              fontSize: detail ? (main ? 13.5 : 12.5) : 18,
              fontWeight: main ? "600" : "500",
              lineHeight: detail ? 18 : 24,
            }}
          >
            {agent.title ?? L("Untitled agent", "未命名 agent")}
          </Text>
        </View>

        {detail ? (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "nowrap" }}>
              <Chip theme={theme}>
                <ModelIcon model={agent.model} provider={agent.provider} size={13} color={c.foreground} />
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 11, maxWidth: 165 }}>
                  {modelLabel(agent)}
                </Text>
              </Chip>
              {kids.total ? (
                <Chip theme={theme}>
                  <Icon name="GitBranch" size={11} color={c.foregroundMuted} />
                  {kids.run ? <Text style={{ color: c.accent, fontSize: 11, fontWeight: "600" }}>{kids.run}</Text> : null}
                  {kids.need ? <Text style={{ color: c.statusWarning, fontSize: 11, fontWeight: "600" }}>{kids.need}</Text> : null}
                  {kids.review ? <Text style={{ color: c.statusSuccess, fontSize: 11, fontWeight: "600" }}>{kids.review}</Text> : null}
                  {!kids.run && !kids.need && !kids.review ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{kids.total}</Text> : null}
                </Chip>
              ) : null}
            </View>
            <View style={{ flex: 1 }} />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {agent.turnStartedAt ? (
                <>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>{clock(agent.turnStartedAt)}</Text>
                  <Ticker since={agent.turnStartedAt} color={c.accent} />
                </>
              ) : (
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  {ago(agent.updatedAt, isZh)} · {dateTime(agent.updatedAt)}
                </Text>
              )}
              <View style={{ flex: 1 }} />
              {agent.contextUsed && agent.contextMax ? <ContextBar theme={theme} used={agent.contextUsed} max={agent.contextMax} /> : null}
            </View>
          </>
        ) : null}
      </View>
    </Animated.View>
  );
});
