import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginOpenScreenInput, PluginScreenProps } from "@getpaseo/plugin/client";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Image, Platform, Pressable, Text, View } from "react-native";
import {
  inboxActionRpc,
  inboxListRpc,
  inboxMarkReadRpc,
  masterDispatchRpc,
  masterOrganizeRpc,
  permissionRespondRpc,
  sidecarReportsRpc,
  sidecarRunNowRpc,
  sidecarStatusRpc,
  type BoardEvent,
  type InboxItem,
  type SidecarReport,
  type SidecarStatus,
} from "../shared/contracts";
import {
  imageUploadRpc,
  prefsGetRpc,
  prefsSetRpc,
  workspaceCreateRpc,
  type Board,
  type Card,
  type CardColor,
  type CardKind,
  type Connector,
  type ConnectorEndpoint,
  type Point,
  type Section,
} from "../shared/model";
import { CARD_GAP, arrangeWorkspaceCardPositions, nextCardSlot } from "../shared/card-layout";
import { paletteFromThemeColors } from "../shared/canvas-render";
import { createHoverPreviewController, type ChatDrawerState } from "../shared/hover-preview";
import { computeImageCardSize } from "../shared/images";
import { stripMarkdown, toggleMarkdownTaskLine } from "../shared/markdown";
import { masterStartRpc, masterStatusRpc, type MasterStatus } from "../shared/orchestration";
import { collectTodos } from "../shared/todos";
import { AgentChatDrawer } from "./chat-drawer";
import { CanvasContextMenu, type ContextMenuEntry, type ContextMenuHeader } from "./context-menu";
import { ArchiveView, BandLabelView, CardView, ControlZone, RegionView, SectionView, VisualLinksLayer } from "./elements";
import { ExportSnapshotModal, type ExportTargetPreset } from "./export-modal";
import { PacketOverlayLayer } from "./packet-layer";
import {
  AgentChangeToast,
  CompactBottomBar,
  FloatingTopBar,
  FloatingZoomPill,
  Minimap,
  OrganizeMenu,
  QuickSearchModal,
  SettingsMenu,
  type DockItemKind,
} from "./floating-chrome";
import { ConnectingBanner, MultiSelectBar } from "./freeform-tools";
import { cardKindMeta, swatchLabel, useLang } from "./i18n";
import { useCanvasPreferences } from "./preferences";
import { primeImageCache, useCardImageUri } from "./image-cache";
import { ImportWizard } from "./import-wizard";
import { InboxDrawer, type InboxTab } from "./inbox-drawer";
import {
  CARD_SIZE,
  G,
  clampLanePoint,
  clampWorldPoint,
  computeLayout,
  computeSubtreeMovePositions,
  computeVisualLinks,
  detachedCardWorldPos,
  freeSpot,
  hitTestCanvas,
  rectsIntersect,
  regionAt,
  resolveCardPlacement,
  trayWorkspaces,
  type CanvasHitTarget,
  type CanvasLayout,
  type Rect,
} from "./layout";
import { NoteMarkdown } from "./note-markdown";
import { CompactFocusView, OutlineView } from "./outline-view";
import type { PermissionRespondHandler } from "./permission-banner";
import { ProjectSettingsModal } from "./settings-screen";
import { CARD_COLORS, cardSwatch, withAlpha } from "./theme-tokens";
import { TodoHubDrawer } from "./todo-drawer";
import { useBoard } from "./use-board";
import { Viewport, type CanvasToolMode, type ViewportHandle, type ViewState, type ZoomLevel } from "./viewport";
import { attachCanvasHotkeys, attachWebImagePaste, pickWebImageFiles, prepareWebImageFiles, webCursor } from "./web";

function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function ActionButton({
  theme,
  label,
  onPress,
  primary,
  danger,
  disabled,
}: {
  theme: PluginTheme;
  label: string;
  onPress(): void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[
        {
          paddingHorizontal: 13,
          paddingVertical: 7,
          borderRadius: 9,
          borderWidth: 1,
          borderColor: danger ? c.statusDanger : primary ? c.accent : c.border,
          backgroundColor: danger ? withAlpha(c.statusDanger, 0.14) : primary ? c.accent : c.surface1,
          opacity: disabled ? 0.45 : 1,
        },
        webCursor(disabled ? "default" : "pointer"),
      ]}
    >
      <Text
        style={{
          color: danger ? c.statusDanger : primary ? c.accentForeground : c.foreground,
          fontSize: 12.5,
          fontWeight: primary || danger ? "600" : "500",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function Field({ theme, label, children }: { theme: PluginTheme; label: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 5 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>{label}</Text>
      {children}
    </View>
  );
}

type Dialog =
  | { kind: "none" }
  | {
      kind: "card";
      cardId: string | null;
      cardKind: CardKind;
      title: string;
      text: string;
      url: string;
      filePath: string;
      imageId: string | null;
      imageWidth: number | null;
      imageHeight: number | null;
      uploadingImage?: boolean;
      color: CardColor;
      done: boolean;
      locked: boolean;
      target: { workspaceId: string | null; pos: Point };
    }
  | { kind: "workspace"; title: string; pos: Point | null; busy: boolean }
  | {
      kind: "section";
      sectionId: string | null;
      title: string;
      color: CardColor;
      workspaceIds: string[];
      pos: Point | null;
      locked: boolean;
    }
  | {
      kind: "dispatch";
      workspaceId: string | null;
      newWorkspaceTitle: string;
      title: string;
      task: string;
      viaMaster: boolean;
      busy: boolean;
    }
  | { kind: "reset" };

/** Placement of a new or moved card: inside the region under its center, else free on the canvas. */
function placeCard(
  layout: CanvasLayout,
  world: Point,
  kind: CardKind,
  actualSize?: { w: number; h: number } | null,
): Pick<Card, "workspaceId" | "pos"> {
  return resolveCardPlacement(layout, world, kind, actualSize);
}

function nextSlotInRegion(board: Board, workspaceId: string, kind: CardKind = "todo"): Point {
  const existing = board.cards.filter((c) => c.workspaceId === workspaceId);
  return nextCardSlot(existing, { x: 0, y: 0 }, CARD_SIZE[kind] ?? CARD_SIZE.todo, CARD_GAP);
}

export function createBoardScreen(
  openScreen: (input: PluginOpenScreenInput) => void,
  openGlobalSettings?: () => void,
) {
  return function BoardScreen({ theme, params, navigation, host, layout: hostLayout }: PluginScreenProps) {
    const projectId = params.projectId ?? "";
    const c = theme.colors;
    const toast = useToast();
    const { isZh } = useLang();
    const { language: uiLanguage, setLanguage: setUiLanguage, wheelMode, setWheelMode } = useCanvasPreferences();
    const L = useCallback(<T,>(en: T, zh: T): T => (isZh ? zh : en), [isZh]);

    const viewport = useRef<ViewportHandle>(null);
    const [viewMode, setViewMode] = useState<"canvas" | "outline">("canvas");
    const [toolMode, setToolMode] = useState<CanvasToolMode>("pan");
    const [focusWsId, setFocusWsId] = useState<string | null>(null);
    const [hoveredWireTarget, setHoveredWireTarget] = useState<string | null>(null);
    const [activePacketLinkIds, setActivePacketLinkIds] = useState<string[]>([]);
    const onWireTargetHover = useCallback((targetId: string, hovered: boolean) => {
      setHoveredWireTarget((cur) => (hovered ? targetId : cur === targetId ? null : cur));
    }, []);
    const onControlWireHover = useCallback((hovered: boolean) => {
      setHoveredWireTarget((cur) => (hovered ? "control" : cur === "control" ? null : cur));
    }, []);
    const [chatDrawer, setChatDrawer] = useState<ChatDrawerState | null>(null);
    const hoverPreviewRef = useRef<ReturnType<typeof createHoverPreviewController> | null>(null);
    const chatAgentId = chatDrawer?.agentId ?? null;
    const chatMode = chatDrawer?.mode ?? "pinned";
    const [zoom, setZoom] = useState<ZoomLevel>("mid");
    const [scale, setScale] = useState(0.85);
    const [viewState, setViewState] = useState<ViewState>({ x: 40, y: 88, scale: 0.85 });
    const [minimapOpen, setMinimapOpen] = useState(false);
    const [showWires, setShowWires] = useState(true);
    const [livePackets, setLivePackets] = useState<NonNullable<BoardEvent["packet"]>[]>([]);

    // Selection, multi-select & Freeform custom connector states
    const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
    const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
    const [selectedConnectorId, setSelectedConnectorId] = useState<string | null>(null);
    const [multiCards, setMultiCards] = useState<string[]>([]);
    const [multiRegions, setMultiRegions] = useState<string[]>([]);
    const [connectingFrom, setConnectingFrom] = useState<{ endpoint: ConnectorEndpoint; label: string } | null>(null);
    const [cardDragTarget, setCardDragTarget] = useState<{
      cardId: string;
      sourceWsId: string | null;
      targetWsId: string | null;
    } | null>(null);
    const [draggingAgentId, setDraggingAgentId] = useState<string | null>(null);

    const [wizardOpen, setWizardOpen] = useState(false);
    const [organizeOpen, setOrganizeOpen] = useState(false);
    const [inboxOpen, setInboxOpen] = useState(false);
    const [inboxTab, setInboxTab] = useState<InboxTab>("inbox");
    const [todoOpen, setTodoOpen] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
    const [contextMenu, setContextMenu] = useState<{ screen: Point; world: Point; target: CanvasHitTarget } | null>(null);
    const [compactAddOpen, setCompactAddOpen] = useState(false);
    const [compactOrganizeOpen, setCompactOrganizeOpen] = useState(false);
    const [exportTarget, setExportTarget] = useState<ExportTargetPreset | null>(null);
    const [lightboxCardId, setLightboxCardId] = useState<string | null>(null);
    const [dialog, setDialog] = useState<Dialog>({ kind: "none" });

    const [master, setMaster] = useState<MasterStatus | null>(null);
    const [masterBusy, setMasterBusy] = useState(false);
    const [masterError, setMasterError] = useState<string | null>(null);
    const [sidecar, setSidecar] = useState<SidecarStatus | null>(null);
    const [sidecarBusy, setSidecarBusy] = useState(false);
    const [reports, setReports] = useState<SidecarReport[]>([]);
    const [inboxItems, setInboxItems] = useState<InboxItem[]>([]);
    const [inboxUnread, setInboxUnread] = useState(0);

    const viewReady = useRef<"pending" | "restored" | "fit">("pending");

    const getPrefs = useRpc(prefsGetRpc);
    const setPrefs = useRpc(prefsSetRpc);
    const createWorkspace = useRpc(workspaceCreateRpc);
    const uploadImage = useRpc(imageUploadRpc);
    const getMaster = useRpc(masterStatusRpc);
    const startMaster = useRpc(masterStartRpc);
    const organizeMaster = useRpc(masterOrganizeRpc);
    const dispatchTask = useRpc(masterDispatchRpc);
    const getSidecar = useRpc(sidecarStatusRpc);
    const runSidecarNow = useRpc(sidecarRunNowRpc);
    const getSidecarReports = useRpc(sidecarReportsRpc);
    const getInbox = useRpc(inboxListRpc);
    const markInboxRead = useRpc(inboxMarkReadRpc);
    const runInboxAction = useRpc(inboxActionRpc);
    const respondPermission = useRpc(permissionRespondRpc);

    const refreshOrchestration = useCallback(() => {
      if (!projectId) return;
      getMaster({ projectId })
        .then((m) => {
          setMaster(m);
          setMasterError(null);
        })
        .catch((e: unknown) =>
          setMasterError(
            L(
              `Orchestration unavailable: ${e instanceof Error ? e.message : String(e)}`,
              `编排模块不可用：${e instanceof Error ? e.message : String(e)}`,
            ),
          ),
        );
      getSidecar({ projectId })
        .then((s) => setSidecar(s))
        .catch(() => undefined);
      getInbox({ projectId, includeRead: true })
        .then((res) => {
          setInboxItems(res.items);
          setInboxUnread(res.unreadCount);
        })
        .catch(() => undefined);
    }, [projectId, getMaster, getSidecar, getInbox, L]);

    const handleRealtimeEvent = useCallback(
      (event: BoardEvent) => {
        if (event.kind === "packet" && event.packet) {
          const pkt = event.packet;
          setLivePackets((prev) => [...prev.slice(-24), pkt]);
          return;
        }
        if (event.kind === "board" || event.kind === "inbox" || event.kind === "sidecar" || event.kind === "snapshot") {
          refreshOrchestration();
        }
      },
      [refreshOrchestration],
    );

    const getLiveCaptureContext = useCallback(() => {
      if (viewMode !== "canvas") return null;
      const worldNode = viewport.current?.worldNode() ?? null;
      if (!worldNode) return null;
      return {
        worldNode,
        backgroundColor: c.surface0,
        dotColor: withAlpha(c.foregroundMuted, 0.24),
        palette: paletteFromThemeColors(theme.colors),
      };
    }, [viewMode, c.surface0, c.foregroundMuted, theme.colors]);

    const state = useBoard(projectId, handleRealtimeEvent, getLiveCaptureContext);
    const { board, snapshot, error, update, undo, revert, revertBatch, refresh } = state;

    const [expandedArchivedWs, setExpandedArchivedWs] = useState<Set<string>>(() => new Set());
    const toggleWorkspaceArchivedSessions = useCallback((workspaceId: string) => {
      setExpandedArchivedWs((prev) => {
        const next = new Set(prev);
        if (next.has(workspaceId)) next.delete(workspaceId);
        else next.add(workspaceId);
        return next;
      });
    }, []);

    const layout: CanvasLayout | null = useMemo(
      () => (board && snapshot ? computeLayout(board, snapshot, { expandedArchivedWs }) : null),
      [board, snapshot, expandedArchivedWs],
    );
    const layoutRef = useRef(layout);
    layoutRef.current = layout;
    const hasLayout = layout !== null;
    const tray = useMemo(() => (board && snapshot ? trayWorkspaces(board, snapshot) : []), [board, snapshot]);
    const todoSummary = useMemo(
      () =>
        board && snapshot
          ? collectTodos(board, snapshot)
          : { groups: [], total: 0, done: 0, pending: 0, cardTotal: 0, cardPending: 0, noteTaskTotal: 0, noteTaskPending: 0 },
      [board, snapshot],
    );

    const clearAllSelections = useCallback(() => {
      setSelectedCardId(null);
      setSelectedRegionId(null);
      setSelectedConnectorId(null);
      setMultiCards([]);
      setMultiRegions([]);
      setConnectingFrom(null);
    }, []);

    const closeChatDrawer = useCallback(() => {
      hoverPreviewRef.current?.close();
    }, []);

    const pinChatPreview = useCallback(() => {
      hoverPreviewRef.current?.pinPreview();
    }, []);

    const onAgentHoverChange = useCallback((agentId: string, hovered: boolean) => {
      hoverPreviewRef.current?.onCardHover(agentId, hovered);
    }, []);

    const onChatDrawerHoverChange = useCallback((hovered: boolean) => {
      hoverPreviewRef.current?.onDrawerHover(hovered);
    }, []);

    useEffect(() => {
      const ctrl = createHoverPreviewController({
        onChange: (next) => setChatDrawer(next),
      });
      hoverPreviewRef.current = ctrl;
      return () => {
        ctrl.dispose();
        if (hoverPreviewRef.current === ctrl) hoverPreviewRef.current = null;
      };
    }, []);

    const hoverPreviewBlocked =
      hostLayout.compact ||
      viewMode !== "canvas" ||
      inboxOpen ||
      todoOpen ||
      organizeOpen ||
      searchOpen ||
      settingsOpen ||
      settingsMenuOpen ||
      Boolean(contextMenu) ||
      wizardOpen ||
      compactAddOpen ||
      compactOrganizeOpen ||
      Boolean(lightboxCardId) ||
      Boolean(cardDragTarget) ||
      Boolean(draggingAgentId) ||
      dialog.kind !== "none" ||
      Boolean(connectingFrom);

    useEffect(() => {
      hoverPreviewRef.current?.setBlocked(hoverPreviewBlocked);
    }, [hoverPreviewBlocked]);

    useEffect(() => {
      if (chatDrawer && snapshot && !snapshot.agents.some((a) => a.id === chatDrawer.agentId)) {
        hoverPreviewRef.current?.close();
      }
    }, [chatDrawer, snapshot]);

    // Remember this project and restore its last view.
    useEffect(() => {
      if (!projectId) return;
      viewReady.current = "pending";
      clearAllSelections();
      setCardDragTarget(null);
      setDraggingAgentId(null);
      setFocusWsId(null);
      setLightboxCardId(null);
      setSettingsMenuOpen(false);
      setContextMenu(null);
      closeChatDrawer();
      void setPrefs({ lastProjectId: projectId }).catch(() => undefined);
      getPrefs({})
        .then((prefs) => {
          const saved = prefs.views[projectId];
          if (saved && viewReady.current === "pending") {
            viewReady.current = "restored";
            viewport.current?.setView(saved);
            setScale(saved.scale);
            setViewState(saved);
          }
        })
        .catch(() => undefined);
    }, [projectId, getPrefs, setPrefs, clearAllSelections, closeChatDrawer]);

    // First visit without a saved view: fit once when layout first arrives.
    useEffect(() => {
      if (!hasLayout || viewReady.current !== "pending") return;
      const timer = setTimeout(() => {
        if (viewReady.current !== "pending" || !layoutRef.current) return;
        viewReady.current = "fit";
        viewport.current?.fit(layoutRef.current.bounds);
      }, 280);
      return () => clearTimeout(timer);
    }, [hasLayout, projectId]);

    useEffect(() => {
      if (!board || !snapshot) return;
      if (!board.importOffered) {
        if (tray.length > 0) setWizardOpen(true);
        else update((b) => ({ ...b, importOffered: true }));
      }
    }, [board, snapshot, tray.length, update]);

    const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => {
      return () => {
        if (saveTimer.current) clearTimeout(saveTimer.current);
      };
    }, []);

    const onViewChange = useCallback(
      (next: ViewState) => {
        setViewState(next);
        setContextMenu((cur) => (cur ? null : cur));
        if (viewReady.current === "pending") return;
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => void setPrefs({ view: { projectId, view: next } }).catch(() => undefined), 900);
      },
      [projectId, setPrefs],
    );

    // Poll orchestration status as fallback / safety net only while app is active.
    useEffect(() => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let active = AppState.currentState === "active";
      let stopped = false;
      const interval = state.connectionState === "live" ? 25000 : 12000;
      const loop = () => {
        if (stopped) return;
        if (active) refreshOrchestration();
        timer = setTimeout(loop, interval);
      };
      loop();
      const sub = AppState.addEventListener("change", (st) => {
        active = st === "active";
        if (active) refreshOrchestration();
      });
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        sub.remove();
      };
    }, [refreshOrchestration, state.connectionState]);

    useEffect(() => {
      if (!inboxOpen || inboxTab !== "sidecar" || !projectId) return;
      getSidecarReports({ projectId, limit: 20 })
        .then((r) => setReports(r.reports))
        .catch(() => undefined);
    }, [inboxOpen, inboxTab, projectId, getSidecarReports]);

    const openAgentFullscreen = useCallback(
      (agentId: string) => {
        if (navigation) navigation.openAgent({ agentId, serverId: host.id });
        else toast.show(L("This Paseo version does not support opening agents from plugins", "当前 Paseo 版本不支持从插件跳转"));
      },
      [navigation, host.id, toast, L],
    );

    // Clicking an agent opens the right-side Cockpit Chat Drawer pinned on desktop so you stay on the canvas!
    const openAgentDrawer = useCallback((agentId: string) => {
      setOrganizeOpen(false);
      setInboxOpen(false);
      setTodoOpen(false);
      hoverPreviewRef.current?.openPinned(agentId);
    }, []);

    const openWorkspace = useCallback((workspaceId: string) => navigation?.openWorkspace({ workspaceId, serverId: host.id }), [navigation, host.id]);
    const openUrl = useCallback((url: string) => void openExternalUrl(url).catch(() => toast.error(L("Unable to open link", "无法打开链接"))), [toast, L]);

    const handleRespondPermission: PermissionRespondHandler = useCallback(
      async ({ agentId, requestId, behavior, selectedActionId }) => {
        try {
          const res = await respondPermission({ projectId, agentId, requestId, behavior, selectedActionId });
          toast.show(res.message ?? (res.ok ? L("Permission request handled", "已处理权限请求") : L("Failed to handle request", "处理失败")), {
            variant: res.ok ? "success" : "warning",
          });
          refresh();
          refreshOrchestration();
        } catch (e) {
          toast.error(L(`Permission response failed: ${e instanceof Error ? e.message : String(e)}`, `权限处理失败：${e instanceof Error ? e.message : String(e)}`));
        }
      },
      [projectId, respondPermission, toast, refresh, refreshOrchestration, L],
    );

    const onStartMaster = useCallback(() => {
      setMasterBusy(true);
      setMasterError(null);
      startMaster({ projectId })
        .then((m) => {
          setMaster(m);
          setMasterBusy(false);
          refresh();
          if (m.agentId) openAgentDrawer(m.agentId);
        })
        .catch((e: unknown) => {
          setMasterBusy(false);
          setMasterError(L(`Failed to start: ${e instanceof Error ? e.message : String(e)}`, `启动失败：${e instanceof Error ? e.message : String(e)}`));
        });
    }, [projectId, startMaster, openAgentDrawer, refresh, L]);

    const onMasterOrganize = useCallback(() => {
      setMasterBusy(true);
      organizeMaster({ projectId, mode: "tidy_topics" })
        .then((res) => {
          setMasterBusy(false);
          toast.show(res.message, { variant: res.accepted ? "success" : "info" });
          refreshOrchestration();
        })
        .catch((e: unknown) => {
          setMasterBusy(false);
          toast.error(L(`Organize failed: ${e instanceof Error ? e.message : String(e)}`, `整理失败：${e instanceof Error ? e.message : String(e)}`));
        });
    }, [projectId, organizeMaster, toast, refreshOrchestration, L]);

    const onMasterRealign = useCallback(() => {
      setMasterBusy(true);
      organizeMaster({ projectId, mode: "realign" })
        .then((res) => {
          setMasterBusy(false);
          toast.show(res.message, { variant: res.accepted ? "success" : "info" });
          refreshOrchestration();
        })
        .catch((e: unknown) => {
          setMasterBusy(false);
          toast.error(L(`Realign failed: ${e instanceof Error ? e.message : String(e)}`, `纠偏推送失败：${e instanceof Error ? e.message : String(e)}`));
        });
    }, [projectId, organizeMaster, toast, refreshOrchestration, L]);

    const onRunSidecar = useCallback(() => {
      setSidecarBusy(true);
      runSidecarNow({ projectId })
        .then((res) => {
          setSidecarBusy(false);
          toast.show(res.summary, { variant: res.accepted ? "success" : "info" });
          refreshOrchestration();
        })
        .catch((e: unknown) => {
          setSidecarBusy(false);
          toast.error(L(`Patrol failed: ${e instanceof Error ? e.message : String(e)}`, `巡检失败：${e instanceof Error ? e.message : String(e)}`));
        });
    }, [projectId, runSidecarNow, toast, refreshOrchestration, L]);

    // ---------- Freeform Connectors ----------

    const finishConnect = useCallback(
      (target: ConnectorEndpoint) => {
        if (!connectingFrom) return;
        const from = connectingFrom.endpoint;
        setConnectingFrom(null);
        if (from.type === target.type && from.id === target.id) return;
        update((b) => {
          const existing = b.connectors ?? [];
          const dup = existing.some(
            (x) =>
              (x.from.type === from.type && x.from.id === from.id && x.to.type === target.type && x.to.id === target.id) ||
              (x.from.type === target.type && x.from.id === target.id && x.to.type === from.type && x.to.id === from.id),
          );
          if (dup) return b;
          const next: Connector = { id: newId("ln"), from, to: target, kind: "custom", label: null };
          return { ...b, connectors: [...existing, next] };
        }, L("Add connector", "添加连线"));
      },
      [connectingFrom, update, L],
    );

    const deleteConnector = useCallback(
      (connectorId: string) => {
        update((b) => ({ ...b, connectors: (b.connectors ?? []).filter((x) => x.id !== connectorId) }), L("Delete connector", "删除连线"));
        setSelectedConnectorId((cur) => (cur === connectorId ? null : cur));
      },
      [update, L],
    );

    // ---------- Marquee Multi-Select & Batch Operations ----------

    const onMarqueeSelect = useCallback((worldRect: Rect) => {
      const current = layoutRef.current;
      if (!current) return;
      const cardsHit = current.cards.filter((cl) => rectsIntersect(worldRect, cl.rect)).map((cl) => cl.card.id);
      const regionsHit = current.regions
        .filter((r) => !r.workspace.archived && rectsIntersect(worldRect, r.rect))
        .map((r) => r.workspace.id);
      setSelectedCardId(cardsHit.length === 1 && regionsHit.length === 0 ? cardsHit[0] : null);
      setSelectedRegionId(regionsHit.length === 1 && cardsHit.length === 0 ? regionsHit[0] : null);
      setSelectedConnectorId(null);
      setMultiCards(cardsHit.length + regionsHit.length >= 2 ? cardsHit : []);
      setMultiRegions(cardsHit.length + regionsHit.length >= 2 ? regionsHit : []);
    }, []);

    const batchRecolorCards = useCallback(
      (color: CardColor) => {
        const picked = new Set(multiCards);
        if (!picked.size) return;
        const now = new Date().toISOString();
        update(
          (b) => ({ ...b, cards: b.cards.map((x) => (picked.has(x.id) ? { ...x, color, updatedAt: now } : x)) }),
          L(`Recolor ${picked.size} card${picked.size === 1 ? "" : "s"}`, `批量更改 ${picked.size} 张卡片颜色`),
        );
      },
      [multiCards, update, L],
    );

    const batchDeleteCards = useCallback(() => {
      const picked = new Set(multiCards);
      if (!picked.size) return;
      const lockedSet = new Set((board?.cards ?? []).filter((x) => picked.has(x.id) && x.locked).map((x) => x.id));
      const removable = new Set([...picked].filter((id) => !lockedSet.has(id)));
      if (!removable.size) {
        toast.show(L("Selected cards are locked — unlock them before deleting", "所选卡片均已锁定，请先解锁后再删除"), { variant: "info" });
        return;
      }
      update(
        (b) => ({
          ...b,
          cards: b.cards.filter((x) => !removable.has(x.id)),
          connectors: b.connectors?.filter(
            (ln) => !(ln.from.type === "card" && removable.has(ln.from.id)) && !(ln.to.type === "card" && removable.has(ln.to.id)),
          ),
        }),
        L(`Delete ${removable.size} card${removable.size === 1 ? "" : "s"}`, `批量删除 ${removable.size} 张卡片`),
      );
      if (lockedSet.size > 0) {
        toast.show(
          L(`Kept ${lockedSet.size} locked card${lockedSet.size === 1 ? "" : "s"}`, `已跳过 ${lockedSet.size} 张锁定卡片`),
          { variant: "info" },
        );
      }
      setMultiCards([]);
    }, [multiCards, board, update, toast, L]);

    const alignSelected = useCallback(
      (mode: "left" | "top" | "stack") => {
        const current = layoutRef.current;
        if (!current) return;
        const cardSet = new Set(multiCards);
        const regionSet = new Set(multiRegions);
        const freeCards = current.cards.filter((cl) => cardSet.has(cl.card.id) && !cl.card.workspaceId && !cl.card.locked);
        const regs = current.regions.filter((r) => regionSet.has(r.workspace.id) && !r.locked);
        const allRects = [...freeCards.map((x) => x.rect), ...regs.map((x) => x.rect)];
        if (allRects.length < 2) return;
        const minX = Math.min(...allRects.map((r) => r.x));
        const minY = Math.min(...allRects.map((r) => r.y));
        const now = new Date().toISOString();

        update((b) => {
          const nextRegions = { ...b.regions };
          const nextCards = b.cards.map((x) => ({ ...x }));
          if (mode === "left") {
            for (const cl of freeCards) {
              const target = nextCards.find((x) => x.id === cl.card.id);
              if (target) {
                target.pos = clampWorldPoint({ x: minX, y: cl.rect.y });
                target.updatedAt = now;
              }
            }
            for (const r of regs) {
              nextRegions[r.workspace.id] = { ...(b.regions[r.workspace.id] ?? {}), pos: clampWorldPoint({ x: minX, y: r.rect.y }), collapsed: b.regions[r.workspace.id]?.collapsed ?? false };
            }
          } else if (mode === "top") {
            for (const cl of freeCards) {
              const target = nextCards.find((x) => x.id === cl.card.id);
              if (target) {
                target.pos = clampWorldPoint({ x: cl.rect.x, y: minY });
                target.updatedAt = now;
              }
            }
            for (const r of regs) {
              nextRegions[r.workspace.id] = { ...(b.regions[r.workspace.id] ?? {}), pos: clampWorldPoint({ x: r.rect.x, y: minY }), collapsed: b.regions[r.workspace.id]?.collapsed ?? false };
            }
          } else {
            const ordered = [
              ...freeCards.map((cl) => ({ kind: "card" as const, id: cl.card.id, rect: cl.rect })),
              ...regs.map((r) => ({ kind: "region" as const, id: r.workspace.id, rect: r.rect })),
            ].sort((a, b2) => a.rect.y - b2.rect.y);
            let cursorY = minY;
            for (const item of ordered) {
              if (item.kind === "card") {
                const target = nextCards.find((x) => x.id === item.id);
                if (target) {
                  target.pos = clampWorldPoint({ x: minX, y: cursorY });
                  target.updatedAt = now;
                }
              } else {
                nextRegions[item.id] = { ...(b.regions[item.id] ?? {}), pos: clampWorldPoint({ x: minX, y: cursorY }), collapsed: b.regions[item.id]?.collapsed ?? false };
              }
              cursorY += item.rect.h + 20;
            }
          }
          return { ...b, regions: nextRegions, cards: nextCards };
        }, mode === "left" ? L("Align left", "左对齐元素") : mode === "top" ? L("Align top", "顶对齐元素") : L("Stack vertically", "纵排整理元素"));
      },
      [multiCards, multiRegions, update, L],
    );

    const groupSelectedRegions = useCallback(() => {
      if (!multiRegions.length) return;
      setDialog({
        kind: "section",
        sectionId: null,
        title: "",
        color: "blue",
        workspaceIds: [...multiRegions],
        pos: null,
        locked: false,
      });
      setMultiCards([]);
      setMultiRegions([]);
    }, [multiRegions]);

    // ---------- Drag & drop ----------

    const onCardDragMove = useCallback((cardId: string, delta: Point) => {
      const current = layoutRef.current;
      if (!current) return;
      const placed = current.cards.find((x) => x.card.id === cardId);
      if (!placed) return;
      const center: Point = {
        x: placed.rect.x + delta.x + placed.rect.w / 2,
        y: placed.rect.y + delta.y + placed.rect.h / 2,
      };
      const targetWsId = regionAt(current, center)?.workspace.id ?? null;
      const sourceWsId = placed.card.workspaceId;
      setCardDragTarget((cur) =>
        cur && cur.cardId === cardId && cur.sourceWsId === sourceWsId && cur.targetWsId === targetWsId
          ? cur
          : { cardId, sourceWsId, targetWsId },
      );
    }, []);

    const onCardDragEnd = useCallback((cardId: string) => {
      setCardDragTarget((cur) => (cur?.cardId === cardId ? null : cur));
    }, []);

    const onAgentDragChange = useCallback((agentId: string, dragging: boolean) => {
      setDraggingAgentId((cur) => (dragging ? agentId : cur === agentId ? null : cur));
    }, []);

    const onDropAgent = useCallback(
      (workspaceId: string, agentId: string, delta: Point) => {
        setDraggingAgentId((cur) => (cur === agentId ? null : cur));
        const current = layoutRef.current;
        if (!current) return;
        const region = current.regions.find((r) => r.workspace.id === workspaceId);
        if (!region) return;
        const moved = computeSubtreeMovePositions(region, agentId, delta);
        const count = Object.keys(moved).length;
        if (count === 0) return;
        update(
          (b) => ({
            ...b,
            agentPos: { ...(b.agentPos ?? {}), ...moved },
          }),
          count > 1 ? L("Move session group", "移动会话树") : L("Move session card", "移动会话卡片"),
        );
      },
      [update, L],
    );

    const resetWorkspaceAgents = useCallback(
      (workspaceId: string) => {
        const current = layoutRef.current;
        const ids = new Set<string>();
        const reg = current?.regions.find((r) => r.workspace.id === workspaceId);
        if (reg) for (const n of reg.nodes) ids.add(n.agent.id);
        if (snapshot) {
          for (const a of snapshot.agents) {
            if (a.workspaceId === workspaceId) ids.add(a.id);
          }
        }
        if (ids.size === 0) return;
        update((b) => {
          if (!b.agentPos) return b;
          const nextPos = { ...b.agentPos };
          let removed = false;
          for (const id of ids) {
            if (id in nextPos) {
              delete nextPos[id];
              removed = true;
            }
          }
          if (!removed) return b;
          return { ...b, agentPos: nextPos };
        }, L("Auto-arrange workspace sessions", "恢复工作区 session 自动排版"));
      },
      [snapshot, update, L],
    );

    const onDrop = useCallback(
      (key: string, delta: Point) => {
        const current = layoutRef.current;
        if (!current) return;
        if (key === "ctrl") {
          update((b) => ({ ...b, ctrlPos: clampWorldPoint({ x: current.ctrl.x + delta.x, y: current.ctrl.y + delta.y }) }), L("Move control zone", "移动控制区"));
          return;
        }
        if (key.startsWith("sec:")) {
          const secId = key.slice(4);
          const sec = current.sections.find((s) => s.section.id === secId);
          if (!sec || sec.section.locked) return;
          const pos = clampWorldPoint({ x: sec.rect.x + delta.x, y: sec.rect.y + delta.y });
          update(
            (b) => ({ ...b, sections: (b.sections ?? []).map((s) => (s.id === secId ? { ...s, pos, autoPinned: false } : s)) }),
            L(`Move section "${sec.section.title}"`, `移动分区「${sec.section.title}」`),
          );
          return;
        }
        if (key.startsWith("ws:")) {
          const region = current.regions.find((r) => r.key === key);
          if (!region || region.locked) return;
          const id = region.workspace.id;
          const pos = clampWorldPoint({ x: region.rect.x + delta.x, y: region.rect.y + delta.y });
          update(
            (b) => ({ ...b, regions: { ...b.regions, [id]: { ...(b.regions[id] ?? {}), pos, autoPinned: false, collapsed: b.regions[id]?.collapsed ?? false } } }),
            L(`Move "${region.workspace.name}"`, `移动「${region.workspace.name}」`),
          );
          return;
        }
        if (key.startsWith("card:")) {
          const placed = current.cards.find((x) => `card:${x.card.id}` === key);
          if (!placed || placed.card.locked) return;
          const world = { x: placed.rect.x + delta.x, y: placed.rect.y + delta.y };
          const target = placeCard(current, world, placed.card.kind, { w: placed.rect.w, h: placed.rect.h });
          // Dragging within the same workspace pins custom lane coords; dropping from outside joins the clean bottom grid.
          const pinnedPos =
            target.workspaceId === null
              ? undefined
              : placed.card.workspaceId === target.workspaceId
                ? true
                : false;
          update(
            (b) => ({
              ...b,
              cards: b.cards.map((x) =>
                x.id === placed.card.id
                  ? { ...x, ...target, pinnedPos, updatedAt: new Date().toISOString() }
                  : x,
              ),
            }),
            L("Move card", "移动卡片"),
          );
        }
      },
      [update, L],
    );

    // Draft new card dialog (no ghost card saved if user cancels!).
    const openNewCard = useCallback((cardKind: CardKind, target: { workspaceId: string | null; pos: Point }) => {
      setDialog({
        kind: "card",
        cardId: null,
        cardKind,
        title: "",
        text: "",
        url: "",
        filePath: "",
        imageId: null,
        imageWidth: null,
        imageHeight: null,
        uploadingImage: false,
        color: cardKind === "note" ? "amber" : "default",
        done: false,
        locked: false,
        target,
      });
    }, []);

    // Drag-and-drop / paste external images directly onto the canvas.
    const placeDroppedImages = useCallback(
      (rawFiles: readonly unknown[], worldPos: Point) => {
        if (!projectId) return;
        void (async () => {
          const { images, skipped, tooLarge } = await prepareWebImageFiles(rawFiles);
          if (tooLarge > 0) {
            toast.show(
              L(
                `${tooLarge} image${tooLarge === 1 ? "" : "s"} exceeded the 8 MB limit`,
                `有 ${tooLarge} 张图片超过 8 MB 大小限制，已跳过`,
              ),
              { variant: "warning" },
            );
          }
          if (images.length === 0) {
            if (tooLarge === 0) {
              toast.show(
                L("Please drop image files (PNG, JPG, WebP, GIF, AVIF)", "请拖入图片文件（支持 PNG / JPG / WebP / GIF / AVIF）"),
                { variant: "info" },
              );
            }
            return;
          }

          const uploaded = await Promise.allSettled(
            images.map(async (img) => {
              const res = await uploadImage({
                projectId,
                mimeType: img.mimeType,
                dataBase64: img.dataBase64,
              });
              primeImageCache(projectId, res.imageId, img.dataUri);
              return { img, imageId: res.imageId };
            }),
          );

          const ok: { img: (typeof images)[number]; imageId: string }[] = [];
          let failed = 0;
          for (const item of uploaded) {
            if (item.status === "fulfilled") ok.push(item.value);
            else failed++;
          }
          if (ok.length === 0) {
            toast.error(L("Failed to save image onto canvas", "保存图片到画布失败"));
            return;
          }

          const current = layoutRef.current;
          const now = new Date().toISOString();
          const created: Card[] = [];

          // Center the first image at drop point; arrange multiple dropped images neatly without overlapping.
          const firstSize = computeImageCardSize(ok[0].img.width, ok[0].img.height);
          const firstTopLeft = { x: worldPos.x - firstSize.w / 2, y: worldPos.y - firstSize.h / 2 };
          const firstTarget = current ? placeCard(current, firstTopLeft, "image", firstSize) : { workspaceId: null, pos: clampWorldPoint(firstTopLeft) };

          let cursorX = firstTarget.pos.x;
          let cursorY = firstTarget.pos.y;
          for (let i = 0; i < ok.length; i++) {
            const { img, imageId } = ok[i];
            const size = computeImageCardSize(img.width, img.height);
            const pos =
              i === 0
                ? firstTarget.pos
                : firstTarget.workspaceId
                  ? clampLanePoint({ x: cursorX, y: cursorY })
                  : clampWorldPoint({ x: cursorX, y: cursorY });
            created.push({
              id: newId("c"),
              kind: "image",
              title: img.name || null,
              text: "",
              url: null,
              filePath: null,
              imageId,
              imageWidth: img.width,
              imageHeight: img.height,
              size,
              color: "default",
              done: false,
              workspaceId: firstTarget.workspaceId,
              agentId: null,
              pos,
              createdBy: "user",
              source: "user",
              createdAt: now,
              updatedAt: now,
            });
            if (firstTarget.workspaceId) {
              cursorY = pos.y + size.h + 16;
            } else {
              cursorX = pos.x + size.w + 20;
            }
          }

          update(
            (b) => ({ ...b, cards: [...b.cards, ...created] }),
            created.length === 1
              ? L("Add image", "添加图片")
              : L(`Add ${created.length} images`, `添加 ${created.length} 张图片`),
          );
          setSelectedCardId(created[0].id);
          setSelectedRegionId(null);
          setSelectedConnectorId(null);
          setMultiCards([]);
          setMultiRegions([]);

          const extraWarn = skipped + failed > 0 ? L(` (${skipped + failed} skipped)`, `（跳过 ${skipped + failed} 项）`) : "";
          toast.show(
            created.length === 1
              ? L(`Placed image on canvas${extraWarn}`, `已将图片放置到画布${extraWarn}`)
              : L(`Placed ${created.length} images on canvas${extraWarn}`, `已将 ${created.length} 张图片放置到画布${extraWarn}`),
            { variant: "success" },
          );
        })().catch((e: unknown) => {
          toast.error(L(`Image upload failed: ${e instanceof Error ? e.message : String(e)}`, `图片上传失败：${e instanceof Error ? e.message : String(e)}`));
        });
      },
      [projectId, uploadImage, update, toast, L],
    );

    // Allow pasting clipboard screenshots (Ctrl/Cmd+V) directly onto the canvas.
    const canCanvasImageDrop =
      viewMode === "canvas" &&
      !hostLayout.compact &&
      dialog.kind === "none" &&
      !settingsOpen &&
      !wizardOpen &&
      !searchOpen &&
      !lightboxCardId;

    useEffect(() => {
      if (!canCanvasImageDrop) return;
      return attachWebImagePaste((files) => {
        const world = viewport.current?.centerWorld() ?? (layoutRef.current ? freeSpot(layoutRef.current) : { x: 80, y: 320 });
        placeDroppedImages(files, world);
      });
    }, [canCanvasImageDrop, placeDroppedImages]);

    const pickDialogImage = useCallback(() => {
      if (!projectId) return;
      void (async () => {
        const files = await pickWebImageFiles({ multiple: false });
        if (!files.length) return;
        setDialog((cur) => (cur.kind === "card" ? { ...cur, uploadingImage: true } : cur));
        try {
          const { images, tooLarge } = await prepareWebImageFiles(files);
          if (tooLarge > 0) {
            toast.show(L("Image exceeds the 8 MB limit", "图片超过 8 MB 大小限制"), { variant: "warning" });
            setDialog((cur) => (cur.kind === "card" ? { ...cur, uploadingImage: false } : cur));
            return;
          }
          const picked = images[0];
          if (!picked) {
            toast.show(L("Please select an image file (PNG, JPG, WebP, GIF, AVIF)", "请选择图片文件（PNG / JPG / WebP / GIF / AVIF）"), { variant: "info" });
            setDialog((cur) => (cur.kind === "card" ? { ...cur, uploadingImage: false } : cur));
            return;
          }
          const res = await uploadImage({
            projectId,
            mimeType: picked.mimeType,
            dataBase64: picked.dataBase64,
          });
          primeImageCache(projectId, res.imageId, picked.dataUri);
          setDialog((cur) =>
            cur.kind === "card"
              ? {
                  ...cur,
                  cardKind: "image",
                  imageId: res.imageId,
                  imageWidth: picked.width,
                  imageHeight: picked.height,
                  url: "",
                  title: cur.title || picked.name,
                  uploadingImage: false,
                }
              : cur,
          );
        } catch (e: unknown) {
          toast.error(L(`Image upload failed: ${e instanceof Error ? e.message : String(e)}`, `图片上传失败：${e instanceof Error ? e.message : String(e)}`));
          setDialog((cur) => (cur.kind === "card" ? { ...cur, uploadingImage: false } : cur));
        }
      })();
    }, [projectId, uploadImage, toast, L]);

    const spawnFromDock = useCallback(
      (kind: DockItemKind, world: Point) => {
        const current = layoutRef.current;
        if (!current) return;
        setOrganizeOpen(false);
        setInboxOpen(false);
        if (kind === "workspace") {
          setDialog({ kind: "workspace", title: "", pos: clampWorldPoint({ x: world.x - 180, y: world.y - 24 }), busy: false });
          return;
        }
        if (kind === "section") {
          setDialog({ kind: "section", sectionId: null, title: "", color: "blue", workspaceIds: [], pos: clampWorldPoint({ x: world.x - 210, y: world.y - 40 }), locked: false });
          return;
        }
        const size = CARD_SIZE[kind] ?? CARD_SIZE.note;
        const target = placeCard(current, { x: world.x - size.w / 2, y: world.y - 20 }, kind);
        openNewCard(kind, target);
      },
      [openNewCard],
    );

    const onDockDrop = useCallback(
      (kind: DockItemKind, pageX: number, pageY: number) => {
        const world = viewport.current?.pageToWorld(pageX, pageY);
        if (!world) return;
        spawnFromDock(kind, world);
      },
      [spawnFromDock],
    );

    const onDockTap = useCallback(
      (kind: DockItemKind) => {
        const world = viewport.current?.centerWorld() ?? (layoutRef.current ? freeSpot(layoutRef.current) : { x: 40, y: 320 });
        spawnFromDock(kind, world);
      },
      [spawnFromDock],
    );

    // Card quick actions
    const editCard = useCallback(
      (cardId: string) => {
        const card = board?.cards.find((x) => x.id === cardId);
        if (!card) return;
        setDialog({
          kind: "card",
          cardId: card.id,
          cardKind: card.kind,
          title: card.title ?? "",
          text: card.text,
          url: card.url ?? "",
          filePath: card.filePath ?? "",
          imageId: card.imageId ?? null,
          imageWidth: card.imageWidth ?? null,
          imageHeight: card.imageHeight ?? null,
          uploadingImage: false,
          color: card.color ?? (card.kind === "note" ? "amber" : "default"),
          done: card.done,
          locked: Boolean(card.locked),
          target: { workspaceId: card.workspaceId, pos: card.pos },
        });
      },
      [board],
    );

    const inlineSaveCard = useCallback(
      (cardId: string, text: string) =>
        update(
          (b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId ? { ...x, text, updatedAt: new Date().toISOString() } : x)) }),
          L("Edit card content", "编辑卡片内容"),
        ),
      [update, L],
    );

    const resizeCard = useCallback(
      (cardId: string, size: { w: number; h: number }) =>
        update(
          (b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId && !x.locked ? { ...x, size, updatedAt: new Date().toISOString() } : x)) }),
          L("Resize card", "调整卡片大小"),
        ),
      [update, L],
    );

    const resetCardSize = useCallback(
      (cardId: string) =>
        update(
          (b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId && !x.locked ? { ...x, size: null, updatedAt: new Date().toISOString() } : x)) }),
          L("Reset card size", "恢复卡片默认大小"),
        ),
      [update, L],
    );

    const toggleDone = useCallback(
      (cardId: string) =>
        update(
          (b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId ? { ...x, done: !x.done, updatedAt: new Date().toISOString() } : x)) }),
          L("Toggle todo", "勾选待办"),
        ),
      [update, L],
    );

    const toggleLockCard = useCallback(
      (cardId: string) => {
        const cur = board?.cards.find((x) => x.id === cardId);
        const nextLocked = !cur?.locked;
        update(
          (b) => ({
            ...b,
            cards: b.cards.map((x) => (x.id === cardId ? { ...x, locked: nextLocked, updatedAt: new Date().toISOString() } : x)),
          }),
          nextLocked ? L("Lock card", "锁定卡片") : L("Unlock card", "解锁卡片"),
        );
      },
      [board, update, L],
    );

    const recolorCard = useCallback(
      (cardId: string, color: CardColor) =>
        update(
          (b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId ? { ...x, color, updatedAt: new Date().toISOString() } : x)) }),
          L("Recolor card", "更改卡片颜色"),
        ),
      [update, L],
    );

    const duplicateCard = useCallback(
      (cardId: string) => {
        const card = board?.cards.find((x) => x.id === cardId);
        if (!card) return;
        const now = new Date().toISOString();
        const copy: Card = {
          ...card,
          id: newId("c"),
          locked: false,
          pos: { x: card.pos.x + 24, y: card.pos.y + 24 },
          createdBy: "user",
          source: "user",
          createdAt: now,
          updatedAt: now,
        };
        update((b) => ({ ...b, cards: [...b.cards, copy] }), L("Duplicate card", "复制卡片"));
        setSelectedCardId(copy.id);
      },
      [board, update, L],
    );

    const detachCard = useCallback(
      (cardId: string) => {
        const current = layoutRef.current;
        const placed = current?.cards.find((x) => x.card.id === cardId);
        if (placed?.card.locked) return;
        const worldPos = current && placed ? detachedCardWorldPos(current, placed) : { x: 20, y: 320 };
        update(
          (b) => ({
            ...b,
            cards: b.cards.map((x) =>
              x.id === cardId ? { ...x, workspaceId: null, pinnedPos: undefined, pos: worldPos, updatedAt: new Date().toISOString() } : x,
            ),
          }),
          L("Detach from workspace", "移出工作区"),
        );
      },
      [update, L],
    );

    const deleteCard = useCallback(
      (cardId: string) => {
        update(
          (b) => ({
            ...b,
            cards: b.cards.filter((x) => x.id !== cardId),
            connectors: b.connectors?.filter(
              (ln) => !(ln.from.type === "card" && ln.from.id === cardId) && !(ln.to.type === "card" && ln.to.id === cardId),
            ),
          }),
          L("Delete card", "删除卡片"),
        );
        setSelectedCardId((cur) => (cur === cardId ? null : cur));
      },
      [update, L],
    );

    // Region & Section actions
    const toggleRegion = useCallback(
      (id: string) =>
        update((b) => ({
          ...b,
          regions: {
            ...b.regions,
            [id]: { ...(b.regions[id] ?? {}), pos: b.regions[id]?.pos ?? null, collapsed: !b.regions[id]?.collapsed },
          },
        })),
      [update],
    );

    const toggleLockRegion = useCallback(
      (id: string) => {
        const curState = board?.regions[id];
        const nextLocked = !curState?.locked;
        const placed = layoutRef.current?.regions.find((r) => r.workspace.id === id);
        update(
          (b) => {
            const prev = b.regions[id] ?? { pos: null, collapsed: false };
            const snapshotting = nextLocked && !prev.pos && Boolean(placed);
            const pos = nextLocked
              ? (prev.pos ?? (placed ? clampWorldPoint({ x: placed.rect.x, y: placed.rect.y }) : null))
              : prev.autoPinned
                ? null
                : prev.pos;
            return {
              ...b,
              regions: {
                ...b.regions,
                [id]: { ...prev, pos, locked: nextLocked, autoPinned: nextLocked ? snapshotting || prev.autoPinned : false },
              },
            };
          },
          nextLocked ? L("Lock workspace", "锁定工作区") : L("Unlock workspace", "解锁工作区"),
        );
      },
      [board, update, L],
    );

    const unpinRegion = useCallback(
      (id: string) =>
        update(
          (b) => {
            if (b.regions[id]?.locked) return b;
            return {
              ...b,
              regions: { ...b.regions, [id]: { ...(b.regions[id] ?? {}), pos: null, autoPinned: false, collapsed: b.regions[id]?.collapsed ?? false } },
            };
          },
          L("Unpin workspace", "取消固定工作区"),
        ),
      [update, L],
    );

    const resizeRegion = useCallback(
      (id: string, size: { w: number; h: number } | null) =>
        update(
          (b) => {
            if (b.regions[id]?.locked) return b;
            const prev = b.regions[id] ?? { pos: null, collapsed: false };
            return {
              ...b,
              regions: {
                ...b.regions,
                [id]: { ...prev, size },
              },
            };
          },
          size ? L("Resize workspace", "调整工作区大小") : L("Reset workspace size", "恢复工作区自动尺寸"),
        ),
      [update, L],
    );

    const tidyWorkspaceCards = useCallback(
      (workspaceId: string) => {
        if (!board) return;
        const inWs = board.cards.filter((c) => c.workspaceId === workspaceId);
        if (inWs.length === 0) return;
        const unlockedCount = inWs.filter((c) => !c.locked).length;
        if (unlockedCount === 0) {
          toast.show(L("All cards in this workspace are locked", "本工作区的卡片均已锁定"), { variant: "info" });
          return;
        }
        const moves = arrangeWorkspaceCardPositions(board.cards, workspaceId);
        const movedCount = Object.keys(moves).length;
        if (movedCount === 0) {
          toast.show(L("Workspace cards are already neatly arranged", "本工作区卡片列已经很整齐"), { variant: "info" });
          return;
        }
        const now = new Date().toISOString();
        update(
          (b) => ({
            ...b,
            cards: b.cards.map((c) => (moves[c.id] ? { ...c, pos: moves[c.id], pinnedPos: false, updatedAt: now } : c)),
          }),
          L("Arrange workspace cards", "整理本工作区卡片列"),
        );
      },
      [board, update, toast, L],
    );

    const toggleSection = useCallback(
      (sectionId: string) =>
        update((b) => ({
          ...b,
          sections: (b.sections ?? []).map((s) => (s.id === sectionId ? { ...s, collapsed: !s.collapsed } : s)),
        })),
      [update],
    );

    const toggleLockSection = useCallback(
      (sectionId: string) => {
        const cur = board?.sections?.find((s) => s.id === sectionId);
        if (!cur) return;
        const nextLocked = !cur.locked;
        const placed = layoutRef.current?.sections.find((s) => s.section.id === sectionId);
        update(
          (b) => ({
            ...b,
            sections: (b.sections ?? []).map((s) => {
              if (s.id !== sectionId) return s;
              const snapshotting = nextLocked && !s.pos && Boolean(placed);
              const pos = nextLocked
                ? (s.pos ?? (placed ? clampWorldPoint({ x: placed.rect.x, y: placed.rect.y }) : null))
                : s.autoPinned
                  ? null
                  : s.pos;
              return { ...s, pos, locked: nextLocked, autoPinned: nextLocked ? snapshotting || s.autoPinned : false };
            }),
          }),
          nextLocked ? L("Lock section", "锁定分区") : L("Unlock section", "解锁分区"),
        );
      },
      [board, update, L],
    );

    const editSection = useCallback(
      (sectionId: string) => {
        const sec = board?.sections?.find((s) => s.id === sectionId);
        if (!sec) return;
        setDialog({
          kind: "section",
          sectionId: sec.id,
          title: sec.title,
          color: sec.color ?? "blue",
          workspaceIds: sec.workspaceIds,
          pos: sec.pos ?? null,
          locked: Boolean(sec.locked),
        });
      },
      [board],
    );

    const openQuickAddInWorkspace = useCallback(
      (workspaceId: string | null) => {
        if (!board || !layoutRef.current) return;
        const pos = workspaceId ? nextSlotInRegion(board, workspaceId) : freeSpot(layoutRef.current);
        openNewCard(workspaceId ? "todo" : "note", { workspaceId, pos });
      },
      [board, openNewCard],
    );

    const openDispatch = useCallback((workspaceId?: string) => {
      setDialog({
        kind: "dispatch",
        workspaceId: workspaceId ?? null,
        newWorkspaceTitle: "",
        title: "",
        task: "",
        viaMaster: true,
        busy: false,
      });
    }, []);

    const focusRectOnCanvas = useCallback((rect: Rect, selectCard?: string) => {
      setViewMode("canvas");
      setFocusWsId(null);
      if (selectCard) {
        setSelectedCardId(selectCard);
        setSelectedRegionId(null);
        setSelectedConnectorId(null);
      }
      setTimeout(() => viewport.current?.focusRect(rect), 40);
    }, []);

    const locateCardOnCanvas = useCallback(
      (cardId: string) => {
        const current = layoutRef.current;
        if (!current || !board || !snapshot) return;
        const direct = current.cards.find((c) => c.card.id === cardId);
        if (direct) {
          focusRectOnCanvas(direct.rect, cardId);
          return;
        }
        const card = board.cards.find((c) => c.id === cardId);
        if (!card) return;
        if (card.workspaceId) {
          const ws = snapshot.workspaces.find((w) => w.id === card.workspaceId);
          const wsId = card.workspaceId;
          const regionState = board.regions[wsId];
          const needsUncollapse = Boolean(regionState?.collapsed) || (board.collapseDone && ws?.status === "done");
          const needsArchiveOpen = Boolean(ws?.archived && !board.showArchived);
          if (needsUncollapse || needsArchiveOpen) {
            const nextBoard: Board = {
              ...board,
              showArchived: needsArchiveOpen ? true : board.showArchived,
              collapseDone: board.collapseDone && ws?.status === "done" ? false : board.collapseDone,
              regions: {
                ...board.regions,
                [wsId]: { ...(regionState ?? {}), pos: regionState?.pos ?? null, collapsed: false },
              },
            };
            update(() => nextBoard, L("Expand workspace to locate todo", "展开工作区以定位待办"));
            const nextLayout = computeLayout(nextBoard, snapshot, { expandedArchivedWs });
            const revealed = nextLayout.cards.find((c) => c.card.id === cardId);
            if (revealed) {
              focusRectOnCanvas(revealed.rect, cardId);
              return;
            }
          }
          const reg = current.regions.find((r) => r.workspace.id === wsId);
          if (reg) {
            focusRectOnCanvas(reg.rect, cardId);
            return;
          }
          toast.show(L("This todo's workspace is not currently on the canvas", "该待办所属工作区当前未加入画布"), { variant: "info" });
        }
      },
      [board, snapshot, expandedArchivedWs, focusRectOnCanvas, update, toast, L],
    );

    const toggleNoteTaskDone = useCallback(
      (cardId: string, lineIndex: number) => {
        const now = new Date().toISOString();
        update(
          (b) => ({
            ...b,
            cards: b.cards.map((c) =>
              c.id === cardId ? { ...c, text: toggleMarkdownTaskLine(c.text, lineIndex), updatedAt: now } : c,
            ),
          }),
          L("Toggle note task", "切换便签任务"),
        );
      },
      [update, L],
    );

    const jumpToNeeds = useCallback(() => {
      const current = layoutRef.current;
      if (!current) return;
      const target = current.regions.find((r) => !r.workspace.archived && (r.workspace.status === "needs_input" || r.workspace.status === "failed"));
      if (target) focusRectOnCanvas(target.rect);
    }, [focusRectOnCanvas]);

    const tidyAll = useCallback(
      () =>
        update(
          (b) => ({
            ...b,
            regions: Object.fromEntries(Object.entries(b.regions).map(([id, r]) => [id, r.locked ? r : { ...r, pos: null }])),
            agentPos: {},
            sections: b.sections?.map((s) => (s.locked ? s : { ...s, pos: null })),
          }),
          L("Tidy all", "整理全部"),
        ),
      [update, L],
    );

    // Desktop keyboard shortcuts (isolated in client/web.ts).
    useEffect(() => {
      return attachCanvasHotkeys({
        onUndo: () => {
          if (state.undoLabel) undo();
        },
        onZoomIn: () => viewport.current?.zoomBy(1.2),
        onZoomOut: () => viewport.current?.zoomBy(1 / 1.2),
        onFit: () => layoutRef.current && viewport.current?.fit(layoutRef.current.bounds),
        onResetZoom: () => viewport.current?.zoomTo(1),
        onSearch: () => setSearchOpen(true),
        onToggleOutline: () => setViewMode((m) => (m === "canvas" ? "outline" : "canvas")),
        onDelete: () => {
          if (dialog.kind !== "none") return;
          if (selectedConnectorId) deleteConnector(selectedConnectorId);
          else if (multiCards.length > 0) batchDeleteCards();
          else if (selectedCardId) {
            const target = board?.cards.find((x) => x.id === selectedCardId);
            if (target?.locked) {
              toast.show(L("Card is locked — click the lock button to unlock it first", "卡片已锁定，请先点击右上角小锁解锁后再删除"), { variant: "info" });
              return;
            }
            deleteCard(selectedCardId);
          }
        },
        onEscape: () => {
          clearAllSelections();
          setOrganizeOpen(false);
          setSettingsMenuOpen(false);
          setContextMenu(null);
          setInboxOpen(false);
          setTodoOpen(false);
          setSearchOpen(false);
          setLightboxCardId(null);
          closeChatDrawer();
          setDialog({ kind: "none" });
        },
      });
    }, [
      state.undoLabel,
      undo,
      selectedCardId,
      selectedConnectorId,
      multiCards.length,
      dialog.kind,
      deleteCard,
      deleteConnector,
      batchDeleteCards,
      clearAllSelections,
      closeChatDrawer,
      board,
      toast,
      L,
    ]);

    const openContextMenuAt = useCallback(
      (screen: Point, world: Point, explicitTarget?: CanvasHitTarget) => {
        const current = layoutRef.current;
        if (!current) return;
        const target = explicitTarget ?? hitTestCanvas(current, world, { selectedCardId, selectedRegionId });
        setOrganizeOpen(false);
        setSettingsMenuOpen(false);
        hoverPreviewRef.current?.closePreview();

        const multiTotal = multiCards.length + multiRegions.length;
        const hitsActiveMulti =
          multiTotal >= 2 &&
          ((target.kind === "card" && multiCards.includes(target.cardId)) ||
            (target.kind === "region" && multiRegions.includes(target.workspaceId)));

        if (!hitsActiveMulti) {
          if (target.kind === "card") {
            setSelectedCardId(target.cardId);
            setSelectedRegionId(null);
            setSelectedConnectorId(null);
            setMultiCards([]);
            setMultiRegions([]);
          } else if (target.kind === "region") {
            setSelectedRegionId(target.workspaceId);
            setSelectedCardId(null);
            setSelectedConnectorId(null);
            setMultiCards([]);
            setMultiRegions([]);
          }
        }
        setContextMenu({ screen, world, target });
      },
      [selectedCardId, selectedRegionId, multiCards, multiRegions],
    );

    const onViewportContextMenu = useCallback(
      (info: { screen: Point; world: Point }) => {
        openContextMenuAt(info.screen, info.world);
      },
      [openContextMenuAt],
    );

    const onCardContextMenu = useCallback(
      (cardId: string, clientX: number, clientY: number) => {
        const pt = viewport.current?.clientToCanvas(clientX, clientY);
        if (!pt) return;
        openContextMenuAt(pt.screen, pt.world, { kind: "card", cardId });
      },
      [openContextMenuAt],
    );

    const onControlContextMenu = useCallback(
      (clientX: number, clientY: number) => {
        const pt = viewport.current?.clientToCanvas(clientX, clientY);
        if (!pt) return;
        openContextMenuAt(pt.screen, pt.world, { kind: "control" });
      },
      [openContextMenuAt],
    );

    if (!projectId) return <Message theme={theme} text={L("Missing project parameter. Please open from the project list.", "缺少项目参数，请从项目列表进入。")} />;
    if (!board || !snapshot || !layout) return error ? <Message theme={theme} text={L(`Failed to load: ${error}`, `加载失败：${error}`)} /> : <Loading />;

    const stats = {
      regions: layout.regions.filter((r) => !r.workspace.archived).length,
      running: layout.regions.filter((r) => !r.workspace.archived && r.workspace.status === "running").length,
      needs: layout.regions.filter((r) => !r.workspace.archived && (r.workspace.status === "needs_input" || r.workspace.status === "failed")).length,
      tray: tray.length,
    };

    const masterAgent = master?.agentId ? (snapshot.agents.find((a) => a.id === master.agentId) ?? null) : null;
    const chatAgent = chatAgentId ? (snapshot.agents.find((a) => a.id === chatAgentId) ?? null) : null;
    const chatWorkspaceName = chatAgent?.workspaceId
      ? (snapshot.workspaces.find((w) => w.id === chatAgent.workspaceId)?.name ?? null)
      : null;

    const agentChange = state.agentChanges.at(-1) ?? null;
    const actorName = (actor: string) => {
      const id = actor.slice("agent:".length);
      if (id === master?.agentId || id === board.masterAgentId) return "Master";
      return snapshot.agents.find((a) => a.id === id)?.title ?? "Agent";
    };

    const selectedCard = selectedCardId ? board.cards.find((x) => x.id === selectedCardId) ?? null : null;
    const lightboxCard = lightboxCardId ? board.cards.find((x) => x.id === lightboxCardId && x.kind === "image") ?? null : null;
    const visualLinks = computeVisualLinks(layout, selectedCardId, showWires, board.connectors ?? []);
    const liveWorkspaces = snapshot.workspaces.filter((w) => !w.archived && w.id !== board.controlWorkspaceId);
    const focusedRegion = focusWsId ? layout.regions.find((r) => r.workspace.id === focusWsId) ?? null : null;
    const multiCardSet = new Set(multiCards);
    const multiRegionSet = new Set(multiRegions);
    const hasMulti = multiCards.length + multiRegions.length >= 2;

    const buildContextMenu = (): { header: ContextMenuHeader | null; items: ContextMenuEntry[] } => {
      if (!contextMenu) return { header: null, items: [] };
      const { target, world } = contextMenu;

      // Multi-selection menu when right-clicking any item in an active multi-selection.
      const onActiveMulti =
        hasMulti &&
        ((target.kind === "card" && multiCardSet.has(target.cardId)) ||
          (target.kind === "region" && multiRegionSet.has(target.workspaceId)));

      if (onActiveMulti) {
        const total = multiCards.length + multiRegions.length;
        const unlockedCardCount = board.cards.filter((x) => multiCardSet.has(x.id) && !x.locked).length;
        const items: ContextMenuEntry[] = [
          { kind: "item", id: "align-left", icon: "AlignLeft", label: L("Align left", "左对齐"), onPress: () => alignSelected("left") },
          { kind: "item", id: "align-top", icon: "ArrowUp", label: L("Align top", "顶对齐"), onPress: () => alignSelected("top") },
          { kind: "item", id: "stack", icon: "ListTree", label: L("Stack vertically", "纵排整理"), onPress: () => alignSelected("stack") },
        ];
        if (multiRegions.length > 0) {
          items.push({ kind: "divider", id: "div-group" });
          items.push({ kind: "item", id: "group-sec", icon: "Layers", label: L("Group into new section", "归入新主题分区"), onPress: groupSelectedRegions });
        }
        if (multiCards.length > 0) {
          items.push({ kind: "divider", id: "div-color" });
          items.push({ kind: "swatches", id: "batch-color", onPick: batchRecolorCards });
          items.push({ kind: "divider", id: "div-del" });
          items.push({
            kind: "item",
            id: "batch-del",
            icon: "Trash2",
            label:
              unlockedCardCount > 0
                ? L(`Delete ${unlockedCardCount} card${unlockedCardCount === 1 ? "" : "s"}`, `删除 ${unlockedCardCount} 张卡片`)
                : L("Selected cards are locked", "所选卡片均已锁定"),
            tone: "danger",
            disabled: unlockedCardCount === 0,
            onPress: batchDeleteCards,
          });
        }
        items.push({ kind: "divider", id: "div-clear" });
        items.push({ kind: "item", id: "clear-sel", icon: "X", label: L("Clear selection", "取消多选"), onPress: clearAllSelections });
        return {
          header: { icon: "MousePointer", title: L(`${total} items selected`, `已选 ${total} 个元素`), tint: c.accent },
          items,
        };
      }

      if (target.kind === "card") {
        const card = board.cards.find((x) => x.id === target.cardId);
        if (!card) return { header: null, items: [] };
        const meta = cardKindMeta(card.kind, isZh) ?? cardKindMeta("note", isZh);
        const locked = Boolean(card.locked);
        const title = card.title || stripMarkdown(card.text).slice(0, 22) || meta.label;
        const items: ContextMenuEntry[] = [
          {
            kind: "item",
            id: "lock",
            icon: locked ? "LockOpen" : "Lock",
            label: locked ? L("Unlock card", "解锁卡片") : L("Lock card position", "锁定卡片位置"),
            onPress: () => toggleLockCard(card.id),
          },
          { kind: "item", id: "edit", icon: "Pencil", label: L("Edit card", "编辑卡片"), onPress: () => editCard(card.id) },
        ];
        if (card.kind === "todo") {
          items.push({
            kind: "item",
            id: "done",
            icon: "CheckSquare",
            label: card.done ? L("Mark incomplete", "标记为未完成") : L("Mark completed", "标记为已完成"),
            onPress: () => toggleDone(card.id),
          });
        }
        if (card.kind === "image") {
          items.push({ kind: "item", id: "preview", icon: "Maximize2", label: L("View full size", "查看大图"), onPress: () => setLightboxCardId(card.id) });
        }
        if (card.kind === "link" && card.url) {
          items.push({ kind: "item", id: "open-url", icon: "ExternalLink", label: L("Open link", "打开链接"), onPress: () => openUrl(card.url!) });
        }
        items.push({ kind: "divider", id: "div-color" });
        items.push({
          kind: "swatches",
          id: "card-color",
          activeColor: card.color ?? (card.kind === "note" ? "amber" : "default"),
          cardKind: card.kind,
          onPick: (col) => recolorCard(card.id, col),
        });
        items.push({ kind: "divider", id: "div-ops" });
        items.push({
          kind: "item",
          id: "connect",
          icon: "Link2",
          label: L("Connect to another item", "拉出自由连线"),
          onPress: () => {
            clearAllSelections();
            setConnectingFrom({ endpoint: { type: "card", id: card.id }, label: title.slice(0, 14) });
          },
        });
        items.push({ kind: "item", id: "dup", icon: "Copy", label: L("Duplicate card", "复制卡片"), onPress: () => duplicateCard(card.id) });
        if (card.size && !locked) {
          items.push({
            kind: "item",
            id: "reset-size",
            icon: "RotateCcw",
            label: L("Reset card size", "恢复默认大小"),
            onPress: () => resetCardSize(card.id),
          });
        }
        if (card.workspaceId && !locked) {
          items.push({
            kind: "item",
            id: "detach",
            icon: "ExternalLink",
            label: L("Detach to canvas", "移出工作区到底层画布"),
            onPress: () => detachCard(card.id),
          });
        }
        if (card.workspaceId) {
          const wsCardCount = board.cards.filter((x) => x.workspaceId === card.workspaceId).length;
          if (wsCardCount >= 2) {
            items.push({
              kind: "item",
              id: "arrange-ws-cards",
              icon: "ListTree",
              label: L("Arrange workspace cards", "整理本工作区卡片列"),
              onPress: () => tidyWorkspaceCards(card.workspaceId!),
            });
          }
        }
        items.push({ kind: "divider", id: "div-del" });
        items.push({
          kind: "item",
          id: "delete",
          icon: "Trash2",
          label: locked ? L("Locked — unlock to delete", "已锁定（需先解锁）") : L("Delete card", "删除卡片"),
          tone: "danger",
          disabled: locked,
          onPress: () => deleteCard(card.id),
        });
        return {
          header: {
            icon: meta.icon,
            title,
            badge: locked ? L("Locked", "已锁定") : undefined,
          },
          items,
        };
      }

      if (target.kind === "agent") {
        const reg = layout.regions.find((r) => r.workspace.id === target.workspaceId);
        const node = reg?.nodes.find((n) => n.agent.id === target.agentId);
        if (!reg || !node) return { header: null, items: [] };
        const items: ContextMenuEntry[] = [
          { kind: "item", id: "open-chat", icon: "MessageSquare", label: L("Open chat drawer", "打开对话面板"), tone: "accent", onPress: () => openAgentDrawer(node.agent.id) },
          { kind: "item", id: "open-ws", icon: "ArrowUpRight", label: L("Open workspace", "打开所属工作区"), onPress: () => openWorkspace(reg.workspace.id) },
        ];
        if (!reg.workspace.archived && reg.hasPinnedAgents) {
          items.push({ kind: "divider", id: "div-arr" });
          items.push({
            kind: "item",
            id: "reset-agents",
            icon: "LayoutGrid",
            label: L("Auto-arrange sessions", "恢复本工作区会话自动排版"),
            onPress: () => resetWorkspaceAgents(reg.workspace.id),
          });
        }
        return {
          header: {
            icon: "MessageSquare",
            title: node.agent.title ?? L("Session", "会话"),
            badge: node.depth === 0 ? "Main" : "Sub",
          },
          items,
        };
      }

      if (target.kind === "region") {
        const reg = layout.regions.find((r) => r.workspace.id === target.workspaceId);
        if (!reg) return { header: null, items: [] };
        const ws = reg.workspace;
        const items: ContextMenuEntry[] = [
          { kind: "item", id: "open-ws", icon: "ArrowUpRight", label: L("Open workspace", "打开工作区"), tone: "accent", onPress: () => openWorkspace(ws.id) },
        ];
        if (!ws.archived) {
          items.push({ kind: "item", id: "dispatch", icon: "Send", label: L("Dispatch task here", "在此工作区派发任务"), onPress: () => openDispatch(ws.id) });
          items.push({ kind: "item", id: "add-card", icon: "Plus", label: L("Add card here", "在此工作区添加卡片"), onPress: () => openQuickAddInWorkspace(ws.id) });
          items.push({ kind: "divider", id: "div-lock" });
          items.push({
            kind: "item",
            id: "lock-ws",
            icon: reg.locked ? "LockOpen" : "Lock",
            label: reg.locked ? L("Unlock workspace", "解锁工作区") : L("Lock workspace position", "锁定工作区位置"),
            onPress: () => toggleLockRegion(ws.id),
          });
        }
        items.push({
          kind: "item",
          id: "collapse-ws",
          icon: reg.collapsed ? "ChevronRight" : "ChevronDown",
          label: reg.collapsed ? L("Expand workspace", "展开工作区") : L("Collapse workspace", "收起工作区"),
          onPress: () => toggleRegion(ws.id),
        });
        if (!ws.archived && reg.pinned && !reg.locked) {
          items.push({ kind: "item", id: "unpin-ws", icon: "PinOff", label: L("Unpin position", "取消固定位置"), onPress: () => unpinRegion(ws.id) });
        }
        if (!ws.archived && reg.customSized && !reg.locked) {
          items.push({ kind: "item", id: "reset-ws-size", icon: "RotateCcw", label: L("Reset auto size", "恢复工作区自动尺寸"), onPress: () => resizeRegion(ws.id, null) });
        }
        if (!ws.archived && reg.cardCount > 0) {
          items.push({
            kind: "item",
            id: "arrange-cards",
            icon: "ListTree",
            label: L("Arrange workspace cards", "整理本工作区卡片列"),
            onPress: () => tidyWorkspaceCards(ws.id),
          });
        }
        if (!ws.archived && reg.hasPinnedAgents) {
          items.push({
            kind: "item",
            id: "arrange-sessions",
            icon: "LayoutGrid",
            label: L("Auto-arrange sessions", "恢复本工作区会话自动排版"),
            onPress: () => resetWorkspaceAgents(ws.id),
          });
        }
        if (!ws.archived && reg.archivedCount > 0) {
          items.push({
            kind: "item",
            id: "archived-sessions",
            icon: "Archive",
            label: reg.showingArchived
              ? L(`Hide archived sessions (${reg.archivedCount})`, `隐藏已归档会话 (${reg.archivedCount})`)
              : L(`Show archived sessions (${reg.archivedCount})`, `展开已归档会话 (${reg.archivedCount})`),
            onPress: () => toggleWorkspaceArchivedSessions(ws.id),
          });
        }
        if (!ws.archived) {
          items.push({ kind: "divider", id: "div-conn" });
          items.push({
            kind: "item",
            id: "connect-ws",
            icon: "Link2",
            label: L("Connect from workspace", "从此工作区拉出连线"),
            onPress: () => {
              clearAllSelections();
              setConnectingFrom({ endpoint: { type: "workspace", id: ws.id }, label: ws.name });
            },
          });
        }
        items.push({
          kind: "item",
          id: "snapshot-ws",
          icon: "Image",
          label: L("Snapshot this workspace", "截图此工作区"),
          onPress: () => setExportTarget({ scope: "workspace", workspaceId: ws.id }),
        });
        return {
          header: {
            icon: "Folder",
            title: ws.name,
            badge: reg.locked ? L("Locked", "已锁定") : undefined,
          },
          items,
        };
      }

      if (target.kind === "section") {
        const secLayout = layout.sections.find((s) => s.section.id === target.sectionId);
        if (!secLayout) return { header: null, items: [] };
        const sec = secLayout.section;
        const locked = Boolean(sec.locked);
        const items: ContextMenuEntry[] = [
          { kind: "item", id: "edit-sec", icon: "Sliders", label: L("Edit section", "编辑分区"), onPress: () => editSection(sec.id) },
          {
            kind: "item",
            id: "lock-sec",
            icon: locked ? "LockOpen" : "Lock",
            label: locked ? L("Unlock section", "解锁分区") : L("Lock section position", "锁定分区位置"),
            onPress: () => toggleLockSection(sec.id),
          },
          {
            kind: "item",
            id: "toggle-sec",
            icon: secLayout.collapsed ? "ChevronRight" : "ChevronDown",
            label: secLayout.collapsed ? L("Expand section", "展开分区") : L("Collapse section", "收起分区"),
            onPress: () => toggleSection(sec.id),
          },
          {
            kind: "item",
            id: "snapshot-sec",
            icon: "Image",
            label: L("Snapshot this section", "截图此分区"),
            onPress: () => setExportTarget({ scope: "section", sectionId: sec.id }),
          },
          { kind: "divider", id: "div-dissolve" },
          {
            kind: "item",
            id: "dissolve-sec",
            icon: "Trash2",
            label: locked ? L("Locked — unlock to dissolve", "已锁定（需先解锁）") : L("Dissolve section", "解散分区"),
            tone: "danger",
            disabled: locked,
            onPress: () =>
              update((b) => ({ ...b, sections: (b.sections ?? []).filter((s) => s.id !== sec.id) }), L("Dissolve section", "解散主题分区")),
          },
        ];
        return {
          header: {
            icon: "Layers",
            title: sec.title,
            badge: locked ? L("Locked", "已锁定") : undefined,
          },
          items,
        };
      }

      if (target.kind === "control") {
        const hasMaster = Boolean(master?.agentId);
        const items: ContextMenuEntry[] = [
          {
            kind: "item",
            id: "master",
            icon: "Compass",
            label: hasMaster ? L("Open Master chat", "打开 Master 对话") : L("Start Master", "启动 Master"),
            tone: "accent",
            disabled: masterBusy,
            onPress: () => (hasMaster ? openAgentDrawer(master!.agentId!) : onStartMaster()),
          },
          { kind: "item", id: "dispatch", icon: "Send", label: L("Dispatch new task", "派发新任务"), onPress: () => openDispatch() },
          {
            kind: "item",
            id: "realign",
            icon: "Wand2",
            label: masterBusy ? L("Syncing playbook…", "正在推送纠偏…") : L("Sync playbook & realign canvas", "同步新规范并纠偏画布"),
            disabled: masterBusy,
            onPress: onMasterRealign,
          },
          {
            kind: "item",
            id: "patrol",
            icon: "Activity",
            label: sidecarBusy ? L("Patrol running…", "正在巡检…") : L("Run Sidecar patrol", "立即执行 Sidecar 巡检"),
            disabled: sidecarBusy,
            onPress: onRunSidecar,
          },
          {
            kind: "item",
            id: "reports",
            icon: "Inbox",
            label: L("Open patrol reports", "查看巡检报告"),
            onPress: () => {
              closeChatDrawer();
              setTodoOpen(false);
              setInboxTab("sidecar");
              setInboxOpen(true);
            },
          },
        ];
        if (layout.ctrl.pinned) {
          items.push({
            kind: "item",
            id: "unpin-ctrl",
            icon: "PinOff",
            label: L("Unpin control zone", "取消固定控制区"),
            onPress: () => update((b) => ({ ...b, ctrlPos: null }), L("Unpin control zone", "取消固定控制区")),
          });
        }
        items.push({ kind: "divider", id: "div-set" });
        items.push({ kind: "item", id: "proj-set", icon: "Sliders", label: L("Project settings", "当前项目编排设置"), onPress: () => setSettingsOpen(true) });
        if (openGlobalSettings) {
          items.push({ kind: "item", id: "global-set", icon: "ExternalLink", label: L("Global plugin settings", "打开全局插件设置"), onPress: openGlobalSettings });
        }
        return {
          header: { icon: "Compass", title: L("Control Zone", "控制区"), tint: c.accent },
          items,
        };
      }

      if (target.kind === "archive") {
        return {
          header: { icon: "Archive", title: L("Archive zone", "归档区") },
          items: [
            {
              kind: "item",
              id: "toggle-archive",
              icon: board.showArchived ? "EyeOff" : "Eye",
              label: board.showArchived ? L("Collapse archive zone", "收起归档区") : L("Show archived workspaces", "展开归档工作区"),
              onPress: () => update((b) => ({ ...b, showArchived: !b.showArchived })),
            },
          ],
        };
      }

      // Default: Empty canvas background context menu
      const items: ContextMenuEntry[] = [
        { kind: "item", id: "add-note", icon: "StickyNote", label: L("New note here", "在此新建便签"), onPress: () => spawnFromDock("note", world) },
        { kind: "item", id: "add-todo", icon: "CheckSquare", label: L("New todo here", "在此新建待办"), onPress: () => spawnFromDock("todo", world) },
        { kind: "item", id: "add-image", icon: "Image", label: L("New image here", "在此新建图片"), onPress: () => spawnFromDock("image", world) },
        { kind: "item", id: "add-link", icon: "Link2", label: L("New link here", "在此新建链接"), onPress: () => spawnFromDock("link", world) },
        { kind: "item", id: "add-file", icon: "FileText", label: L("New file card here", "在此新建文件卡片"), onPress: () => spawnFromDock("file", world) },
        { kind: "divider", id: "div-struct" },
        { kind: "item", id: "add-ws", icon: "FolderPlus", label: L("New workspace here", "在此新建工作区"), onPress: () => spawnFromDock("workspace", world) },
        { kind: "item", id: "add-sec", icon: "Layers", label: L("New topic section here", "在此新建主题分区"), onPress: () => spawnFromDock("section", world) },
        { kind: "item", id: "dispatch", icon: "Send", label: L("Dispatch new task", "派发新任务"), onPress: () => openDispatch() },
        { kind: "divider", id: "div-view" },
        { kind: "item", id: "fit", icon: "Maximize2", label: L("Fit to view", "适配全部视野"), hint: "0", onPress: () => viewport.current?.fit(layout.bounds) },
        { kind: "item", id: "zoom-100", icon: "RotateCcw", label: L("Reset zoom (100%)", "重置缩放 100%"), hint: "⌘1", onPress: () => viewport.current?.zoomTo(1) },
        {
          kind: "item",
          id: "toggle-wheel-mode",
          icon: wheelMode === "zoom" ? "Move" : "ZoomIn",
          label: wheelMode === "zoom" ? L("Wheel: switch to Scroll", "滚轮切换为：滚动平移") : L("Wheel: switch to Zoom", "滚轮切换为：缩放画布"),
          hint: wheelMode === "zoom" ? L("Zoom", "当前缩放") : L("Scroll", "当前滚动"),
          onPress: () => void setWheelMode(wheelMode === "zoom" ? "pan" : "zoom"),
        },
        {
          kind: "item",
          id: "export-snapshot",
          icon: "Image",
          label: L("Export / Share canvas", "截图与分享画布"),
          hint: "PNG / SVG",
          onPress: () => setExportTarget({ scope: "overview" }),
        },
        { kind: "item", id: "tidy", icon: "LayoutGrid", label: L("Tidy unlocked items", "整理全部未锁定项"), onPress: tidyAll },
      ];
      if (state.undoLabel) {
        items.push({
          kind: "item",
          id: "undo",
          icon: "Undo2",
          label: L(`Undo: ${state.undoLabel}`, `撤销：${state.undoLabel}`),
          hint: "⌘Z",
          onPress: undo,
        });
      }
      items.push({ kind: "divider", id: "div-settings" });
      items.push({ kind: "item", id: "proj-settings", icon: "Sliders", label: L("Project settings", "当前项目编排设置"), onPress: () => setSettingsOpen(true) });
      if (openGlobalSettings) {
        items.push({ kind: "item", id: "global-settings", icon: "ExternalLink", label: L("Global plugin settings", "打开全局插件设置"), tone: "accent", onPress: openGlobalSettings });
      }
      return {
        header: { icon: "LayoutDashboard", title: snapshot.project?.name ?? L("Canvas", "画布") },
        items,
      };
    };

    const activeContextMenu = contextMenu ? buildContextMenu() : null;

    return (
      <View style={{ flex: 1, backgroundColor: c.surface0, overflow: "hidden" }}>
        {/* Compact Focus Mode (wireframes v0.4 §02b) */}
        {hostLayout.compact && focusedRegion ? (
          <CompactFocusView
            projectId={projectId}
            theme={theme}
            region={focusedRegion}
            cards={board.cards.filter((x) => x.workspaceId === focusedRegion.workspace.id)}
            onBack={() => setFocusWsId(null)}
            onOpenWorkspace={openWorkspace}
            onOpenAgent={openAgentDrawer}
            onToggleTodo={toggleDone}
            onEditCard={editCard}
            onAddTodo={() => openQuickAddInWorkspace(focusedRegion.workspace.id)}
            onDispatch={() => openDispatch(focusedRegion.workspace.id)}
          />
        ) : (
          <View style={{ flex: 1 }}>
            {/* Main body: Canvas or Outline */}
            {viewMode === "canvas" ? (
              <Viewport
                ref={viewport}
                background={c.surface0}
                dotColor={withAlpha(c.foregroundMuted, 0.24)}
                accentColor={c.accent}
                toolMode={toolMode}
                wheelMode={wheelMode}
                onZoomLevel={setZoom}
                onScale={setScale}
                onViewChange={onViewChange}
                onContextMenu={onViewportContextMenu}
                onMarqueeSelect={onMarqueeSelect}
                imageDropEnabled={canCanvasImageDrop}
                onImageDrop={placeDroppedImages}
                onBackgroundTap={() => {
                  clearAllSelections();
                  setOrganizeOpen(false);
                  setSettingsMenuOpen(false);
                  setContextMenu(null);
                  setInboxOpen(false);
                  hoverPreviewRef.current?.closePreview();
                }}
              >
                <VisualLinksLayer
                  links={visualLinks}
                  theme={theme}
                  selectedConnectorId={selectedConnectorId}
                  hoveredWireTarget={hoveredWireTarget}
                  activePacketLinkIds={activePacketLinkIds}
                  onSelectConnector={(id) => {
                    clearAllSelections();
                    setSelectedConnectorId(id);
                  }}
                  onDeleteConnector={deleteConnector}
                />

                <PacketOverlayLayer
                  theme={theme}
                  layout={layout}
                  links={visualLinks}
                  incomingPackets={livePackets}
                  showWires={showWires}
                  onActiveLinkIdsChange={setActivePacketLinkIds}
                  getViewportWorldRect={() => {
                    const vp = viewport.current;
                    if (!vp) return null;
                    const sz = vp.viewportSize();
                    const v = vp.getView();
                    if (sz.w <= 10 || sz.h <= 10 || v.scale <= 0) return null;
                    return { x: -v.x / v.scale, y: -v.y / v.scale, w: sz.w / v.scale, h: sz.h / v.scale };
                  }}
                />

                {layout.sections.map((sec) => (
                  <SectionView
                    key={sec.section.id}
                    layout={sec}
                    theme={theme}
                    zoom={zoom}
                    onToggle={toggleSection}
                    onToggleLock={toggleLockSection}
                    onEdit={editSection}
                    onDrop={onDrop}
                    onWireHoverChange={onWireTargetHover}
                  />
                ))}

                {layout.bands.map((band) => (
                  <BandLabelView key={band.bucket} band={band} theme={theme} zoom={zoom} />
                ))}

                {layout.archive ? (
                  <ArchiveView
                    archive={layout.archive}
                    theme={theme}
                    onToggle={() => update((b) => ({ ...b, showArchived: !b.showArchived }))}
                  />
                ) : null}

                {layout.regions.map((region) => (
                  <RegionView
                    key={region.key}
                    region={region}
                    theme={theme}
                    zoom={zoom}
                    selected={selectedRegionId === region.workspace.id}
                    multiSelected={multiRegionSet.has(region.workspace.id)}
                    connectingMode={Boolean(connectingFrom)}
                    dropTarget={
                      cardDragTarget?.targetWsId === region.workspace.id
                        ? cardDragTarget.sourceWsId === region.workspace.id
                          ? "stay"
                          : "attach"
                        : null
                    }
                    highlightedAgentId={selectedCard?.agentId ?? (chatMode === "pinned" ? chatAgentId : null)}
                    previewingAgentId={chatMode === "preview" ? chatAgentId : null}
                    compact={hostLayout.compact}
                    onSelect={(id) => {
                      if (connectingFrom) {
                        finishConnect({ type: "workspace", id });
                        return;
                      }
                      setSelectedRegionId(id);
                      setSelectedCardId(null);
                      setSelectedConnectorId(null);
                      setMultiCards([]);
                      setMultiRegions([]);
                    }}
                    onDrop={onDrop}
                    onToggle={toggleRegion}
                    onToggleLock={toggleLockRegion}
                    onUnpin={unpinRegion}
                    onResize={resizeRegion}
                    onQuickAddCard={(wsId) => openQuickAddInWorkspace(wsId)}
                    onQuickDispatch={(wsId) => openDispatch(wsId)}
                    onStartConnect={(endpoint, label) => {
                      clearAllSelections();
                      setConnectingFrom({ endpoint, label });
                    }}
                    onOpenWorkspace={openWorkspace}
                    onOpenAgent={openAgentDrawer}
                    onDropAgent={onDropAgent}
                    onAgentDragChange={onAgentDragChange}
                    onResetWorkspaceAgents={resetWorkspaceAgents}
                    onAgentHoverChange={onAgentHoverChange}
                    onToggleArchivedSessions={toggleWorkspaceArchivedSessions}
                    onFocusCompact={hostLayout.compact ? (wsId) => setFocusWsId(wsId) : undefined}
                    onWireHoverChange={onWireTargetHover}
                  />
                ))}

                {layout.cards.map((card) => (
                  <CardView
                    key={card.card.id}
                    projectId={projectId}
                    layout={card}
                    theme={theme}
                    zoom={zoom}
                    selected={selectedCardId === card.card.id}
                    multiSelected={multiCardSet.has(card.card.id)}
                    connectingMode={Boolean(connectingFrom)}
                    dragDetaching={Boolean(
                      cardDragTarget &&
                        cardDragTarget.cardId === card.card.id &&
                        cardDragTarget.sourceWsId !== null &&
                        cardDragTarget.targetWsId === null,
                    )}
                    onSelect={(id) => {
                      if (connectingFrom) {
                        finishConnect({ type: "card", id });
                        return;
                      }
                      setSelectedCardId(id);
                      setSelectedRegionId(null);
                      setSelectedConnectorId(null);
                      setMultiCards([]);
                      setMultiRegions([]);
                    }}
                    onDrop={onDrop}
                    onDragMove={onCardDragMove}
                    onDragEnd={onCardDragEnd}
                    onEdit={editCard}
                    onPreviewImage={(id) => setLightboxCardId(id)}
                    onInlineSave={inlineSaveCard}
                    onResize={resizeCard}
                    onResetSize={resetCardSize}
                    onToggleDone={toggleDone}
                    onToggleLock={toggleLockCard}
                    onOpenUrl={openUrl}
                    onRecolor={recolorCard}
                    onStartConnect={(endpoint, label) => {
                      clearAllSelections();
                      setConnectingFrom({ endpoint, label });
                    }}
                    onDuplicate={duplicateCard}
                    onDetach={detachCard}
                    onDelete={deleteCard}
                    onContextMenu={onCardContextMenu}
                  />
                ))}

                <ControlZone
                  rect={layout.ctrl}
                  theme={theme}
                  stats={stats}
                  master={master}
                  masterAgent={masterAgent}
                  masterBusy={masterBusy}
                  masterError={masterError}
                  sidecar={sidecar}
                  sidecarBusy={sidecarBusy}
                  onDrop={onDrop}
                  onUnpin={() => update((b) => ({ ...b, ctrlPos: null }), L("Unpin control zone", "取消固定控制区"))}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onImport={() => setWizardOpen(true)}
                  onStartMaster={onStartMaster}
                  onOpenAgent={openAgentDrawer}
                  masterPreviewing={Boolean(master?.agentId && chatMode === "preview" && chatAgentId === master.agentId)}
                  onAgentHoverChange={onAgentHoverChange}
                  onDispatchTask={() => openDispatch()}
                  onRunSidecar={onRunSidecar}
                  onOpenReports={() => {
                    closeChatDrawer();
                    setTodoOpen(false);
                    setInboxTab("sidecar");
                    setInboxOpen(true);
                  }}
                  onJumpNeeds={jumpToNeeds}
                  onContextMenu={onControlContextMenu}
                  onWireHoverChange={onControlWireHover}
                />
              </Viewport>
            ) : (
              <OutlineView
                theme={theme}
                compact={hostLayout.compact}
                board={board}
                snapshot={snapshot}
                layout={layout}
                master={master}
                sidecar={sidecar}
                onOpenAgent={openAgentDrawer}
                onOpenWorkspace={openWorkspace}
                onStartMaster={onStartMaster}
                onToggleTodo={toggleDone}
                onEditCard={editCard}
                onLocateRect={focusRectOnCanvas}
                onQuickAddCard={(wsId) => openQuickAddInWorkspace(wsId)}
                onQuickDispatch={(wsId) => openDispatch(wsId)}
                expandedArchivedWs={expandedArchivedWs}
                onToggleArchivedSessions={toggleWorkspaceArchivedSessions}
              />
            )}

            {/* Apple Freeform Floating Top Chrome */}
            <FloatingTopBar
              theme={theme}
              compact={hostLayout.compact}
              projectName={snapshot.project?.name ?? L("Project", "项目")}
              viewMode={viewMode}
              onChangeViewMode={setViewMode}
              toolMode={toolMode}
              onChangeToolMode={setToolMode}
              connectionState={state.connectionState}
              onSwitchProject={() => openScreen({ screenId: "home" })}
              stats={stats}
              onJumpNeeds={jumpToNeeds}
              undoLabel={state.undoLabel}
              onUndo={undo}
              todoPending={todoSummary.pending}
              todoOpen={todoOpen}
              onToggleTodo={() => {
                setTodoOpen((v) => !v);
                setInboxOpen(false);
                setOrganizeOpen(false);
                setSettingsMenuOpen(false);
                setContextMenu(null);
                closeChatDrawer();
              }}
              inboxUnread={inboxUnread}
              inboxOpen={inboxOpen}
              onToggleInbox={() => {
                setInboxOpen((v) => !v);
                setTodoOpen(false);
                setOrganizeOpen(false);
                setSettingsMenuOpen(false);
                setContextMenu(null);
                closeChatDrawer();
              }}
              organizeOpen={organizeOpen}
              onToggleOrganize={() => {
                setOrganizeOpen((v) => !v);
                setSettingsMenuOpen(false);
                setContextMenu(null);
                setInboxOpen(false);
                setTodoOpen(false);
              }}
              onOpenSearch={() => {
                setSettingsMenuOpen(false);
                setContextMenu(null);
                setSearchOpen(true);
              }}
              settingsMenuOpen={settingsMenuOpen}
              onOpenSettings={() => {
                setContextMenu(null);
                setOrganizeOpen(false);
                setInboxOpen(false);
                setTodoOpen(false);
                setSettingsMenuOpen((v) => !v);
              }}
              onDockDrop={onDockDrop}
              onDockTap={onDockTap}
              saving={state.saving}
            />

            {/* Connecting mode prompt banner */}
            {connectingFrom ? (
              <ConnectingBanner theme={theme} fromLabel={connectingFrom.label} onCancel={() => setConnectingFrom(null)} />
            ) : null}

            {/* Floating error banner if board sync hit an error */}
            {error ? (
              <View
                style={{
                  position: "absolute",
                  top: 64,
                  left: 16,
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  borderRadius: 10,
                  backgroundColor: withAlpha(c.statusDanger, 0.16),
                  borderWidth: 1,
                  borderColor: c.statusDanger,
                  zIndex: 75,
                }}
              >
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{error}</Text>
              </View>
            ) : null}

            {/* Organize dropdown menu (desktop) */}
            {!hostLayout.compact ? (
              <OrganizeMenu
                theme={theme}
                open={organizeOpen}
                board={board}
                trayCount={tray.length}
                showWires={showWires}
                masterBusy={masterBusy}
                onClose={() => setOrganizeOpen(false)}
                onTidyUnpinned={tidyAll}
                onToggleCollapseDone={() => update((b) => ({ ...b, collapseDone: !b.collapseDone }))}
                onToggleShowArchived={() => update((b) => ({ ...b, showArchived: !b.showArchived }))}
                onToggleWires={() => setShowWires((v) => !v)}
                onOpenImport={() => setWizardOpen(true)}
                onOpenExport={() => setExportTarget({ scope: "overview" })}
                onMasterOrganize={onMasterOrganize}
                onMasterRealign={onMasterRealign}
                onRequestReset={() => setDialog({ kind: "reset" })}
              />
            ) : null}

            {/* Top-right Settings quick menu (desktop): 1-click Global Settings jump + Project overrides + Language */}
            {!hostLayout.compact ? (
              <SettingsMenu
                theme={theme}
                open={settingsMenuOpen}
                projectName={snapshot.project?.name ?? L("Project", "项目")}
                language={uiLanguage}
                onChangeLanguage={(nextLang) => void setUiLanguage(nextLang)}
                wheelMode={wheelMode}
                onChangeWheelMode={(nextWheel) => void setWheelMode(nextWheel)}
                onClose={() => setSettingsMenuOpen(false)}
                onOpenGlobalSettings={openGlobalSettings}
                onOpenProjectSettings={() => setSettingsOpen(true)}
              />
            ) : null}

            {/* Right-click canvas context menu */}
            {contextMenu && activeContextMenu ? (
              <CanvasContextMenu
                theme={theme}
                open={Boolean(contextMenu)}
                anchor={contextMenu.screen}
                viewportSize={viewport.current?.viewportSize() ?? { w: 1200, h: 800 }}
                header={activeContextMenu.header}
                items={activeContextMenu.items}
                onClose={() => setContextMenu(null)}
              />
            ) : null}

            {/* Floating Bottom-Left Zoom Pill (canvas mode) */}
            {viewMode === "canvas" ? (
              <FloatingZoomPill
                theme={theme}
                scale={scale}
                zoom={zoom}
                minimapOpen={minimapOpen}
                wheelMode={wheelMode}
                onChangeWheelMode={(nextWheel) => void setWheelMode(nextWheel)}
                compact={hostLayout.compact}
                onZoomOut={() => viewport.current?.zoomBy(1 / 1.25)}
                onZoomIn={() => viewport.current?.zoomBy(1.25)}
                onReset100={() => viewport.current?.zoomTo(1)}
                onFit={() => viewport.current?.fit(layout.bounds)}
                onToggleMinimap={() => setMinimapOpen((v) => !v)}
              />
            ) : null}

            {/* Optional Desktop Minimap (hide while right chat drawer is open so they don't overlap) */}
            {!hostLayout.compact && viewMode === "canvas" && minimapOpen && !chatAgent ? (
              <Minimap
                theme={theme}
                layout={layout}
                view={viewState}
                viewportSize={viewport.current?.viewportSize() ?? { w: 1200, h: 800 }}
                onJumpToWorld={(p) => {
                  const vp = viewport.current;
                  if (!vp) return;
                  const sz = vp.viewportSize();
                  const cur = vp.getView();
                  vp.setView({ x: sz.w / 2 - p.x * cur.scale, y: sz.h / 2 - p.y * cur.scale, scale: cur.scale });
                }}
              />
            ) : null}

            {/* Multi-select batch action bar (takes priority over AgentChangeToast when active) */}
            {hasMulti ? (
              <MultiSelectBar
                theme={theme}
                compact={hostLayout.compact}
                cardCount={multiCards.length}
                regionCount={multiRegions.length}
                onBatchRecolor={batchRecolorCards}
                onAlignLeft={() => alignSelected("left")}
                onAlignTop={() => alignSelected("top")}
                onStackVertical={() => alignSelected("stack")}
                onGroupSection={groupSelectedRegions}
                onBatchDeleteCards={batchDeleteCards}
                onClear={clearAllSelections}
              />
            ) : (
              <AgentChangeToast
                theme={theme}
                entry={agentChange}
                actorName={agentChange ? actorName(agentChange.actor) : ""}
                compact={hostLayout.compact}
                onRevert={revert}
                onRevertBatch={(batchId) => {
                  revertBatch(batchId);
                  toast.show(L("Reverted batch canvas changes", "已撤销整批画布变更"), { variant: "success" });
                }}
                onOpenLog={() => {
                  closeChatDrawer();
                  setTodoOpen(false);
                  setInboxTab("log");
                  setInboxOpen(true);
                }}
                onDismiss={state.dismissAgentChange}
              />
            )}

            {/* Right-side Cockpit Agent Chat Drawer (<AgentChat /> with fullscreen fallback) */}
            <AgentChatDrawer
              theme={theme}
              compact={hostLayout.compact}
              hostId={host.id}
              agent={chatAgent}
              workspaceName={chatWorkspaceName}
              mode={chatMode}
              onPinPreview={pinChatPreview}
              onHoverChange={onChatDrawerHoverChange}
              onClose={closeChatDrawer}
              onOpenFullscreen={openAgentFullscreen}
              onRespondPermission={handleRespondPermission}
            />

            {/* Inbox & Activity Drawer */}
            <InboxDrawer
              open={inboxOpen}
              compact={hostLayout.compact}
              theme={theme}
              tab={inboxTab}
              onChangeTab={setInboxTab}
              items={inboxItems}
              log={board.log}
              reports={reports}
              sidecarImplemented={Boolean(sidecar?.implemented)}
              sidecarBusy={sidecarBusy}
              actorName={actorName}
              onClose={() => setInboxOpen(false)}
              onMarkAllRead={() => {
                void markInboxRead({ projectId, itemIds: "all" })
                  .then((r) => {
                    setInboxUnread(r.unreadCount);
                    setInboxItems((list) => list.map((i) => ({ ...i, read: true })));
                  })
                  .catch(() => undefined);
              }}
              onMarkItemRead={(itemId) => {
                void markInboxRead({ projectId, itemIds: [itemId] })
                  .then((r) => {
                    setInboxUnread(r.unreadCount);
                    setInboxItems((list) => list.map((i) => (i.id === itemId ? { ...i, read: true } : i)));
                  })
                  .catch(() => undefined);
              }}
              onItemAction={(itemId, action) => {
                void runInboxAction({ projectId, itemId, action })
                  .then((r) => {
                    if (r.message) toast.show(r.message, { variant: r.ok ? "success" : "warning" });
                    refresh();
                    refreshOrchestration();
                  })
                  .catch((e: unknown) => toast.error(String(e instanceof Error ? e.message : e)));
              }}
              onRespondPermission={handleRespondPermission}
              onOpenAgent={openAgentDrawer}
              onLocateWorkspace={(wsId) => {
                const reg = layout.regions.find((r) => r.workspace.id === wsId);
                if (reg) focusRectOnCanvas(reg.rect);
              }}
              onRevertLog={(logId) => {
                revert(logId);
                toast.show(L("Reverted action", "已撤销该操作"), { variant: "success" });
              }}
              onRevertBatch={(batchId) => {
                revertBatch(batchId);
                toast.show(L("Reverted batch actions", "已撤销整批操作"), { variant: "success" });
              }}
              onRunSidecar={onRunSidecar}
            />

            {/* Aggregated Todo Hub Drawer (standalone todo cards + embedded sticky-note tasks) */}
            <TodoHubDrawer
              open={todoOpen}
              compact={hostLayout.compact}
              theme={theme}
              summary={todoSummary}
              onClose={() => setTodoOpen(false)}
              onToggleCardDone={toggleDone}
              onToggleNoteTask={toggleNoteTaskDone}
              onLocateCard={locateCardOnCanvas}
              onLocateWorkspace={(wsId) => {
                const reg = layout.regions.find((r) => r.workspace.id === wsId);
                if (reg) focusRectOnCanvas(reg.rect);
              }}
              onEditCard={editCard}
              onCreateTodo={() => openNewCard("todo", { workspaceId: null, pos: freeSpot(layout) })}
            />
          </View>
        )}

        {/* Compact Mobile Bottom Navigation */}
        {hostLayout.compact ? (
          <CompactBottomBar
            theme={theme}
            viewMode={viewMode}
            onChangeViewMode={(m) => {
              setFocusWsId(null);
              setViewMode(m);
            }}
            onOpenAddSheet={() => setCompactAddOpen(true)}
            onOpenOrganizeSheet={() => setCompactOrganizeOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        ) : null}

        {/* Quick Search Modal (`/` shortcut) */}
        <QuickSearchModal
          open={searchOpen}
          theme={theme}
          layout={layout}
          snapshot={snapshot}
          onClose={() => setSearchOpen(false)}
          onFocusRect={focusRectOnCanvas}
          onOpenAgent={openAgentDrawer}
        />

        {/* Per-Project Orchestration & Sidecar Settings Modal */}
        <ProjectSettingsModal
          open={settingsOpen}
          theme={theme}
          projectId={projectId}
          projectName={snapshot.project?.name ?? L("Project", "项目")}
          onClose={() => setSettingsOpen(false)}
          onChanged={refreshOrchestration}
          onOpenGlobalSettings={openGlobalSettings}
          onRealignMaster={onMasterRealign}
          masterBusy={masterBusy}
        />

        {/* Import Wizard */}
        <ImportWizard
          open={wizardOpen}
          theme={theme}
          board={board}
          snapshot={snapshot}
          onClose={() => {
            setWizardOpen(false);
            if (!board.importOffered) update((b) => ({ ...b, importOffered: true }));
          }}
          onImport={(next: Board, count: number) => {
            update(() => next, L(`Import ${count} workspace${count === 1 ? "" : "s"}`, `导入 ${count} 个工作区`));
            setWizardOpen(false);
            toast.show(L(`Imported ${count} workspace${count === 1 ? "" : "s"} (undoable)`, `已导入 ${count} 个工作区，可随时撤销`), { variant: "success" });
            setTimeout(() => viewport.current?.fit(computeLayout(next, snapshot).bounds), 80);
          }}
        />

        {/* Export & Share Canvas Snapshot Modal */}
        <ExportSnapshotModal
          open={Boolean(exportTarget)}
          onClose={() => setExportTarget(null)}
          theme={theme}
          projectId={projectId}
          projectName={snapshot.project?.name ?? L("Project", "项目")}
          board={board}
          snapshot={snapshot}
          layout={layout}
          showWires={showWires}
          currentViewWorldRect={(() => {
            const vp = viewport.current;
            if (!vp) return null;
            const sz = vp.viewportSize();
            const v = vp.getView();
            if (sz.w <= 10 || sz.h <= 10 || v.scale <= 0) return null;
            return { x: -v.x / v.scale, y: -v.y / v.scale, w: sz.w / v.scale, h: sz.h / v.scale };
          })()}
          getWorldNode={() => (viewMode === "canvas" ? viewport.current?.worldNode() ?? null : null)}
          initialTarget={exportTarget}
        />

        {/* Compact Add Sheet */}
        <Modal title={L("Add to canvas", "添加到画布")} open={compactAddOpen} onOpenChange={setCompactAddOpen}>
          <Modal.Content contentContainerStyle={{ padding: 16, gap: 8 }}>
            {(
              [
                { kind: "workspace", icon: "FolderPlus", label: L("New workspace", "新建工作区"), hint: L("Create a Paseo workspace in this project", "在项目目录中创建 Paseo 工作区") },
                { kind: "note", icon: "StickyNote", label: L("New note", "新建便签"), hint: L("Colored sticky note with Markdown support", "支持 Markdown 的彩色便签") },
                { kind: "todo", icon: "CheckSquare", label: L("New todo", "新建待办"), hint: L("Checkable task item", "可勾选任务项") },
                { kind: "image", icon: "Image", label: L("New image", "新建图片"), hint: L("Pin screenshots, diagrams, or image URLs", "贴入截图、架构图或图片链接") },
                { kind: "link", icon: "Link2", label: L("New link", "新建链接"), hint: L("External doc or PR URL", "外部文档或 PR 地址") },
                { kind: "file", icon: "FileText", label: L("New file card", "新建文件卡片"), hint: L("Pin key code or data files", "标注关键代码或数据文件") },
                { kind: "section", icon: "Layers", label: L("New topic section", "新建主题分区"), hint: L("Group multiple workspaces by topic", "将多个工作区按主题归组") },
              ] as const
            ).map((item) => (
              <Pressable
                key={item.kind}
                accessibilityRole="button"
                onPress={() => {
                  setCompactAddOpen(false);
                  onDockTap(item.kind);
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  padding: 12,
                  borderRadius: 11,
                  borderWidth: 1,
                  borderColor: c.border,
                  backgroundColor: c.surface1,
                }}
              >
                <Icon name={item.icon} size={16} color={c.accent} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600" }}>{item.label}</Text>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{item.hint}</Text>
                </View>
              </Pressable>
            ))}
          </Modal.Content>
        </Modal>

        {/* Compact Organize Sheet */}
        <Modal title={L("Organize canvas", "整理画布")} open={compactOrganizeOpen} onOpenChange={setCompactOrganizeOpen}>
          <Modal.Content contentContainerStyle={{ padding: 16, gap: 8 }}>
            {[
              { label: L("Auto-align all workspaces", "自动对齐全部工作区"), hint: L("Unpin all", "取消工作区固定"), run: tidyAll },
              {
                label: board.collapseDone ? L("Expand completed workspaces", "展开已完成工作区") : L("Collapse completed workspaces", "收起已完成工作区"),
                hint: board.collapseDone ? L("Collapsed", "已收起") : L("Expanded", "展开中"),
                run: () => update((b) => ({ ...b, collapseDone: !b.collapseDone })),
              },
              {
                label: board.showArchived ? L("Hide archive contents", "隐藏归档区内容") : L("Show archive contents", "显示归档区内容"),
                hint: board.showArchived ? L("Shown", "显示中") : L("Collapsed", "已折叠"),
                run: () => update((b) => ({ ...b, showArchived: !b.showArchived })),
              },
              ...(tray.length
                ? [{ label: L(`Import existing workspaces (${tray.length})`, `导入已有工作区 (${tray.length})`), hint: L("From project", "从项目导入"), run: () => setWizardOpen(true) }]
                : []),
              { label: L("Export / Share snapshot", "截图与分享画布"), hint: "PNG / SVG", run: () => setExportTarget({ scope: "overview" }) },
              { label: L("Ask Master to organize by topic", "让 Master 按主题整理"), hint: L("Batch undoable", "可整批撤销"), run: onMasterOrganize },
              { label: L("Reset all layouts", "重置全部布局"), hint: L("Confirmation required", "需确认"), danger: true, run: () => setDialog({ kind: "reset" }) },
            ].map((opt) => (
              <Pressable
                key={opt.label}
                accessibilityRole="button"
                onPress={() => {
                  setCompactOrganizeOpen(false);
                  opt.run();
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: c.border,
                  backgroundColor: c.surface1,
                }}
              >
                <Text style={{ color: opt.danger ? c.statusDanger : c.foreground, fontSize: 13.5, fontWeight: "500" }}>{opt.label}</Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{opt.hint}</Text>
              </Pressable>
            ))}
          </Modal.Content>
        </Modal>

        {/* Primary CRUD Modals (Card / Workspace / Section / Dispatch / Reset) */}
        <Modal
          title={
            dialog.kind === "card"
              ? dialog.cardId
                ? L(`Edit ${cardKindMeta(dialog.cardKind, isZh).label}`, `编辑${cardKindMeta(dialog.cardKind, isZh).label}`)
                : L(`New ${cardKindMeta(dialog.cardKind, isZh).label}`, `新建${cardKindMeta(dialog.cardKind, isZh).label}`)
              : dialog.kind === "workspace"
                ? L("New workspace", "新建工作区")
                : dialog.kind === "section"
                  ? dialog.sectionId
                    ? L("Edit topic section", "编辑主题分区")
                    : L("New topic section", "新建主题分区")
                  : dialog.kind === "dispatch"
                    ? L("Dispatch new task", "派发新任务")
                    : L("Reset all layouts", "重置全部布局")
          }
          open={dialog.kind !== "none"}
          onOpenChange={(o) => !o && setDialog({ kind: "none" })}
        >
          <Modal.Content contentContainerStyle={{ padding: 18, gap: 14 }}>
            {dialog.kind === "card" ? (
              <CardDialogBody theme={theme} projectId={projectId} dialog={dialog} onChange={setDialog} onPickImage={pickDialogImage} />
            ) : dialog.kind === "workspace" ? (
              <Field
                theme={theme}
                label={L(
                  `Create a new Paseo workspace under ${snapshot.project?.name ?? "project"} and place it on the canvas.`,
                  `在 ${snapshot.project?.name ?? "项目"} 目录下创建一个新的 Paseo 工作区，并以工作区框出现在画布上。`,
                )}
              >
                <TextInput
                  autoFocus
                  value={dialog.title}
                  placeholder={L("Workspace name, e.g. Hybrid page experiment", "工作区名称，例如：混合页实验")}
                  placeholderTextColor={c.foregroundMuted}
                  onChangeText={(title) => setDialog({ ...dialog, title })}
                  style={inputStyle(theme)}
                />
              </Field>
            ) : dialog.kind === "section" ? (
              <SectionDialogBody theme={theme} dialog={dialog} workspaces={liveWorkspaces} onChange={setDialog} />
            ) : dialog.kind === "dispatch" ? (
              <DispatchDialogBody theme={theme} dialog={dialog} workspaces={liveWorkspaces} onChange={setDialog} />
            ) : dialog.kind === "reset" ? (
              <Text style={{ color: c.foreground, fontSize: 13, lineHeight: 19 }}>
                {L(
                  "Unlock and unpin all workspaces, topic sections, and the Control Zone, restoring automatic band layout. All card contents and assignments stay intact, and this can be undone.",
                  "解锁并取消所有工作区、主题分区与控制区的固定位置，全部恢复自动分带排列。所有卡片内容与归属保持不变，操作可撤销。",
                )}
              </Text>
            ) : null}

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
              {dialog.kind === "card" && dialog.cardId ? (
                <View style={{ flex: 1, flexDirection: "row" }}>
                  <ActionButton
                    theme={theme}
                    danger
                    disabled={dialog.locked}
                    label={dialog.locked ? L("Locked", "已锁定") : L("Delete", "删除")}
                    onPress={() => {
                      deleteCard(dialog.cardId!);
                      setDialog({ kind: "none" });
                    }}
                  />
                </View>
              ) : null}
              {dialog.kind === "section" && dialog.sectionId ? (
                <View style={{ flex: 1, flexDirection: "row" }}>
                  <ActionButton
                    theme={theme}
                    danger
                    disabled={dialog.locked}
                    label={dialog.locked ? L("Locked", "已锁定") : L("Dissolve section", "解散分区")}
                    onPress={() => {
                      const removeId = dialog.sectionId!;
                      update((b) => ({ ...b, sections: (b.sections ?? []).filter((s) => s.id !== removeId) }), L("Dissolve section", "解散主题分区"));
                      setDialog({ kind: "none" });
                    }}
                  />
                </View>
              ) : null}

              <ActionButton theme={theme} label={L("Cancel", "取消")} onPress={() => setDialog({ kind: "none" })} />
              <ActionButton
                theme={theme}
                primary
                danger={dialog.kind === "reset"}
                disabled={
                  (dialog.kind === "workspace" && (dialog.busy || !dialog.title.trim())) ||
                  (dialog.kind === "section" && !dialog.title.trim()) ||
                  (dialog.kind === "dispatch" && (dialog.busy || !dialog.task.trim())) ||
                  (dialog.kind === "card" &&
                    (Boolean(dialog.uploadingImage) ||
                      (dialog.cardKind === "image"
                        ? !dialog.imageId && !dialog.url.trim()
                        : !dialog.text.trim() &&
                          !dialog.title.trim() &&
                          !(dialog.cardKind === "link" && dialog.url.trim()) &&
                          !(dialog.cardKind === "file" && dialog.filePath.trim()))))
                }
                label={
                  dialog.kind === "workspace"
                    ? dialog.busy
                      ? L("Creating…", "创建中…")
                      : L("Create", "创建")
                    : dialog.kind === "dispatch"
                      ? dialog.busy
                        ? L("Dispatching…", "派发中…")
                        : L("Dispatch task", "派发任务")
                      : dialog.kind === "reset"
                        ? L("Confirm reset", "确认重置")
                        : L("Save", "保存")
                }
                onPress={() => {
                  if (dialog.kind === "card") {
                    const now = new Date().toISOString();
                    if (dialog.cardId) {
                      const id = dialog.cardId;
                      update(
                        (b) => ({
                          ...b,
                          cards: b.cards.map((x) => {
                            if (x.id !== id) return x;
                            const imageChanged = dialog.cardKind === "image" && dialog.imageId !== (x.imageId ?? null);
                            return {
                              ...x,
                              kind: dialog.cardKind,
                              title: dialog.title.trim() || null,
                              text: dialog.text.trim(),
                              url: dialog.url.trim() || null,
                              filePath: dialog.filePath.trim() || null,
                              imageId: dialog.cardKind === "image" ? dialog.imageId : null,
                              imageWidth: dialog.cardKind === "image" ? dialog.imageWidth : null,
                              imageHeight: dialog.cardKind === "image" ? dialog.imageHeight : null,
                              size: imageChanged
                                ? computeImageCardSize(dialog.imageWidth, dialog.imageHeight, { hasCaption: Boolean(dialog.text.trim()) })
                                : x.size,
                              color: dialog.color,
                              done: dialog.done,
                              locked: dialog.locked,
                              updatedAt: now,
                            };
                          }),
                        }),
                        L("Edit card", "编辑卡片"),
                      );
                    } else {
                      const created: Card = {
                        id: newId("c"),
                        kind: dialog.cardKind,
                        title: dialog.title.trim() || null,
                        text: dialog.text.trim(),
                        url: dialog.url.trim() || null,
                        filePath: dialog.filePath.trim() || null,
                        imageId: dialog.cardKind === "image" ? dialog.imageId : null,
                        imageWidth: dialog.cardKind === "image" ? dialog.imageWidth : null,
                        imageHeight: dialog.cardKind === "image" ? dialog.imageHeight : null,
                        size:
                          dialog.cardKind === "image"
                            ? computeImageCardSize(dialog.imageWidth, dialog.imageHeight, { hasCaption: Boolean(dialog.text.trim()) })
                            : null,
                        color: dialog.color,
                        done: dialog.done,
                        locked: dialog.locked || undefined,
                        workspaceId: dialog.target.workspaceId,
                        agentId: null,
                        pos: dialog.target.pos,
                        createdBy: "user",
                        source: "user",
                        createdAt: now,
                        updatedAt: now,
                      };
                      update(
                        (b) => ({ ...b, cards: [...b.cards, created] }),
                        L(`New ${cardKindMeta(dialog.cardKind, isZh).label}`, `新建${cardKindMeta(dialog.cardKind, isZh).label}`),
                      );
                      setSelectedCardId(created.id);
                    }
                    setDialog({ kind: "none" });
                  } else if (dialog.kind === "workspace") {
                    setDialog({ ...dialog, busy: true });
                    createWorkspace({ projectId, title: dialog.title.trim(), pos: dialog.pos })
                      .then(() => {
                        setDialog({ kind: "none" });
                        toast.show(L("Workspace created", "工作区已创建"), { variant: "success" });
                        refresh();
                      })
                      .catch((e: unknown) => {
                        toast.error(L(`Create failed: ${e instanceof Error ? e.message : String(e)}`, `创建失败：${e instanceof Error ? e.message : String(e)}`));
                        setDialog({ ...dialog, busy: false });
                      });
                  } else if (dialog.kind === "section") {
                    const title = dialog.title.trim();
                    const pickedSet = new Set(dialog.workspaceIds);
                    if (dialog.sectionId) {
                      const id = dialog.sectionId;
                      const placed = layoutRef.current?.sections.find((s) => s.section.id === id);
                      update(
                        (b) => ({
                          ...b,
                          sections: (b.sections ?? []).map((s) =>
                            s.id === id
                              ? {
                                  ...s,
                                  title,
                                  color: dialog.color,
                                  workspaceIds: dialog.workspaceIds,
                                  locked: dialog.locked,
                                  pos: dialog.locked ? (s.pos ?? (placed ? clampWorldPoint({ x: placed.rect.x, y: placed.rect.y }) : null)) : s.pos,
                                }
                              : { ...s, workspaceIds: s.workspaceIds.filter((wid) => !pickedSet.has(wid)) },
                          ),
                        }),
                        L(`Update section "${title}"`, `更新分区「${title}」`),
                      );
                    } else {
                      const created: Section = {
                        id: newId("s"),
                        title,
                        color: dialog.color,
                        workspaceIds: dialog.workspaceIds,
                        collapsed: false,
                        pos: dialog.pos,
                        ...(dialog.locked ? { locked: true } : {}),
                      };
                      update(
                        (b) => ({
                          ...b,
                          sections: [
                            ...(b.sections ?? []).map((s) => ({ ...s, workspaceIds: s.workspaceIds.filter((wid) => !pickedSet.has(wid)) })),
                            created,
                          ],
                        }),
                        L(`New section "${title}"`, `新建分区「${title}」`),
                      );
                    }
                    setDialog({ kind: "none" });
                  } else if (dialog.kind === "dispatch") {
                    setDialog({ ...dialog, busy: true });
                    dispatchTask({
                      projectId,
                      task: dialog.task.trim(),
                      title: dialog.title.trim() || undefined,
                      workspaceId: dialog.workspaceId ?? undefined,
                      newWorkspaceTitle: !dialog.workspaceId && dialog.newWorkspaceTitle.trim() ? dialog.newWorkspaceTitle.trim() : undefined,
                      viaMaster: dialog.viaMaster,
                    })
                      .then((res) => {
                        setDialog({ kind: "none" });
                        toast.show(res.message, { variant: res.accepted ? "success" : "info" });
                        refresh();
                        refreshOrchestration();
                      })
                      .catch((e: unknown) => {
                        toast.error(L(`Dispatch failed: ${e instanceof Error ? e.message : String(e)}`, `派发失败：${e instanceof Error ? e.message : String(e)}`));
                        setDialog({ ...dialog, busy: false });
                      });
                  } else if (dialog.kind === "reset") {
                    update(
                      (b) => ({
                        ...b,
                        ctrlPos: null,
                        regions: Object.fromEntries(Object.entries(b.regions).map(([id, r]) => [id, { ...r, pos: null, locked: false, size: null }])),
                        agentPos: {},
                        sections: b.sections?.map((s) => ({ ...s, pos: null, locked: false })),
                      }),
                      L("Reset layout", "重置布局"),
                    );
                    setDialog({ kind: "none" });
                  }
                }}
              />
            </View>
          </Modal.Content>
        </Modal>

        {/* Full-size Image Lightbox Modal */}
        <ImageLightboxModal
          theme={theme}
          projectId={projectId}
          card={lightboxCard}
          onClose={() => setLightboxCardId(null)}
          onEdit={(id) => {
            setLightboxCardId(null);
            editCard(id);
          }}
          onOpenUrl={openUrl}
        />
      </View>
    );
  };
}

function inputStyle(theme: PluginTheme) {
  return {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
    fontSize: 13,
  };
}

function mdSnippets(L: <T>(en: T, zh: T) => T): readonly { label: string; insert: string; newline?: boolean }[] {
  return [
    { label: "H2", insert: "## ", newline: true },
    { label: "B", insert: L("**bold**", "**重点**") },
    { label: "I", insert: L("*italic*", "*斜体*") },
    { label: L("`code`", "`码`"), insert: "`code`" },
    { label: L("List", "列表"), insert: "- ", newline: true },
    { label: L("Todo", "待办"), insert: "- [ ] ", newline: true },
    { label: L("Quote", "引用"), insert: "> ", newline: true },
    { label: L("Code block", "代码块"), insert: "```\n\n```", newline: true },
  ];
}

function DialogImagePreview({
  theme,
  projectId,
  imageId,
  url,
  width,
  height,
  uploading,
  onPickImage,
  onClearImage,
}: {
  theme: PluginTheme;
  projectId: string;
  imageId: string | null;
  url: string;
  width: number | null;
  height: number | null;
  uploading?: boolean;
  onPickImage(): void;
  onClearImage(): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const { uri, loading } = useCardImageUri(projectId, imageId, url);

  return (
    <View style={{ gap: 8 }}>
      <View
        style={{
          height: 170,
          borderRadius: 10,
          borderWidth: 1,
          borderStyle: uri ? "solid" : "dashed",
          borderColor: uri ? c.border : withAlpha(c.accent, 0.55),
          backgroundColor: c.surface0,
          overflow: "hidden",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {uploading || loading ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>
            {uploading ? L("Uploading image…", "正在保存图片…") : L("Loading preview…", "加载预览中…")}
          </Text>
        ) : uri ? (
          <Image source={{ uri }} resizeMode="contain" style={{ width: "100%", height: "100%" }} />
        ) : (
          <View style={{ alignItems: "center", gap: 6, paddingHorizontal: 16 }}>
            <Icon name="ImagePlus" size={24} color={c.accent} />
            <Text style={{ color: c.foregroundMuted, fontSize: 12, textAlign: "center" }}>
              {Platform.OS === "web"
                ? L("Choose a local image, paste an image URL, or drag images directly onto the canvas", "选择本地图片、填写图片链接，或直接将图片拖到画布中")
                : L("Enter an image URL below to place an image on the canvas", "在下方输入图片链接即可在画布上放置图片")}
            </Text>
          </View>
        )}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {Platform.OS === "web" ? (
          <Pressable
            accessibilityRole="button"
            disabled={uploading}
            onPress={onPickImage}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c.accent,
                backgroundColor: withAlpha(c.accent, 0.14),
                opacity: uploading ? 0.5 : 1,
              },
              webCursor(uploading ? "default" : "pointer"),
            ]}
          >
            <Icon name="Upload" size={13} color={c.accent} />
            <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>
              {imageId ? L("Replace image", "更换图片") : L("Choose local image", "选择本地图片")}
            </Text>
          </Pressable>
        ) : null}
        {imageId ? (
          <Pressable
            accessibilityRole="button"
            onPress={onClearImage}
            style={[
              {
                paddingHorizontal: 9,
                paddingVertical: 6,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c.border,
                backgroundColor: c.surface1,
              },
              webCursor("pointer"),
            ]}
          >
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{L("Clear", "清除")}</Text>
          </Pressable>
        ) : null}
        <View style={{ flex: 1 }} />
        {width && height ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>
            {width} × {height}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function ImageLightboxModal({
  theme,
  projectId,
  card,
  onClose,
  onEdit,
  onOpenUrl,
}: {
  theme: PluginTheme;
  projectId: string;
  card: Card | null;
  onClose(): void;
  onEdit(cardId: string): void;
  onOpenUrl(url: string): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const { uri, loading } = useCardImageUri(projectId, card?.imageId, card?.url);

  return (
    <Modal
      title={card?.title || L("Image preview", "查看图片")}
      open={Boolean(card)}
      onOpenChange={(o) => !o && onClose()}
    >
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}>
        <View
          style={{
            height: 440,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.surface0,
            overflow: "hidden",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {uri ? (
            <Image source={{ uri }} resizeMode="contain" style={{ width: "100%", height: "100%" }} />
          ) : (
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
              {loading ? L("Loading image…", "正在加载图片…") : L("Image unavailable", "图片暂不可用")}
            </Text>
          )}
        </View>
        {card?.text ? (
          <Text style={{ color: c.foreground, fontSize: 13, lineHeight: 19 }}>{card.text}</Text>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          {card?.imageWidth && card?.imageHeight ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
              {card.imageWidth} × {card.imageHeight}
            </Text>
          ) : null}
          <View style={{ flex: 1 }} />
          {card?.url ? (
            <ActionButton theme={theme} label={L("Open URL", "打开链接")} onPress={() => onOpenUrl(card.url!)} />
          ) : null}
          {card ? (
            <ActionButton theme={theme} label={L("Edit", "编辑")} onPress={() => onEdit(card.id)} />
          ) : null}
          <ActionButton theme={theme} primary label={L("Close", "关闭")} onPress={onClose} />
        </View>
      </Modal.Content>
    </Modal>
  );
}

function CardDialogBody({
  theme,
  projectId,
  dialog,
  onChange,
  onPickImage,
}: {
  theme: PluginTheme;
  projectId: string;
  dialog: Extract<Dialog, { kind: "card" }>;
  onChange(d: Dialog): void;
  onPickImage(): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const meta = cardKindMeta(dialog.cardKind, isZh);
  const [mdTab, setMdTab] = useState<"edit" | "preview">("edit");
  const isNote = dialog.cardKind === "note";
  const isImage = dialog.cardKind === "image";
  const noteSwatch = cardSwatch(theme, dialog.color, "note");
  const snippets = mdSnippets(L);

  const appendSnippet = (snippet: string, needsNewline?: boolean) => {
    const cur = dialog.text;
    const prefix = needsNewline && cur.length > 0 && !cur.endsWith("\n") ? "\n" : "";
    onChange({ ...dialog, text: `${cur}${prefix}${snippet}` });
  };
  return (
    <View style={{ gap: 11 }}>
      {!dialog.cardId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {(["note", "todo", "image", "link", "file"] as const).map((k) => {
            const on = dialog.cardKind === k;
            const kindMeta = cardKindMeta(k, isZh);
            return (
              <Pressable
                key={k}
                accessibilityRole="button"
                onPress={() => onChange({ ...dialog, cardKind: k, color: k === "note" && dialog.color === "default" ? "amber" : dialog.color })}
                style={[
                  {
                    flexGrow: 1,
                    minWidth: 74,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: on ? c.accent : c.border,
                    backgroundColor: on ? withAlpha(c.accent, 0.14) : c.surface0,
                  },
                  webCursor("pointer"),
                ]}
              >
                <Icon name={kindMeta.icon} size={13} color={on ? c.accent : c.foregroundMuted} />
                <Text style={{ color: on ? c.accent : c.foregroundMuted, fontSize: 12, fontWeight: on ? "600" : "400" }}>
                  {kindMeta.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {isImage ? (
        <DialogImagePreview
          theme={theme}
          projectId={projectId}
          imageId={dialog.imageId}
          url={dialog.url}
          width={dialog.imageWidth}
          height={dialog.imageHeight}
          uploading={dialog.uploadingImage}
          onPickImage={onPickImage}
          onClearImage={() => onChange({ ...dialog, imageId: null, imageWidth: null, imageHeight: null })}
        />
      ) : null}

      <Field theme={theme} label={L("Title (optional)", "标题（可选）")}>
        <TextInput
          value={dialog.title}
          placeholder={L("Short title", "简短标题")}
          placeholderTextColor={c.foregroundMuted}
          onChangeText={(title) => onChange({ ...dialog, title })}
          style={inputStyle(theme)}
        />
      </Field>

      {dialog.cardKind === "file" ? (
        <Field theme={theme} label={L("File path", "文件路径")}>
          <TextInput
            autoFocus
            autoCapitalize="none"
            value={dialog.filePath}
            placeholder={L("e.g. results/gnr_hash_v2.csv", "例如：results/gnr_hash_v2.csv")}
            placeholderTextColor={c.foregroundMuted}
            onChangeText={(filePath) => onChange({ ...dialog, filePath })}
            style={inputStyle(theme)}
          />
        </Field>
      ) : null}

      {isNote ? (
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>
              {L("Content (Markdown supported)", "内容（支持 Markdown）")}
            </Text>
            <View style={{ flexDirection: "row", backgroundColor: c.surface0, borderRadius: 7, padding: 2, borderWidth: 1, borderColor: c.border }}>
              {(
                [
                  { id: "edit", label: L("Edit", "编辑") },
                  { id: "preview", label: L("Preview", "预览") },
                ] as const
              ).map((tab) => {
                const on = mdTab === tab.id;
                return (
                  <Pressable
                    key={tab.id}
                    accessibilityRole="button"
                    onPress={() => setMdTab(tab.id)}
                    style={[
                      {
                        paddingHorizontal: 9,
                        paddingVertical: 3,
                        borderRadius: 5,
                        backgroundColor: on ? c.surface2 : "transparent",
                      },
                      webCursor("pointer"),
                    ]}
                  >
                    <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 11, fontWeight: on ? "600" : "400" }}>
                      {tab.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {mdTab === "edit" ? (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                {snippets.map((s) => (
                  <Pressable
                    key={s.label}
                    accessibilityRole="button"
                    onPress={() => appendSnippet(s.insert, s.newline)}
                    style={[
                      {
                        paddingHorizontal: 7,
                        paddingVertical: 3,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: c.border,
                        backgroundColor: c.surface0,
                      },
                      webCursor("pointer"),
                    ]}
                  >
                    <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "500" }}>{s.label}</Text>
                  </Pressable>
                ))}
              </View>
              <TextInput
                autoFocus
                multiline
                value={dialog.text}
                placeholder={meta.placeholder}
                placeholderTextColor={c.foregroundMuted}
                onChangeText={(text) => onChange({ ...dialog, text })}
                style={[inputStyle(theme), { minHeight: 140, textAlignVertical: "top" as const }]}
              />
            </>
          ) : (
            <View
              style={{
                minHeight: 140,
                padding: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: noteSwatch.border,
                backgroundColor: noteSwatch.bg,
              }}
            >
              {dialog.text.trim() ? (
                <NoteMarkdown
                  theme={theme}
                  text={dialog.text}
                  accentColor={noteSwatch.strip}
                  onToggleTask={(lineIndex) => onChange({ ...dialog, text: toggleMarkdownTaskLine(dialog.text, lineIndex) })}
                />
              ) : (
                <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>
                  {L('(Nothing yet — switch back to "Edit" to write Markdown)', "（暂无内容，切回「编辑」输入 Markdown）")}
                </Text>
              )}
            </View>
          )}
        </View>
      ) : (
        <Field
          theme={theme}
          label={
            dialog.cardKind === "link"
              ? L("Description", "说明")
              : dialog.cardKind === "file" || dialog.cardKind === "image"
                ? L("Caption / Notes (optional)", "备注说明（可选）")
                : L("Content", "内容")
          }
        >
          <TextInput
            autoFocus={dialog.cardKind !== "file" && dialog.cardKind !== "image"}
            value={dialog.text}
            placeholder={meta.placeholder}
            placeholderTextColor={c.foregroundMuted}
            onChangeText={(text) => onChange({ ...dialog, text })}
            style={inputStyle(theme)}
          />
        </Field>
      )}

      {dialog.cardKind === "link" || dialog.cardKind === "image" ? (
        <Field
          theme={theme}
          label={dialog.cardKind === "image" ? L("Image URL (optional if uploaded)", "图片网址（上传本地图片时可留空）") : L("URL", "网址")}
        >
          <TextInput
            value={dialog.url}
            autoCapitalize="none"
            placeholder="https://"
            placeholderTextColor={c.foregroundMuted}
            onChangeText={(url) => onChange({ ...dialog, url })}
            style={inputStyle(theme)}
          />
        </Field>
      ) : null}

      {dialog.cardKind === "todo" ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: dialog.done }}
          onPress={() => onChange({ ...dialog, done: !dialog.done })}
          style={[{ flexDirection: "row", gap: 8, alignItems: "center" }, webCursor("pointer")]}
        >
          <View
            style={{
              width: 17,
              height: 17,
              borderRadius: 5,
              borderWidth: 1.5,
              borderColor: dialog.done ? c.statusSuccess : c.foregroundMuted,
              backgroundColor: dialog.done ? c.statusSuccess : "transparent",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {dialog.done ? <Icon name="Check" size={11} color={c.accentForeground} /> : null}
          </View>
          <Text style={{ color: c.foreground, fontSize: 13 }}>{L("Mark as completed", "标记为已完成")}</Text>
        </Pressable>
      ) : null}

      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: dialog.locked }}
        onPress={() => onChange({ ...dialog, locked: !dialog.locked })}
        style={[{ flexDirection: "row", gap: 8, alignItems: "center" }, webCursor("pointer")]}
      >
        <View
          style={{
            width: 17,
            height: 17,
            borderRadius: 5,
            borderWidth: 1.5,
            borderColor: dialog.locked ? c.accent : c.foregroundMuted,
            backgroundColor: dialog.locked ? c.accent : "transparent",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {dialog.locked ? <Icon name="Lock" size={10} color={c.accentForeground} /> : null}
        </View>
        <Text style={{ color: c.foreground, fontSize: 13 }}>
          {L("Lock card position (prevent dragging & resizing)", "锁定卡片位置（禁止拖动与调整大小）")}
        </Text>
      </Pressable>

      <Field theme={theme} label={L("Card color", "卡片配色")}>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {CARD_COLORS.map((col) => {
            const sw = cardSwatch(theme, col, dialog.cardKind);
            const active = dialog.color === col;
            return (
              <Pressable
                key={col}
                accessibilityRole="button"
                onPress={() => onChange({ ...dialog, color: col })}
                style={[
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    borderRadius: 999,
                    borderWidth: active ? 1.5 : 1,
                    borderColor: active ? c.foreground : sw.border,
                    backgroundColor: sw.bg,
                  },
                  webCursor("pointer"),
                ]}
              >
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: col === "default" ? c.foregroundMuted : sw.swatch }} />
                <Text style={{ color: c.foreground, fontSize: 11 }}>{swatchLabel(col, isZh)}</Text>
              </Pressable>
            );
          })}
        </View>
      </Field>

      <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>
        {isImage
          ? L(
              "Tip: Drag image files from your desktop directly onto the canvas, paste screenshots with Ctrl/Cmd+V, double-click an image card to view full size, or drag its corner handle to resize proportionally.",
              "提示：支持直接从桌面拖拽图片到画布放置，也可在画布按 Ctrl/Cmd+V 粘贴截图；双击已选图片可查看大图，拖动右下角手柄可等比缩放。",
            )
          : L(
              "Tip: Double-click a selected note/todo to edit inline, drag the bottom-right handle to resize, or click the link icon on the toolbar to connect elements.",
              "提示：选中便签/待办后双击可直接内联编辑，拖动右下角手柄可调整大小，点工具条连线图标可与其他元素建立自由连线。",
            )}
      </Text>
    </View>
  );
}

function SectionDialogBody({
  theme,
  dialog,
  workspaces,
  onChange,
}: {
  theme: PluginTheme;
  dialog: Extract<Dialog, { kind: "section" }>;
  workspaces: { id: string; name: string }[];
  onChange(d: Dialog): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const toggleWs = (id: string) => {
    const has = dialog.workspaceIds.includes(id);
    onChange({
      ...dialog,
      workspaceIds: has ? dialog.workspaceIds.filter((x) => x !== id) : [...dialog.workspaceIds, id],
    });
  };
  return (
    <View style={{ gap: 12 }}>
      <Field theme={theme} label={L("Section name", "分区名称")}>
        <TextInput
          autoFocus
          value={dialog.title}
          placeholder={L("e.g. ASPLOS revision", "例如：ASPLOS 审稿修改")}
          placeholderTextColor={c.foregroundMuted}
          onChangeText={(title) => onChange({ ...dialog, title })}
          style={inputStyle(theme)}
        />
      </Field>
      <Field theme={theme} label={L("Section color", "分区色调")}>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {CARD_COLORS.map((col) => {
            const sw = cardSwatch(theme, col);
            const active = dialog.color === col;
            return (
              <Pressable
                key={col}
                accessibilityRole="button"
                onPress={() => onChange({ ...dialog, color: col })}
                style={[
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                    borderRadius: 999,
                    borderWidth: active ? 1.5 : 1,
                    borderColor: active ? c.foreground : sw.border,
                    backgroundColor: sw.bg,
                  },
                  webCursor("pointer"),
                ]}
              >
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: col === "default" ? c.foregroundMuted : sw.swatch }} />
                <Text style={{ color: c.foreground, fontSize: 11 }}>{swatchLabel(col, isZh)}</Text>
              </Pressable>
            );
          })}
        </View>
      </Field>
      <Field theme={theme} label={L(`Included workspaces (${dialog.workspaceIds.length})`, `包含工作区 (${dialog.workspaceIds.length})`)}>
        <ScrollView style={{ maxHeight: 180, borderWidth: 1, borderColor: c.border, borderRadius: 10, backgroundColor: c.surface0 }}>
          {workspaces.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12, padding: 12 }}>
              {L("No active workspaces available", "当前没有可选的活跃工作区")}
            </Text>
          ) : (
            workspaces.map((w) => {
              const on = dialog.workspaceIds.includes(w.id);
              return (
                <Pressable
                  key={w.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggleWs(w.id)}
                  style={[
                    { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.5) },
                    webCursor("pointer"),
                  ]}
                >
                  <View
                    style={{
                      width: 15,
                      height: 15,
                      borderRadius: 4,
                      borderWidth: 1.5,
                      borderColor: on ? c.accent : c.foregroundMuted,
                      backgroundColor: on ? c.accent : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {on ? <Icon name="Check" size={10} color={c.accentForeground} /> : null}
                  </View>
                  <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, flex: 1 }}>
                    {w.name}
                  </Text>
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </Field>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: dialog.locked }}
        onPress={() => onChange({ ...dialog, locked: !dialog.locked })}
        style={[{ flexDirection: "row", gap: 8, alignItems: "center" }, webCursor("pointer")]}
      >
        <View
          style={{
            width: 17,
            height: 17,
            borderRadius: 5,
            borderWidth: 1.5,
            borderColor: dialog.locked ? c.accent : c.foregroundMuted,
            backgroundColor: dialog.locked ? c.accent : "transparent",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {dialog.locked ? <Icon name="Lock" size={10} color={c.accentForeground} /> : null}
        </View>
        <Text style={{ color: c.foreground, fontSize: 13 }}>
          {L("Lock section position (prevent dragging & dissolving)", "锁定分区位置（禁止拖动与解散）")}
        </Text>
      </Pressable>
    </View>
  );
}

function DispatchDialogBody({
  theme,
  dialog,
  workspaces,
  onChange,
}: {
  theme: PluginTheme;
  dialog: Extract<Dialog, { kind: "dispatch" }>;
  workspaces: { id: string; name: string }[];
  onChange(d: Dialog): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  return (
    <View style={{ gap: 12 }}>
      <Field theme={theme} label={L("Dispatch mode", "派发方式")}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {[
            { viaMaster: true, title: L("Orchestrate via Master", "通过 Master 编排"), hint: L("Recommended · Globally tracked", "推荐 · 纳入全局追踪") },
            { viaMaster: false, title: L("Launch Main directly", "直接启动 Main"), hint: L("Create and run immediately", "立即创建并执行") },
          ].map((opt) => {
            const on = dialog.viaMaster === opt.viaMaster;
            return (
              <Pressable
                key={opt.title}
                accessibilityRole="button"
                onPress={() => onChange({ ...dialog, viaMaster: opt.viaMaster })}
                style={[
                  {
                    flex: 1,
                    padding: 9,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: on ? c.accent : c.border,
                    backgroundColor: on ? withAlpha(c.accent, 0.14) : c.surface0,
                    gap: 2,
                  },
                  webCursor("pointer"),
                ]}
              >
                <Text style={{ color: on ? c.accent : c.foreground, fontSize: 12.5, fontWeight: "600" }}>{opt.title}</Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{opt.hint}</Text>
              </Pressable>
            );
          })}
        </View>
      </Field>

      <Field theme={theme} label={L("Target workspace", "目标工作区")}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => onChange({ ...dialog, workspaceId: null })}
            style={[
              {
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: dialog.workspaceId === null ? c.accent : c.border,
                backgroundColor: dialog.workspaceId === null ? withAlpha(c.accent, 0.14) : c.surface0,
              },
              webCursor("pointer"),
            ]}
          >
            <Text style={{ color: dialog.workspaceId === null ? c.accent : c.foregroundMuted, fontSize: 12 }}>
              {L("+ New workspace", "+ 新建工作区")}
            </Text>
          </Pressable>
          {workspaces.map((w) => {
            const on = dialog.workspaceId === w.id;
            return (
              <Pressable
                key={w.id}
                accessibilityRole="button"
                onPress={() => onChange({ ...dialog, workspaceId: w.id })}
                style={[
                  {
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: on ? c.accent : c.border,
                    backgroundColor: on ? withAlpha(c.accent, 0.14) : c.surface0,
                  },
                  webCursor("pointer"),
                ]}
              >
                <Text numberOfLines={1} style={{ color: on ? c.accent : c.foregroundMuted, fontSize: 12, maxWidth: 160 }}>
                  {w.name}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </Field>

      {!dialog.workspaceId ? (
        <Field theme={theme} label={L("New workspace name (optional)", "新工作区名称（可选）")}>
          <TextInput
            value={dialog.newWorkspaceTitle}
            placeholder={L("Leave blank to auto-name from task title", "留空则按任务标题自动命名")}
            placeholderTextColor={c.foregroundMuted}
            onChangeText={(newWorkspaceTitle) => onChange({ ...dialog, newWorkspaceTitle })}
            style={inputStyle(theme)}
          />
        </Field>
      ) : null}

      <Field theme={theme} label={L("Task title (optional)", "任务标题（可选）")}>
        <TextInput
          value={dialog.title}
          placeholder={L("e.g. Add NUMA binding ablation", "例如：补充 NUMA 绑定对照实验")}
          placeholderTextColor={c.foregroundMuted}
          onChangeText={(title) => onChange({ ...dialog, title })}
          style={inputStyle(theme)}
        />
      </Field>

      <Field theme={theme} label={L("Task instructions", "任务说明")}>
        <TextInput
          autoFocus
          multiline
          value={dialog.task}
          placeholder={L("Describe goal, scope, acceptance criteria, and expected report…", "写清目标、范围、完成标准与需要回报的内容…")}
          placeholderTextColor={c.foregroundMuted}
          onChangeText={(task) => onChange({ ...dialog, task })}
          style={[inputStyle(theme), { minHeight: 100, textAlignVertical: "top" as const }]}
        />
      </Field>
    </View>
  );
}

function Message({ theme, text }: { theme: PluginTheme; text: string }) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, textAlign: "center" }}>{text}</Text>
    </View>
  );
}
