import type { PluginTheme } from "@getpaseo/plugin";
import { AgentChat, Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, PanResponder, Platform, Pressable, Text, View } from "react-native";
import type { ChatDrawerMode } from "../shared/hover-preview";
import type { AgentView } from "../shared/model";
import { Dot } from "./agent-card";
import { modelLabel } from "./format";
import { useLang } from "./i18n";
import { agentTone } from "./layout";
import { ModelIcon } from "./model-icon";
import { isReactComponent } from "./note-markdown";
import { PermissionBanner, type PermissionRespondHandler } from "./permission-banner";
import { chromeSurface, withAlpha } from "./theme-tokens";
import {
  attachWebDragHandle,
  attachWebHover,
  attachWebPointerDownCapture,
  webCursor,
  webGlass,
  webShadow,
  webTransition,
  webViewportWidth,
} from "./web";

const DEFAULT_WIDTH = 460;
const MIN_WIDTH = 340;
const SLIDE_IN_MS = 260;
const SLIDE_OUT_MS = 210;
let rememberedWidth = DEFAULT_WIDTH;

interface DrawerSnapshot {
  agent: AgentView;
  workspaceName: string | null;
  mode: ChatDrawerMode;
}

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
  mode = "pinned",
  onPinPreview,
  onHoverChange,
  onClose,
  onOpenFullscreen,
  onRespondPermission,
}: {
  theme: PluginTheme;
  compact: boolean;
  hostId: string;
  agent: AgentView | null;
  workspaceName: string | null;
  mode?: ChatDrawerMode;
  onPinPreview?(): void;
  onHoverChange?(hovered: boolean): void;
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

  const openDesktop = Boolean(agent) && !compact;
  const liveDesktop: DrawerSnapshot | null = openDesktop && agent ? { agent, workspaceName, mode } : null;
  const lastDesktopRef = useRef<DrawerSnapshot | null>(liveDesktop);
  if (liveDesktop) {
    lastDesktopRef.current = liveDesktop;
  }
  const [keptMounted, setKeptMounted] = useState(openDesktop);
  const desktopDisplay: DrawerSnapshot | null = liveDesktop ?? (keptMounted && !compact ? lastDesktopRef.current : null);

  const slideProgress = useRef(new Animated.Value(openDesktop ? 1 : 0)).current;
  const slideAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  const displayMode = desktopDisplay?.mode ?? mode;
  const isPreview = displayMode === "preview" && !compact;
  const isPreviewRef = useRef(isPreview);
  isPreviewRef.current = isPreview;
  const onPinRef = useRef(onPinPreview);
  onPinRef.current = onPinPreview;
  const onHoverRef = useRef(onHoverChange);
  onHoverRef.current = onHoverChange;

  const drawerRef = useRef<View | null>(null);
  const bodyRef = useRef<View | null>(null);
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
          if (isPreviewRef.current) onPinRef.current?.();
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

  // Smooth slide-in from the right edge on open, and slide-out back to the right edge before unmounting.
  useEffect(() => {
    slideAnimRef.current?.stop();
    slideAnimRef.current = null;

    if (compact) {
      slideProgress.setValue(0);
      lastDesktopRef.current = null;
      setKeptMounted(false);
      return;
    }

    const useNativeDriver = Platform.OS !== "web";
    if (openDesktop) {
      setKeptMounted(true);
      const anim = Animated.timing(slideProgress, {
        toValue: 1,
        duration: SLIDE_IN_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver,
      });
      slideAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (finished && slideAnimRef.current === anim) {
          slideAnimRef.current = null;
        }
      });
      return () => {
        anim.stop();
        if (slideAnimRef.current === anim) slideAnimRef.current = null;
      };
    }

    if (!lastDesktopRef.current) {
      slideProgress.setValue(0);
      setKeptMounted(false);
      return;
    }

    const anim = Animated.timing(slideProgress, {
      toValue: 0,
      duration: SLIDE_OUT_MS,
      easing: Easing.in(Easing.cubic),
      useNativeDriver,
    });
    slideAnimRef.current = anim;
    anim.start(({ finished }) => {
      if (slideAnimRef.current === anim) slideAnimRef.current = null;
      if (finished) {
        lastDesktopRef.current = null;
        setKeptMounted(false);
      }
    });
    return () => {
      anim.stop();
      if (slideAnimRef.current === anim) slideAnimRef.current = null;
    };
  }, [openDesktop, compact, slideProgress]);

  useEffect(() => {
    if (!openDesktop) {
      setResizing(false);
      setHandleHovered(false);
      return;
    }
    const offHandle = attachWebDragHandle(handleRef.current, {
      cursor: "col-resize",
      onStart: () => {
        if (isPreviewRef.current) onPinRef.current?.();
        startWidth.current = widthRef.current;
        setResizing(true);
      },
      onMove: (dx) => applyWidth(startWidth.current - dx),
      onEnd: () => setResizing(false),
      onHoverChange: setHandleHovered,
      onDoubleClick: () => applyWidth(DEFAULT_WIDTH),
    });
    const offHover = attachWebHover(drawerRef.current, (over) => onHoverRef.current?.(over));
    const offBodyDown = attachWebPointerDownCapture(bodyRef.current, () => {
      if (isPreviewRef.current) onPinRef.current?.();
    });
    return () => {
      offHandle();
      offHover();
      offBodyDown();
    };
  }, [openDesktop]);

  const activeAgent = compact ? agent : desktopDisplay?.agent ?? null;
  const activeWorkspaceName = compact ? workspaceName : desktopDisplay?.workspaceName ?? null;
  if (!activeAgent) return null;

  const tone = agentTone(activeAgent);
  const hasEmbeddedChat = isReactComponent(AgentChat);
  const pending = activeAgent.pendingPermissionDetails ?? [];

  const body = (
    <View ref={bodyRef} style={{ flex: 1, minHeight: 0, backgroundColor: c.surface0 }}>
      {pending.length > 0 ? (
        <View style={{ padding: 10, borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: c.surface1 }}>
          <PermissionBanner theme={theme} agentId={activeAgent.id} permissions={pending} onRespond={onRespondPermission} />
        </View>
      ) : null}

      {hasEmbeddedChat ? (
        <View style={{ flex: 1, minHeight: 0, paddingTop: 6, backgroundColor: c.surface0 }}>
          <AgentChat key={activeAgent.id} agentId={activeAgent.id} hostId={hostId} />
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
            onPress={() => onOpenFullscreen(activeAgent.id)}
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
      <Modal title={activeAgent.title ?? L("Agent Chat", "Agent 对话")} open={true} onOpenChange={(o) => !o && onClose()}>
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
              <ModelIcon model={activeAgent.model} provider={activeAgent.provider} hostId={hostId} size={12} color={c.foregroundMuted} />
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>
                {activeWorkspaceName ? `${activeWorkspaceName} · ` : ""}
                {modelLabel(activeAgent)}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                onClose();
                onOpenFullscreen(activeAgent.id);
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

  const translateX = slideProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [width + 28, 0],
  });
  const drawerOpacity = slideProgress.interpolate({
    inputRange: [0, 0.35, 1],
    outputRange: [0, 0.92, 1],
  });

  return (
    <Animated.View
      pointerEvents={openDesktop ? "box-none" : "none"}
      style={{
        position: "absolute",
        top: 62,
        right: 12,
        bottom: 12,
        width,
        zIndex: 78,
        overflow: "visible",
        opacity: drawerOpacity,
        transform: [{ translateX }],
      }}
    >
      <View ref={drawerRef} style={{ flex: 1, overflow: "visible" }}>
        {/* Seamless rounded drawer container (no inner vertical border seam) */}
        <View
          style={[
            {
              flex: 1,
              borderRadius: 16,
              borderWidth: isPreview ? 1.5 : 1,
              borderColor: resizing
                ? c.accent
                : isPreview
                  ? withAlpha(c.accent, 0.65)
                  : handleHovered
                    ? withAlpha(c.accent, 0.55)
                    : glass.border,
              backgroundColor: c.surface1,
              overflow: "hidden",
            },
            webGlass(16),
            webShadow("lg"),
            webTransition("border-color 160ms ease"),
          ]}
        >
          {/* Drawer header */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 14,
              paddingVertical: 11,
              borderBottomWidth: 1,
              borderBottomColor: isPreview ? withAlpha(c.accent, 0.28) : withAlpha(c.border, 0.8),
              backgroundColor: isPreview ? withAlpha(c.accent, 0.06) : c.surface1,
            }}
          >
            <Dot theme={theme} tone={tone} size={9} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600", flexShrink: 1 }}>
                  {activeAgent.title ?? L("Untitled agent", "未命名 agent")}
                </Text>
                {isPreview ? (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 3,
                      paddingHorizontal: 6,
                      paddingVertical: 1.5,
                      borderRadius: 6,
                      backgroundColor: withAlpha(c.accent, 0.16),
                    }}
                  >
                    <Icon name="Eye" size={10} color={c.accent} />
                    <Text style={{ color: c.accent, fontSize: 10.5, fontWeight: "600" }}>{L("Preview", "预览")}</Text>
                  </View>
                ) : null}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
                <ModelIcon model={activeAgent.model} provider={activeAgent.provider} hostId={hostId} size={12} color={c.foregroundMuted} />
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flex: 1 }}>
                  {activeWorkspaceName ? `${activeWorkspaceName} · ` : ""}
                  {modelLabel(activeAgent)}
                </Text>
              </View>
            </View>
            {isPreview && onPinPreview ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={L("Confirm open chat drawer", "确认固定打开对话抽屉")}
                onPress={onPinPreview}
                style={(state) => {
                  const hovered = (state as { hovered?: boolean }).hovered === true;
                  return [
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 8,
                      backgroundColor: hovered ? withAlpha(c.accent, 0.88) : c.accent,
                    },
                    webCursor("pointer"),
                  ];
                }}
              >
                <Icon name="Check" size={12} color={c.accentForeground} />
                <Text style={{ color: c.accentForeground, fontSize: 12, fontWeight: "600" }}>{L("Open", "确认打开")}</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={L("Open full tab", "在原生标签页全屏打开")}
              onPress={() => onOpenFullscreen(activeAgent.id)}
              style={(state) => {
                const hovered = (state as { hovered?: boolean }).hovered === true;
                return [
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: isPreview ? 7 : 9,
                    paddingVertical: 5,
                    borderRadius: 8,
                    backgroundColor: isPreview
                      ? hovered
                        ? withAlpha(c.foreground, 0.08)
                        : "transparent"
                      : hovered
                        ? withAlpha(c.accent, 0.22)
                        : withAlpha(c.accent, 0.14),
                  },
                  webCursor("pointer"),
                ];
              }}
            >
              <Text style={{ color: isPreview ? c.foregroundMuted : c.accent, fontSize: 12, fontWeight: "600" }}>
                {L("Expand", "全屏")}
              </Text>
              <Icon name="ArrowUpRight" size={12} color={isPreview ? c.foregroundMuted : c.accent} />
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

          {isPreview ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderTopWidth: 1,
                borderTopColor: withAlpha(c.accent, 0.24),
                backgroundColor: withAlpha(c.accent, 0.07),
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                <Icon name="Eye" size={12} color={c.accent} />
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flex: 1 }}>
                  {L("Hover preview · Click to keep open, move away to close", "悬停预览 · 点击确定打开，挪开自动收回")}
                </Text>
              </View>
              {onPinPreview ? (
                <Pressable accessibilityRole="button" onPress={onPinPreview} style={webCursor("pointer")}>
                  <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600" }}>{L("Keep open", "固定打开")}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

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
    </Animated.View>
  );
}
