import type { PluginTheme } from "@getpaseo/plugin";
import { AgentChat, Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Platform, Pressable, Text, View } from "react-native";
import type { AgentView } from "../shared/model";
import { Dot } from "./agent-card";
import { modelLabel } from "./format";
import { useLang } from "./i18n";
import { agentTone } from "./layout";
import { ModelIcon } from "./model-icon";
import { isReactComponent } from "./note-markdown";
import { PermissionBanner, type PermissionRespondHandler } from "./permission-banner";
import { chromeSurface, withAlpha } from "./theme-tokens";
import { attachWebDragHandle, webCursor, webGlass, webShadow, webViewportWidth } from "./web";

const DEFAULT_WIDTH = 460;
const MIN_WIDTH = 340;
let rememberedWidth = DEFAULT_WIDTH;

function clampDrawerWidth(next: number): number {
  const maxWidth = Math.max(520, Math.min(960, webViewportWidth() - 120));
  return Math.max(MIN_WIDTH, Math.min(maxWidth, Math.round(next)));
}

export function AgentChatDrawer({
  theme,
  compact,
  hostId,
  agent,
  workspaceName,
  onClose,
  onOpenFullscreen,
  onRespondPermission,
}: {
  theme: PluginTheme;
  compact: boolean;
  hostId: string;
  agent: AgentView | null;
  workspaceName: string | null;
  onClose(): void;
  onOpenFullscreen(agentId: string): void;
  onRespondPermission: PermissionRespondHandler;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const glass = chromeSurface(theme);
  const [width, setWidth] = useState(() => clampDrawerWidth(rememberedWidth));
  const [resizing, setResizing] = useState(false);
  const [handleHovered, setHandleHovered] = useState(false);

  const handleRef = useRef<View | null>(null);
  const widthRef = useRef(width);
  widthRef.current = width;
  const startWidth = useRef(width);

  const applyWidth = (next: number) => {
    const clamped = clampDrawerWidth(next);
    rememberedWidth = clamped;
    widthRef.current = clamped;
    setWidth(clamped);
  };

  // Native (iOS / Android) fallback responder with stable [] deps so it never resets mid-drag.
  const resizeResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => Platform.OS !== "web",
        onPanResponderGrant: () => {
          startWidth.current = widthRef.current;
          setResizing(true);
        },
        onPanResponderMove: (_e, g) => {
          applyWidth(startWidth.current - g.dx);
        },
        onPanResponderRelease: () => setResizing(false),
        onPanResponderTerminate: () => setResizing(false),
        onPanResponderTerminationRequest: () => false,
      }),
    [],
  );

  const openDesktop = Boolean(agent) && !compact;
  useEffect(() => {
    if (!openDesktop) {
      setResizing(false);
      setHandleHovered(false);
      return;
    }
    return attachWebDragHandle(handleRef.current, {
      cursor: "col-resize",
      onStart: () => {
        startWidth.current = widthRef.current;
        setResizing(true);
      },
      onMove: (dx) => applyWidth(startWidth.current - dx),
      onEnd: () => setResizing(false),
      onHoverChange: setHandleHovered,
      onDoubleClick: () => applyWidth(DEFAULT_WIDTH),
    });
  }, [openDesktop]);

  if (!agent) return null;

  const tone = agentTone(agent);
  const hasEmbeddedChat = isReactComponent(AgentChat);
  const pending = agent.pendingPermissionDetails ?? [];

  const body = (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c.surface0 }}>
      {pending.length > 0 ? (
        <View style={{ padding: 10, borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: c.surface1 }}>
          <PermissionBanner theme={theme} agentId={agent.id} permissions={pending} onRespond={onRespondPermission} />
        </View>
      ) : null}

      {hasEmbeddedChat ? (
        <View style={{ flex: 1, minHeight: 0, paddingTop: 6, backgroundColor: c.surface0 }}>
          <AgentChat agentId={agent.id} hostId={hostId} />
        </View>
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 }}>
          <Icon name="Bot" size={28} color={c.foregroundMuted} />
          <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600", textAlign: "center" }}>
            {L("This Paseo client does not support embedded canvas chat", "当前 Paseo 客户端版本不支持画布内嵌对话")}
          </Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12.5, textAlign: "center" }}>
            {L("Click below to open this agent in its native Paseo tab.", "点击下方按钮跳转到 Paseo 原生对话标签页继续交互。")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => onOpenFullscreen(agent.id)}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 9,
                backgroundColor: c.accent,
              },
              webCursor("pointer"),
            ]}
          >
            <Icon name="ArrowUpRight" size={14} color={c.accentForeground} />
            <Text style={{ color: c.accentForeground, fontSize: 13, fontWeight: "600" }}>
              {L("Open in native tab", "在原生对话页打开")}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );

  if (compact) {
    return (
      <Modal title={agent.title ?? L("Agent Chat", "Agent 对话")} open={true} onOpenChange={(o) => !o && onClose()}>
        <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, minHeight: 420 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderBottomWidth: 1,
              borderBottomColor: c.border,
              backgroundColor: c.surface1,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
              <Dot theme={theme} tone={tone} />
              <ModelIcon model={agent.model} provider={agent.provider} hostId={hostId} size={12} color={c.foregroundMuted} />
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>
                {workspaceName ? `${workspaceName} · ` : ""}
                {modelLabel(agent)}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                onClose();
                onOpenFullscreen(agent.id);
              }}
              style={[{ flexDirection: "row", alignItems: "center", gap: 4 }, webCursor("pointer")]}
            >
              <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{L("Full tab", "全屏打开")}</Text>
              <Icon name="ArrowUpRight" size={13} color={c.accent} />
            </Pressable>
          </View>
          {body}
        </Modal.Content>
      </Modal>
    );
  }

  return (
    <View
      style={{
        position: "absolute",
        top: 62,
        right: 12,
        bottom: 12,
        width,
        zIndex: 78,
        overflow: "visible",
      }}
    >
      {/* Seamless rounded drawer container (no inner vertical border seam) */}
      <View
        style={[
          {
            flex: 1,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: resizing ? c.accent : handleHovered ? withAlpha(c.accent, 0.55) : glass.border,
            backgroundColor: c.surface1,
            overflow: "hidden",
          },
          webGlass(16),
          webShadow("lg"),
        ]}
      >
        {/* Drawer header */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 9,
            paddingHorizontal: 14,
            paddingVertical: 11,
            borderBottomWidth: 1,
            borderBottomColor: withAlpha(c.border, 0.8),
            backgroundColor: c.surface1,
          }}
        >
          <Dot theme={theme} tone={tone} size={9} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>
              {agent.title ?? L("Untitled agent", "未命名 agent")}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
              <ModelIcon model={agent.model} provider={agent.provider} hostId={hostId} size={12} color={c.foregroundMuted} />
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flex: 1 }}>
                {workspaceName ? `${workspaceName} · ` : ""}
                {modelLabel(agent)}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={L("Open full tab", "在原生标签页全屏打开")}
            onPress={() => onOpenFullscreen(agent.id)}
            style={(state) => {
              const hovered = (state as { hovered?: boolean }).hovered === true;
              return [
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: 8,
                  backgroundColor: hovered ? withAlpha(c.accent, 0.22) : withAlpha(c.accent, 0.14),
                },
                webCursor("pointer"),
              ];
            }}
          >
            <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{L("Expand", "全屏")}</Text>
            <Icon name="ArrowUpRight" size={12} color={c.accent} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={L("Close chat drawer", "关闭对话抽屉")}
            onPress={onClose}
            style={(state) => {
              const hovered = (state as { hovered?: boolean }).hovered === true;
              return [
                {
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: hovered ? withAlpha(c.foreground, 0.08) : "transparent",
                },
                webCursor("pointer"),
              ];
            }}
          >
            <Icon name="X" size={15} color={c.foregroundMuted} />
          </Pressable>
        </View>

        {body}

        {/* Shield nested scrollviews/iframes while resizing so drag stays locked to cursor */}
        {resizing ? (
          <View
            style={[
              { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 30, backgroundColor: "transparent" },
              webCursor("col-resize"),
            ]}
          />
        ) : null}
      </View>

      {/* Overlay resize grip straddling the left border (clean rounded corners, double-click resets width) */}
      <View
        ref={handleRef}
        {...resizeResponder.panHandlers}
        accessibilityRole="adjustable"
        accessibilityLabel={L("Drag to resize chat drawer, double-click to reset", "拖动调整对话侧栏宽度，双击重置")}
        style={[
          {
            position: "absolute",
            left: -7,
            top: 16,
            bottom: 16,
            width: 14,
            zIndex: 35,
            alignItems: "center",
            justifyContent: "center",
          },
          webCursor("col-resize"),
        ]}
      >
        <View
          pointerEvents="none"
          style={{
            width: resizing || handleHovered ? 4 : 3,
            height: resizing || handleHovered ? 56 : 36,
            borderRadius: 2,
            backgroundColor: resizing
              ? c.accent
              : handleHovered
                ? withAlpha(c.accent, 0.78)
                : withAlpha(c.foregroundMuted, 0.34),
          }}
        />
      </View>
    </View>
  );
}
