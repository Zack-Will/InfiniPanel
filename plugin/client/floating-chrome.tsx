import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, Text, View } from "react-native";
import type { Board, LogEntry, Point, Snapshot } from "../shared/model";
import type { WheelMode } from "../shared/wheel";
import { Dot, toneColor } from "./agent-card";
import { useLang, type UiLanguage } from "./i18n";
import { workspaceTone, type CanvasLayout, type Rect } from "./layout";
import { chromeSurface, withAlpha } from "./theme-tokens";
import type { CanvasToolMode, ViewState, ZoomLevel } from "./viewport";
import { webCursor, webGlass, webShadow } from "./web";

export type DockItemKind = "workspace" | "note" | "todo" | "image" | "link" | "file" | "section";

type DockItem = { kind: DockItemKind; icon: string; label: string };

function dockItems(L: <T>(en: T, zh: T) => T): readonly DockItem[] {
  return [
    { kind: "workspace", icon: "FolderPlus", label: L("Workspace", "工作区") },
    { kind: "note", icon: "StickyNote", label: L("Note", "便签") },
    { kind: "todo", icon: "CheckSquare", label: L("Todo", "待办") },
    { kind: "image", icon: "Image", label: L("Image", "图片") },
    { kind: "link", icon: "Link2", label: L("Link", "链接") },
    { kind: "file", icon: "FileText", label: L("File", "文件") },
    { kind: "section", icon: "Layers", label: L("Section", "分区") },
  ];
}

const DRAG_SLOP = 6;

function PillButton({
  theme,
  icon,
  label,
  active,
  badge,
  badgeTone,
  disabled,
  onPress,
}: {
  theme: PluginTheme;
  icon?: string;
  label?: string;
  active?: boolean;
  badge?: number;
  badgeTone?: "warn" | "accent";
  disabled?: boolean;
  onPress(): void;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? icon}
      disabled={disabled}
      onPress={onPress}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered === true;
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: label ? 10 : 8,
            paddingVertical: 6,
            borderRadius: 9,
            backgroundColor: active ? withAlpha(c.accent, 0.16) : hovered ? withAlpha(c.foreground, 0.07) : "transparent",
            opacity: disabled ? 0.42 : 1,
          },
          webCursor(disabled ? "default" : "pointer"),
        ];
      }}
    >
      {icon ? <Icon name={icon} size={14} color={active ? c.accent : c.foreground} /> : null}
      {label ? (
        <Text numberOfLines={1} style={{ color: active ? c.accent : c.foreground, fontSize: 12.5, fontWeight: active ? "600" : "500" }}>
          {label}
        </Text>
      ) : null}
      {badge && badge > 0 ? (
        <View
          style={{
            minWidth: 16,
            height: 16,
            paddingHorizontal: 4,
            borderRadius: 8,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: badgeTone === "accent" ? c.accent : c.statusWarning,
          }}
        >
          <Text style={{ color: c.accentForeground, fontSize: 10, fontWeight: "700" }}>{badge > 99 ? "99+" : badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

// ---------- Apple Freeform Floating Top-Center Creation Dock ----------

function DockButton({
  item,
  theme,
  compact,
  onGhost,
  onDrop,
  onTap,
}: {
  item: DockItem;
  theme: PluginTheme;
  compact: boolean;
  onGhost(g: { kind: DockItemKind; pageX: number; pageY: number } | null): void;
  onDrop(kind: DockItemKind, pageX: number, pageY: number): void;
  onTap(kind: DockItemKind): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const moved = useRef(false);
  const cbs = useRef({ kind: item.kind, onGhost, onDrop, onTap });
  cbs.current = { kind: item.kind, onGhost, onDrop, onTap };
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          moved.current = false;
        },
        onPanResponderMove: (e, g) => {
          if (!moved.current && Math.hypot(g.dx, g.dy) < DRAG_SLOP) return;
          moved.current = true;
          cbs.current.onGhost({ kind: cbs.current.kind, pageX: e.nativeEvent.pageX, pageY: e.nativeEvent.pageY });
        },
        onPanResponderRelease: (e) => {
          cbs.current.onGhost(null);
          if (moved.current) cbs.current.onDrop(cbs.current.kind, e.nativeEvent.pageX, e.nativeEvent.pageY);
          else cbs.current.onTap(cbs.current.kind);
        },
        onPanResponderTerminate: () => cbs.current.onGhost(null),
        onPanResponderTerminationRequest: () => false,
      }),
    [],
  );

  return (
    <View
      {...responder.panHandlers}
      accessibilityRole="button"
      accessibilityLabel={L(`Add ${item.label}: drag onto canvas, or click to add at center`, `添加${item.label}：拖到画布上，或点击添加到视图中央`)}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: compact ? 9 : 10,
          paddingVertical: 6,
          borderRadius: 9,
        },
        webCursor("grab"),
      ]}
    >
      <Icon name={item.icon} size={15} color={c.foreground} />
      {!compact ? <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>{item.label}</Text> : null}
    </View>
  );
}

export function FloatingTopBar({
  theme,
  compact,
  projectName,
  viewMode,
  onChangeViewMode,
  toolMode,
  onChangeToolMode,
  connectionState,
  onSwitchProject,
  stats,
  onJumpNeeds,
  undoLabel,
  onUndo,
  todoPending,
  todoOpen,
  onToggleTodo,
  inboxUnread,
  inboxOpen,
  onToggleInbox,
  organizeOpen,
  onToggleOrganize,
  onOpenSearch,
  settingsMenuOpen,
  onOpenSettings,
  onDockDrop,
  onDockTap,
  saving,
}: {
  theme: PluginTheme;
  compact: boolean;
  projectName: string;
  viewMode: "canvas" | "outline";
  onChangeViewMode(mode: "canvas" | "outline"): void;
  toolMode: CanvasToolMode;
  onChangeToolMode(mode: CanvasToolMode): void;
  connectionState: "live" | "polling";
  onSwitchProject(): void;
  stats: { running: number; needs: number };
  onJumpNeeds(): void;
  undoLabel: string | null;
  onUndo(): void;
  todoPending: number;
  todoOpen: boolean;
  onToggleTodo(): void;
  inboxUnread: number;
  inboxOpen: boolean;
  onToggleInbox(): void;
  organizeOpen: boolean;
  onToggleOrganize(): void;
  onOpenSearch(): void;
  settingsMenuOpen?: boolean;
  onOpenSettings(): void;
  onDockDrop(kind: DockItemKind, pageX: number, pageY: number): void;
  onDockTap(kind: DockItemKind): void;
  saving: boolean;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const glass = chromeSurface(theme);
  const items = dockItems(L);
  const [ghost, setGhost] = useState<{ kind: DockItemKind; pageX: number; pageY: number } | null>(null);
  const rootOrigin = useRef({ x: 0, y: 0 });
  const rootRef = useRef<View>(null);

  const pillBox = [
    {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 2,
      padding: 4,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: glass.border,
      backgroundColor: glass.bg,
    },
    webGlass(14),
    webShadow("md"),
  ];

  const ghostItem = ghost ? items.find((i) => i.kind === ghost.kind) : null;

  return (
    <View
      ref={rootRef}
      pointerEvents="box-none"
      onLayout={() => rootRef.current?.measureInWindow((x, y) => (rootOrigin.current = { x, y }))}
      style={{
        position: "absolute",
        top: compact ? 8 : 12,
        left: compact ? 8 : 14,
        right: compact ? 8 : 14,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        zIndex: 60,
        overflow: "visible",
      }}
    >
      {/* Left floating pill: Project switcher + View Mode */}
      <View style={pillBox}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={L("Switch project", "切换项目")}
          onPress={onSwitchProject}
          style={[
            { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 9 },
            webCursor("pointer"),
          ]}
        >
          <Icon name="LayoutDashboard" size={14} color={c.accent} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600", maxWidth: compact ? 115 : 170 }}>
            {projectName}
          </Text>
          <Icon name="ChevronDown" size={12} color={c.foregroundMuted} />
        </Pressable>

        {!compact ? (
          <>
            <View style={{ width: 1, height: 18, backgroundColor: c.border, marginHorizontal: 2 }} />
            <View style={{ flexDirection: "row", backgroundColor: withAlpha(c.surface0, 0.8), borderRadius: 9, padding: 2 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => onChangeViewMode("canvas")}
                style={[
                  {
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 7,
                    backgroundColor: viewMode === "canvas" ? c.surface2 : "transparent",
                  },
                  webCursor("pointer"),
                ]}
              >
                <Text style={{ color: viewMode === "canvas" ? c.foreground : c.foregroundMuted, fontSize: 12, fontWeight: viewMode === "canvas" ? "600" : "400" }}>
                  {L("Canvas", "画布")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => onChangeViewMode("outline")}
                style={[
                  {
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 7,
                    backgroundColor: viewMode === "outline" ? c.surface2 : "transparent",
                  },
                  webCursor("pointer"),
                ]}
              >
                <Text style={{ color: viewMode === "outline" ? c.foreground : c.foregroundMuted, fontSize: 12, fontWeight: viewMode === "outline" ? "600" : "400" }}>
                  {L("Outline", "大纲")}
                </Text>
              </Pressable>
            </View>
            {stats.needs > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={onJumpNeeds}
                style={[
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    marginLeft: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 4,
                    borderRadius: 8,
                    backgroundColor: withAlpha(c.statusWarning, 0.15),
                  },
                  webCursor("pointer"),
                ]}
              >
                <Dot theme={theme} tone="need" size={6} />
                <Text style={{ color: c.statusWarning, fontSize: 11.5, fontWeight: "600" }}>{stats.needs}</Text>
              </Pressable>
            ) : stats.running > 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 4, paddingHorizontal: 6 }}>
                <Dot theme={theme} tone="run" size={6} />
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{stats.running}</Text>
              </View>
            ) : null}
            {connectionState === "live" ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 4, paddingHorizontal: 5 }}>
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.statusSuccess }} />
                <Text style={{ color: c.foregroundMuted, fontSize: 10.5 }}>{L("Live", "实时")}</Text>
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      {/* Center floating Apple Freeform Creation & Tool Dock (desktop canvas mode) */}
      {!compact && viewMode === "canvas" ? (
        <View style={pillBox}>
          <View style={{ flexDirection: "row", backgroundColor: withAlpha(c.surface0, 0.8), borderRadius: 9, padding: 2 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={L("Hand pan tool", "抓手平移工具")}
              onPress={() => onChangeToolMode("pan")}
              style={[
                { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 7, backgroundColor: toolMode === "pan" ? c.surface2 : "transparent" },
                webCursor("pointer"),
              ]}
            >
              <Icon name="Hand" size={14} color={toolMode === "pan" ? c.accent : c.foregroundMuted} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={L("Marquee select tool (or hold Shift and drag)", "框选多选工具（也可按住 Shift 拖动）")}
              onPress={() => onChangeToolMode("select")}
              style={[
                { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 7, backgroundColor: toolMode === "select" ? c.surface2 : "transparent" },
                webCursor("pointer"),
              ]}
            >
              <Icon name="MousePointer" size={14} color={toolMode === "select" ? c.accent : c.foregroundMuted} />
            </Pressable>
          </View>
          <View style={{ width: 1, height: 18, backgroundColor: c.border, marginHorizontal: 2 }} />
          {items.map((item) => (
            <DockButton
              key={item.kind}
              item={item}
              theme={theme}
              compact={false}
              onGhost={(g) => {
                rootRef.current?.measureInWindow((x, y) => (rootOrigin.current = { x, y }));
                setGhost(g);
              }}
              onDrop={onDockDrop}
              onTap={onDockTap}
            />
          ))}
        </View>
      ) : null}

      {/* Right floating pill: Search / Organize / Undo / Inbox / Settings */}
      <View style={pillBox}>
        {saving ? (
          <View style={{ paddingHorizontal: 6 }}>
            <Icon name="RefreshCw" size={12} color={c.foregroundMuted} />
          </View>
        ) : null}
        {!compact ? <PillButton theme={theme} icon="Search" onPress={onOpenSearch} /> : null}
        {undoLabel ? <PillButton theme={theme} icon="Undo2" label={compact ? undefined : L("Undo", "撤销")} onPress={onUndo} /> : null}
        {!compact ? (
          <PillButton theme={theme} icon="Sliders" label={L("Organize", "整理")} active={organizeOpen} onPress={onToggleOrganize} />
        ) : null}
        <PillButton
          theme={theme}
          icon="CheckSquare"
          label={compact ? undefined : L("Todos", "待办")}
          active={todoOpen}
          badge={todoPending}
          badgeTone="accent"
          onPress={onToggleTodo}
        />
        <PillButton theme={theme} icon="Inbox" label={compact ? undefined : L("Inbox", "Inbox")} active={inboxOpen} badge={inboxUnread} onPress={onToggleInbox} />
        {!compact ? <PillButton theme={theme} icon="Settings" active={Boolean(settingsMenuOpen)} onPress={onOpenSettings} /> : null}
      </View>

      {/* Floating drag ghost when dragging from creation dock */}
      {ghost && ghostItem ? (
        <View
          pointerEvents="none"
          style={[
            {
              position: "absolute",
              left: ghost.pageX - rootOrigin.current.x - 58,
              top: ghost.pageY - rootOrigin.current.y - 22,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 12,
              borderWidth: 1.5,
              borderStyle: "dashed",
              borderColor: c.accent,
              backgroundColor: glass.bg,
              zIndex: 100,
            },
            webGlass(10),
            webShadow("lg"),
          ]}
        >
          <Icon name={ghostItem.icon} size={14} color={c.accent} />
          <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{ghostItem.label}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ---------- Organize Popover Menu ----------

export function OrganizeMenu({
  theme,
  open,
  board,
  trayCount,
  showWires,
  masterBusy,
  onClose,
  onTidyUnpinned,
  onToggleCollapseDone,
  onToggleShowArchived,
  onToggleWires,
  onOpenImport,
  onOpenExport,
  onMasterOrganize,
  onMasterRealign,
  onRequestReset,
}: {
  theme: PluginTheme;
  open: boolean;
  board: Board;
  trayCount: number;
  showWires: boolean;
  masterBusy: boolean;
  onClose(): void;
  onTidyUnpinned(): void;
  onToggleCollapseDone(): void;
  onToggleShowArchived(): void;
  onToggleWires(): void;
  onOpenImport(): void;
  onOpenExport?(): void;
  onMasterOrganize(): void;
  onMasterRealign?(): void;
  onRequestReset(): void;
}) {
  const { L } = useLang();
  if (!open) return null;
  const c = theme.colors;
  const glass = chromeSurface(theme);

  const row = (icon: string, title: string, hint: string, onPress: () => void, danger?: boolean, disabled?: boolean) => (
    <Pressable
      key={title}
      accessibilityRole="button"
      disabled={disabled}
      onPress={() => {
        onPress();
        onClose();
      }}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered === true;
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 9,
            backgroundColor: hovered ? withAlpha(c.foreground, 0.06) : "transparent",
            opacity: disabled ? 0.45 : 1,
          },
          webCursor(disabled ? "default" : "pointer"),
        ];
      }}
    >
      <Icon name={icon} size={14} color={danger ? c.statusDanger : c.foregroundMuted} />
      <Text style={{ color: danger ? c.statusDanger : c.foreground, fontSize: 13, flex: 1 }}>{title}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{hint}</Text>
    </Pressable>
  );

  return (
    <View
      style={[
        {
          position: "absolute",
          top: 62,
          right: 84,
          width: 268,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: glass.border,
          backgroundColor: glass.bg,
          padding: 6,
          gap: 2,
          zIndex: 80,
        },
        webGlass(16),
        webShadow("lg"),
      ]}
    >
      {row("LayoutDashboard", L("Auto-align workspaces", "自动对齐全部工作区"), L("Unpin all", "取消工作区固定"), onTidyUnpinned)}
      {row(
        board.collapseDone ? "Eye" : "EyeOff",
        board.collapseDone ? L("Expand done workspaces", "展开已完成工作区") : L("Collapse done workspaces", "收起已完成工作区"),
        board.collapseDone ? L("Collapsed", "已收起") : L("Expanded", "展开中"),
        onToggleCollapseDone,
      )}
      {row(
        "Archive",
        board.showArchived ? L("Hide archive contents", "隐藏归档区内容") : L("Show archive contents", "显示归档区内容"),
        board.showArchived ? L("Shown", "显示中") : L("Collapsed", "已折叠"),
        onToggleShowArchived,
      )}
      {row(
        "GitBranch",
        showWires ? L("Hide dispatch wires", "隐藏派发连线") : L("Show dispatch wires", "显示派发连线"),
        showWires ? L("Shown", "已显示") : L("Hidden", "已隐藏"),
        onToggleWires,
      )}
      {row(
        "FolderPlus",
        L("Import workspaces", "导入已有工作区"),
        trayCount ? L(`${trayCount} to import`, `${trayCount} 待导入`) : L("All imported", "已全部导入"),
        onOpenImport,
        false,
        trayCount === 0,
      )}
      {onOpenExport ? row("Image", L("Export / Share snapshot", "截图与分享画布"), "PNG / SVG", onOpenExport) : null}
      <View style={{ height: 1, backgroundColor: c.border, marginVertical: 4, marginHorizontal: 6 }} />
      {row(
        "Wand2",
        L("Master organize by topic", "让 Master 按主题整理"),
        masterBusy ? L("Running…", "执行中…") : L("Undoable", "可撤销"),
        onMasterOrganize,
        false,
        masterBusy,
      )}
      {onMasterRealign
        ? row(
            "Compass",
            L("Sync playbook & realign", "同步新规范并纠偏画布"),
            masterBusy ? L("Running…", "执行中…") : L("Realign", "热注入"),
            onMasterRealign,
            false,
            masterBusy,
          )
        : null}
      <View style={{ height: 1, backgroundColor: c.border, marginVertical: 4, marginHorizontal: 6 }} />
      {row("RotateCcw", L("Reset all layouts", "重置全部布局"), L("Incl. control", "含控制区"), onRequestReset, true)}
    </View>
  );
}

// ---------- Top-Right Settings Quick Menu (Global Settings Jump + Project Overrides) ----------

export function SettingsMenu({
  theme,
  open,
  projectName,
  language,
  onChangeLanguage,
  wheelMode,
  onChangeWheelMode,
  onClose,
  onOpenGlobalSettings,
  onOpenProjectSettings,
}: {
  theme: PluginTheme;
  open: boolean;
  projectName: string;
  language?: UiLanguage;
  onChangeLanguage?(next: UiLanguage): void;
  wheelMode?: WheelMode;
  onChangeWheelMode?(next: WheelMode): void;
  onClose(): void;
  onOpenGlobalSettings?(): void;
  onOpenProjectSettings(): void;
}) {
  const { isZh, L } = useLang();
  if (!open) return null;
  const c = theme.colors;
  const glass = chromeSurface(theme);
  const activeLang: UiLanguage = language ?? "auto";
  const activeWheel: WheelMode = wheelMode ?? "pan";
  const langOptions: readonly { value: UiLanguage; label: string }[] = [
    { value: "auto", label: L("Auto", "跟随") },
    { value: "zh-CN", label: "中文" },
    { value: "en", label: "EN" },
  ];
  const wheelOptions: readonly { value: WheelMode; icon: string; label: string }[] = [
    { value: "pan", icon: "Move", label: L("Scroll", "滚动") },
    { value: "zoom", icon: "ZoomIn", label: L("Zoom", "缩放") },
  ];

  const item = (
    icon: string,
    title: string,
    subtitle: string,
    onPress: () => void,
    options?: { accent?: boolean; trailingIcon?: string },
  ) => (
    <Pressable
      key={title}
      accessibilityRole="button"
      onPress={() => {
        onClose();
        onPress();
      }}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered === true;
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 10,
            paddingVertical: 9,
            borderRadius: 10,
            backgroundColor: hovered
              ? options?.accent
                ? withAlpha(c.accent, 0.12)
                : withAlpha(c.foreground, 0.06)
              : "transparent",
          },
          webCursor("pointer"),
        ];
      }}
    >
      <View
        style={{
          width: 28,
          height: 28,
          borderRadius: 8,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: options?.accent ? withAlpha(c.accent, 0.14) : withAlpha(c.foreground, 0.06),
        }}
      >
        <Icon name={icon} size={14} color={options?.accent ? c.accent : c.foregroundMuted} />
      </View>
      <View style={{ flex: 1, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: options?.accent ? c.accent : c.foreground, fontSize: 13, fontWeight: "600" }}>
          {title}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
          {subtitle}
        </Text>
      </View>
      {options?.trailingIcon ? <Icon name={options.trailingIcon} size={13.5} color={options?.accent ? c.accent : c.foregroundMuted} /> : null}
    </Pressable>
  );

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        zIndex: 82,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={L("Close settings menu", "关闭设置菜单")}
        onPress={onClose}
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
      />
      <View
        style={[
          {
            position: "absolute",
            top: 62,
            right: 14,
            width: 276,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: glass.border,
            backgroundColor: glass.bg,
            padding: 6,
            gap: 3,
          },
          webGlass(16),
          webShadow("lg"),
        ]}
      >
        {onOpenGlobalSettings
          ? item(
              "Settings",
              L("Global plugin settings", "全局插件设置"),
              L("Master defaults · Sidecar policy & webhook", "默认权限 · Sidecar 巡检策略与 Webhook"),
              onOpenGlobalSettings,
              { accent: true, trailingIcon: "ArrowUpRight" },
            )
          : null}
        {onOpenGlobalSettings ? <View style={{ height: 1, backgroundColor: c.border, marginVertical: 2, marginHorizontal: 6 }} /> : null}
        {item(
          "Sliders",
          L("Project overrides", "当前项目编排设置"),
          L(`Master level & Sidecar for ${projectName}`, `仅为「${projectName}」覆盖权限与巡检`),
          onOpenProjectSettings,
        )}
        {onChangeLanguage ? (
          <>
            <View style={{ height: 1, backgroundColor: c.border, marginVertical: 3, marginHorizontal: 6 }} />
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 7,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Icon name="Globe" size={13.5} color={c.foregroundMuted} />
                <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>{L("Language", "界面语言")}</Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 2,
                  borderRadius: 8,
                  backgroundColor: withAlpha(c.surface0, 0.9),
                  borderWidth: 1,
                  borderColor: c.border,
                  gap: 2,
                }}
              >
                {langOptions.map((opt) => {
                  const selected = activeLang === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="button"
                      accessibilityLabel={
                        opt.value === "auto"
                          ? L("Follow Paseo language", "跟随 Paseo 语言")
                          : opt.value === "zh-CN"
                            ? "切换为简体中文"
                            : "Switch to English"
                      }
                      onPress={() => onChangeLanguage(opt.value)}
                      style={[
                        {
                          paddingHorizontal: 8,
                          paddingVertical: 3.5,
                          borderRadius: 6,
                          backgroundColor: selected ? c.accent : "transparent",
                        },
                        webCursor("pointer"),
                      ]}
                    >
                      <Text
                        style={{
                          color: selected ? c.accentForeground : c.foregroundMuted,
                          fontSize: 11,
                          fontWeight: selected ? "600" : "500",
                        }}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 10.5, paddingHorizontal: 10, paddingBottom: 4 }}>
              {activeLang === "auto"
                ? L(`Following Paseo (${isZh ? "中文" : "English"})`, `当前跟随 Paseo（${isZh ? "简体中文" : "English"}）`)
                : activeLang === "zh-CN"
                  ? "当前固定为简体中文"
                  : "Locked to English"}
            </Text>
          </>
        ) : null}
        {onChangeWheelMode ? (
          <>
            <View style={{ height: 1, backgroundColor: c.border, marginVertical: 3, marginHorizontal: 6 }} />
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 7,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Icon name={activeWheel === "zoom" ? "ZoomIn" : "Move"} size={13.5} color={c.foregroundMuted} />
                <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>{L("Wheel", "滚轮模式")}</Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 2,
                  borderRadius: 8,
                  backgroundColor: withAlpha(c.surface0, 0.9),
                  borderWidth: 1,
                  borderColor: c.border,
                  gap: 2,
                }}
              >
                {wheelOptions.map((opt) => {
                  const selected = activeWheel === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="button"
                      accessibilityLabel={
                        opt.value === "pan"
                          ? L("Switch wheel to Scroll / Pan", "切换滚轮为滚动平移")
                          : L("Switch wheel to Zoom", "切换滚轮为缩放画布")
                      }
                      onPress={() => onChangeWheelMode(opt.value)}
                      style={[
                        {
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 3.5,
                          borderRadius: 6,
                          backgroundColor: selected ? c.accent : "transparent",
                        },
                        webCursor("pointer"),
                      ]}
                    >
                      <Icon name={opt.icon} size={11.5} color={selected ? c.accentForeground : c.foregroundMuted} />
                      <Text
                        style={{
                          color: selected ? c.accentForeground : c.foregroundMuted,
                          fontSize: 11,
                          fontWeight: selected ? "600" : "500",
                        }}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 10.5, paddingHorizontal: 10, paddingBottom: 4 }}>
              {activeWheel === "zoom"
                ? L("Wheel zooms · Shift + wheel or drag pans", "滚轮缩放画布 · Shift + 滚轮或拖拽平移")
                : L("Wheel pans · Ctrl/Cmd + wheel zooms", "滚轮平移画布 · Ctrl/Cmd + 滚轮缩放")}
            </Text>
          </>
        ) : null}
      </View>
    </View>
  );
}

// ---------- Bottom-Left Floating Zoom Pill ----------

export function FloatingZoomPill({
  theme,
  scale,
  zoom,
  minimapOpen,
  wheelMode,
  onChangeWheelMode,
  compact,
  onZoomOut,
  onZoomIn,
  onReset100,
  onFit,
  onToggleMinimap,
}: {
  theme: PluginTheme;
  scale: number;
  zoom: ZoomLevel;
  minimapOpen: boolean;
  wheelMode?: WheelMode;
  onChangeWheelMode?(next: WheelMode): void;
  compact: boolean;
  onZoomOut(): void;
  onZoomIn(): void;
  onReset100(): void;
  onFit(): void;
  onToggleMinimap(): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const glass = chromeSurface(theme);
  const zoomText = zoom === "far" ? L("Far", "远") : zoom === "near" ? L("Near", "近") : L("Mid", "中");
  const activeWheel: WheelMode = wheelMode ?? "pan";
  return (
    <View
      style={[
        {
          position: "absolute",
          left: compact ? 10 : 14,
          bottom: compact ? 64 : 14,
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
          padding: 4,
          borderRadius: 13,
          borderWidth: 1,
          borderColor: glass.border,
          backgroundColor: glass.bg,
          zIndex: 55,
        },
        webGlass(14),
        webShadow("md"),
      ]}
    >
      <PillButton theme={theme} icon="Minus" onPress={onZoomOut} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={L("Reset zoom to 100%", "重置为 100% 缩放")}
        onPress={onReset100}
        style={[{ paddingHorizontal: 6, paddingVertical: 4, borderRadius: 7 }, webCursor("pointer")]}
      >
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
          {Math.round(scale * 100)}%
        </Text>
      </Pressable>
      <PillButton theme={theme} icon="Plus" onPress={onZoomIn} />
      <View style={{ width: 1, height: 16, backgroundColor: c.border, marginHorizontal: 2 }} />
      <PillButton theme={theme} icon="Maximize2" label={compact ? undefined : L("Fit", "适应")} onPress={onFit} />
      {!compact ? (
        <>
          <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: c.surface0 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{zoomText}</Text>
          </View>
          <PillButton theme={theme} icon="Compass" active={minimapOpen} onPress={onToggleMinimap} />
          {onChangeWheelMode ? (
            <>
              <View style={{ width: 1, height: 16, backgroundColor: c.border, marginHorizontal: 2 }} />
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: withAlpha(c.surface0, 0.85),
                  borderRadius: 9,
                  padding: 2,
                  gap: 1,
                }}
              >
                {(
                  [
                    {
                      value: "pan" as const,
                      icon: "Move",
                      label: L("Scroll", "滚动"),
                      a11y: L("Wheel mode: Scroll canvas (Ctrl/Cmd + wheel zooms)", "滚轮模式：滚动平移画布（Ctrl/Cmd + 滚轮缩放）"),
                    },
                    {
                      value: "zoom" as const,
                      icon: "ZoomIn",
                      label: L("Zoom", "缩放"),
                      a11y: L("Wheel mode: Zoom canvas (Shift + wheel pans)", "滚轮模式：缩放画布（Shift + 滚轮平移）"),
                    },
                  ] as const
                ).map((opt) => {
                  const active = activeWheel === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="button"
                      accessibilityLabel={opt.a11y}
                      accessibilityState={{ selected: active }}
                      onPress={() => onChangeWheelMode(opt.value)}
                      style={[
                        {
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 7,
                          paddingVertical: 3.5,
                          borderRadius: 7,
                          backgroundColor: active ? c.surface2 : "transparent",
                        },
                        webCursor("pointer"),
                      ]}
                    >
                      <Icon name={opt.icon} size={12.5} color={active ? c.accent : c.foregroundMuted} />
                      <Text
                        style={{
                          color: active ? c.foreground : c.foregroundMuted,
                          fontSize: 11.5,
                          fontWeight: active ? "600" : "500",
                        }}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

// ---------- Desktop Floating Minimap ----------

export function Minimap({
  theme,
  layout,
  view,
  viewportSize,
  onJumpToWorld,
}: {
  theme: PluginTheme;
  layout: CanvasLayout;
  view: ViewState;
  viewportSize: { w: number; h: number };
  onJumpToWorld(p: Point): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const glass = chromeSurface(theme);
  const MAP_W = 196;
  const MAP_H = 128;
  const PAD = 10;

  const b = layout.bounds;
  const bw = Math.max(b.w, 600);
  const bh = Math.max(b.h, 400);
  const s = Math.min((MAP_W - PAD * 2) / bw, (MAP_H - PAD * 2) / bh);
  const ox = PAD + (MAP_W - PAD * 2 - bw * s) / 2 - b.x * s;
  const oy = PAD + (MAP_H - PAD * 2 - bh * s) / 2 - b.y * s;

  const mapRect = (r: Rect) => ({
    left: ox + r.x * s,
    top: oy + r.y * s,
    width: Math.max(4, r.w * s),
    height: Math.max(3, r.h * s),
  });

  const vpWorld: Rect = {
    x: -view.x / view.scale,
    y: -view.y / view.scale,
    w: viewportSize.w / view.scale,
    h: viewportSize.h / view.scale,
  };
  const vpMapped = mapRect(vpWorld);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={L("Minimap navigation: click to jump to canvas position", "缩略图导航：点击跳转画布位置")}
      onPress={(e) => {
        const lx = e.nativeEvent.locationX;
        const ly = e.nativeEvent.locationY;
        onJumpToWorld({ x: (lx - ox) / s, y: (ly - oy) / s });
      }}
      style={[
        {
          position: "absolute",
          right: 14,
          bottom: 14,
          width: MAP_W,
          height: MAP_H,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: glass.border,
          backgroundColor: glass.bg,
          overflow: "hidden",
          zIndex: 55,
        },
        webGlass(14),
        webShadow("md"),
        webCursor("pointer"),
      ]}
    >
      {/* Control zone */}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          ...mapRect(layout.ctrl),
          borderRadius: 3,
          backgroundColor: withAlpha(c.accent, 0.55),
        }}
      />
      {/* Regions */}
      {layout.regions.map((r) => (
        <View
          key={r.key}
          pointerEvents="none"
          style={{
            position: "absolute",
            ...mapRect(r.rect),
            borderRadius: 3,
            backgroundColor: withAlpha(toneColor(theme, r.workspace.archived ? "archived" : workspaceTone(r.workspace.status)), 0.5),
          }}
        />
      ))}
      {/* Free cards */}
      {layout.cards
        .filter((x) => !x.card.workspaceId)
        .map((x) => (
          <View
            key={x.card.id}
            pointerEvents="none"
            style={{
              position: "absolute",
              ...mapRect(x.rect),
              borderRadius: 2,
              backgroundColor: withAlpha(c.statusWarning, 0.55),
            }}
          />
        ))}
      {/* Current viewport indicator */}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          ...vpMapped,
          borderRadius: 3,
          borderWidth: 1.5,
          borderColor: c.accent,
          backgroundColor: withAlpha(c.accent, 0.1),
        }}
      />
    </Pressable>
  );
}

// ---------- Bottom Floating Toast for Agent Canvas Edits ----------

export function AgentChangeToast({
  theme,
  entry,
  actorName,
  compact,
  onRevert,
  onRevertBatch,
  onOpenLog,
  onDismiss,
}: {
  theme: PluginTheme;
  entry: LogEntry | null;
  actorName: string;
  compact: boolean;
  onRevert(logId: string): void;
  onRevertBatch(batchId: string): void;
  onOpenLog(): void;
  onDismiss(logId: string): void;
}) {
  const { L } = useLang();
  if (!entry) return null;
  const c = theme.colors;
  const glass = chromeSurface(theme);
  const isBatch = Boolean(entry.batchId && (entry.batchCount ?? 1) > 1);
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: compact ? 66 : 16,
        alignItems: "center",
        zIndex: 70,
      }}
    >
      <View
        style={[
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            maxWidth: 560,
            paddingHorizontal: 14,
            paddingVertical: 9,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: withAlpha(c.accent, 0.5),
            backgroundColor: glass.bg,
          },
          webGlass(14),
          webShadow("lg"),
        ]}
      >
        <Icon name="Sparkles" size={14} color={c.accent} />
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, flexShrink: 1 }}>
          {isBatch
            ? L(`${actorName} made ${entry.batchCount} edits · ${entry.label}`, `${actorName} 批量修改 ${entry.batchCount} 处 · ${entry.label}`)
            : L(`${actorName}: ${entry.label}`, `${actorName}：${entry.label}`)}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => (isBatch && entry.batchId ? onRevertBatch(entry.batchId) : onRevert(entry.id))}
          style={webCursor("pointer")}
        >
          <Text style={{ color: c.accent, fontSize: 12.5, fontWeight: "600" }}>{isBatch ? L("Undo batch", "整批撤销") : L("Undo", "撤销")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onOpenLog} style={webCursor("pointer")}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{L("History", "历史")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={L("Dismiss notice", "关闭提示")} onPress={() => onDismiss(entry.id)} style={webCursor("pointer")}>
          <Icon name="X" size={13} color={c.foregroundMuted} />
        </Pressable>
      </View>
    </View>
  );
}

// ---------- Compact Mobile Bottom Bar (matching wireframes v0.4 §02) ----------

export function CompactBottomBar({
  theme,
  viewMode,
  onChangeViewMode,
  onOpenAddSheet,
  onOpenOrganizeSheet,
  onOpenSettings,
}: {
  theme: PluginTheme;
  viewMode: "canvas" | "outline";
  onChangeViewMode(mode: "canvas" | "outline"): void;
  onOpenAddSheet(): void;
  onOpenOrganizeSheet(): void;
  onOpenSettings(): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const tab = (icon: string, label: string, active: boolean, onPress: () => void) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      onPress={onPress}
      style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 3, paddingVertical: 8 }}
    >
      <Icon name={icon} size={17} color={active ? c.accent : c.foregroundMuted} />
      <Text style={{ color: active ? c.accent : c.foregroundMuted, fontSize: 10.5, fontWeight: active ? "600" : "400" }}>{label}</Text>
    </Pressable>
  );
  return (
    <View
      style={{
        flexDirection: "row",
        borderTopWidth: 1,
        borderTopColor: c.border,
        backgroundColor: c.surface1,
        paddingHorizontal: 8,
      }}
    >
      {tab("LayoutDashboard", L("Canvas", "画布"), viewMode === "canvas", () => onChangeViewMode("canvas"))}
      {tab("ListTree", L("Outline", "大纲"), viewMode === "outline", () => onChangeViewMode("outline"))}
      {tab("Plus", L("New", "新建"), false, onOpenAddSheet)}
      {tab("Sliders", L("Organize", "整理"), false, onOpenOrganizeSheet)}
      {tab("Settings", L("Settings", "设置"), false, onOpenSettings)}
    </View>
  );
}

// ---------- Quick Canvas Search Modal (shortcut `/`) ----------

export function QuickSearchModal({
  open,
  theme,
  layout,
  snapshot,
  onClose,
  onFocusRect,
  onOpenAgent,
}: {
  open: boolean;
  theme: PluginTheme;
  layout: CanvasLayout;
  snapshot: Snapshot;
  onClose(): void;
  onFocusRect(rect: Rect, selectCardId?: string): void;
  onOpenAgent(agentId: string): void;
}) {
  const c = theme.colors;
  const { isZh } = useLang();
  const L = useCallback(<T,>(en: T, zh: T): T => (isZh ? zh : en), [isZh]);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const matches = useMemo(() => {
    const out: { id: string; kind: string; icon: string; title: string; subtitle: string; run: () => void }[] = [];
    for (const r of layout.regions) {
      if (!q || r.workspace.name.toLowerCase().includes(q)) {
        out.push({
          id: `r:${r.workspace.id}`,
          kind: L("Workspace", "工作区"),
          icon: "Folder",
          title: r.workspace.name,
          subtitle: L(
            `${r.agentCount} agent${r.agentCount === 1 ? "" : "s"} · ${r.cardCount} card${r.cardCount === 1 ? "" : "s"}`,
            `${r.agentCount} agent · ${r.cardCount} 卡片`,
          ),
          run: () => onFocusRect(r.rect),
        });
      }
      for (const n of r.nodes) {
        const title = n.agent.title ?? n.agent.id;
        if (!q || title.toLowerCase().includes(q) || (n.agent.model ?? "").toLowerCase().includes(q)) {
          out.push({
            id: `a:${n.agent.id}`,
            kind: n.depth === 0 ? "Main" : "Sub",
            icon: "Bot",
            title,
            subtitle: L(`In "${r.workspace.name}"`, `位于「${r.workspace.name}」`),
            run: () => onOpenAgent(n.agent.id),
          });
        }
      }
    }
    for (const cl of layout.cards) {
      const hay = `${cl.card.title ?? ""} ${cl.card.text} ${cl.card.filePath ?? ""} ${cl.card.url ?? ""}`.toLowerCase();
      if (!q || hay.includes(q)) {
        const wsName = snapshot.workspaces.find((w) => w.id === cl.card.workspaceId)?.name;
        out.push({
          id: `c:${cl.card.id}`,
          kind: cl.card.kind,
          icon:
            cl.card.kind === "todo"
              ? "CheckSquare"
              : cl.card.kind === "image"
                ? "Image"
                : cl.card.kind === "link"
                  ? "Link2"
                  : cl.card.kind === "file"
                    ? "FileText"
                    : "StickyNote",
          title: cl.card.title || cl.card.text || cl.card.filePath || cl.card.url || (cl.card.kind === "image" ? L("Image", "图片") : L("Card", "卡片")),
          subtitle: cl.card.workspaceId ? L(`In "${wsName ?? "Workspace"}"`, `归属「${wsName ?? "工作区"}」`) : L("Free card", "自由卡片"),
          run: () => onFocusRect(cl.rect, cl.card.id),
        });
      }
    }
    return out.slice(0, 30);
  }, [layout, snapshot, q, onFocusRect, onOpenAgent, L]);

  return (
    <Modal title={L("Find on canvas", "在画布中定位")} open={open} onOpenChange={(o) => !o && onClose()}>
      <Modal.Content scrollable={false} contentContainerStyle={{ padding: 16, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: c.border, borderRadius: 10, paddingHorizontal: 10, backgroundColor: c.surface0 }}>
          <Icon name="Search" size={14} color={c.foregroundMuted} />
          <TextInput
            autoFocus
            value={query}
            onChangeText={setQuery}
            placeholder={L("Search workspaces, agents, or cards…", "搜索工作区、agent 或卡片…")}
            placeholderTextColor={c.foregroundMuted}
            style={{ flex: 1, color: c.foreground, fontSize: 13.5, paddingVertical: 8 }}
          />
          {query ? (
            <Pressable accessibilityRole="button" onPress={() => setQuery("")}>
              <Icon name="X" size={13} color={c.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
        <ScrollView style={{ maxHeight: 320 }}>
          {matches.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, padding: 16, textAlign: "center" }}>
              {L("No matches found", "没有找到匹配项")}
            </Text>
          ) : (
            matches.map((m) => (
              <Pressable
                key={m.id}
                accessibilityRole="button"
                onPress={() => {
                  m.run();
                  onClose();
                }}
                style={(state) => {
                  const hovered = (state as { hovered?: boolean }).hovered === true;
                  return [
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 10,
                      paddingVertical: 9,
                      borderRadius: 9,
                      backgroundColor: hovered ? c.surface2 : "transparent",
                    },
                    webCursor("pointer"),
                  ];
                }}
              >
                <Icon name={m.icon} size={14} color={c.accent} />
                <View style={{ flex: 1, gap: 1 }}>
                  <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>
                    {m.title}
                  </Text>
                  <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5 }}>
                    {m.subtitle}
                  </Text>
                </View>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{m.kind}</Text>
              </Pressable>
            ))
          )}
        </ScrollView>
      </Modal.Content>
    </Modal>
  );
}
