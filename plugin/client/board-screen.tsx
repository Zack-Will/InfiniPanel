import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginOpenScreenInput, PluginScreenProps } from "@getpaseo/plugin/client";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import {
  inboxActionRpc,
  inboxListRpc,
  inboxMarkReadRpc,
  masterDispatchRpc,
  masterOrganizeRpc,
  sidecarReportsRpc,
  sidecarRunNowRpc,
  sidecarStatusRpc,
  type InboxItem,
  type SidecarReport,
  type SidecarStatus,
} from "../shared/contracts";
import {
  prefsGetRpc,
  prefsSetRpc,
  workspaceCreateRpc,
  type Board,
  type Card,
  type CardColor,
  type CardKind,
  type Point,
  type Section,
} from "../shared/model";
import { masterStartRpc, masterStatusRpc, type MasterStatus } from "../shared/orchestration";
import { ArchiveView, BandLabelView, CardView, ControlZone, RegionView, SectionView, VisualLinksLayer } from "./elements";
import {
  AgentChangeToast,
  CompactBottomBar,
  FloatingTopBar,
  FloatingZoomPill,
  Minimap,
  OrganizeMenu,
  QuickSearchModal,
  type DockItemKind,
} from "./floating-chrome";
import { ImportWizard } from "./import-wizard";
import { InboxDrawer, type InboxTab } from "./inbox-drawer";
import {
  CARD_SIZE,
  computeLayout,
  computeVisualLinks,
  freeSpot,
  regionAt,
  trayWorkspaces,
  type CanvasLayout,
  type Rect,
} from "./layout";
import { CompactFocusView, OutlineView } from "./outline-view";
import { ProjectSettingsModal } from "./settings-screen";
import { CARD_COLORS, CARD_KIND_META, cardSwatch, withAlpha } from "./theme-tokens";
import { useBoard } from "./use-board";
import { Viewport, type ViewportHandle, type ViewState, type ZoomLevel } from "./viewport";
import { attachCanvasHotkeys, webCursor } from "./web";

function clampPoint(p: Point): Point {
  return { x: Math.max(0, Math.round(p.x)), y: Math.max(0, Math.round(p.y)) };
}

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
      color: CardColor;
      done: boolean;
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

/** Placement of a new or moved card: inside the region under it, else free on the canvas. */
function placeCard(layout: CanvasLayout, world: Point, kind: CardKind): Pick<Card, "workspaceId" | "pos"> {
  const size = CARD_SIZE[kind] ?? CARD_SIZE.note;
  const probe = { x: world.x + Math.min(size.w / 2, 60), y: world.y + 14 };
  const region = regionAt(layout, probe);
  if (region) {
    return { workspaceId: region.workspace.id, pos: clampPoint({ x: world.x - region.lane.x, y: world.y - region.lane.y }) };
  }
  return { workspaceId: null, pos: clampPoint(world) };
}

function nextSlotInRegion(board: Board, workspaceId: string): Point {
  const existing = board.cards.filter((c) => c.workspaceId === workspaceId);
  return { x: 0, y: existing.length * 108 };
}

export function createBoardScreen(openScreen: (input: PluginOpenScreenInput) => void) {
  return function BoardScreen({ theme, params, navigation, host, layout: hostLayout }: PluginScreenProps) {
    const projectId = params.projectId ?? "";
    const c = theme.colors;
    const toast = useToast();
    const state = useBoard(projectId);
    const { board, snapshot, error, update, undo, revert, refresh } = state;

    const viewport = useRef<ViewportHandle>(null);
    const [viewMode, setViewMode] = useState<"canvas" | "outline">("canvas");
    const [focusWsId, setFocusWsId] = useState<string | null>(null);
    const [zoom, setZoom] = useState<ZoomLevel>("mid");
    const [scale, setScale] = useState(0.85);
    const [viewState, setViewState] = useState<ViewState>({ x: 40, y: 88, scale: 0.85 });
    const [minimapOpen, setMinimapOpen] = useState(false);
    const [showWires, setShowWires] = useState(false);

    const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
    const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);

    const [wizardOpen, setWizardOpen] = useState(false);
    const [organizeOpen, setOrganizeOpen] = useState(false);
    const [inboxOpen, setInboxOpen] = useState(false);
    const [inboxTab, setInboxTab] = useState<InboxTab>("inbox");
    const [searchOpen, setSearchOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [compactAddOpen, setCompactAddOpen] = useState(false);
    const [compactOrganizeOpen, setCompactOrganizeOpen] = useState(false);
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

    const layout: CanvasLayout | null = useMemo(() => (board && snapshot ? computeLayout(board, snapshot) : null), [board, snapshot]);
    const layoutRef = useRef(layout);
    layoutRef.current = layout;
    const hasLayout = layout !== null;
    const tray = useMemo(() => (board && snapshot ? trayWorkspaces(board, snapshot) : []), [board, snapshot]);

    // Remember this project and restore its last view.
    useEffect(() => {
      if (!projectId) return;
      viewReady.current = "pending";
      setSelectedCardId(null);
      setSelectedRegionId(null);
      setFocusWsId(null);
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
    }, [projectId, getPrefs, setPrefs]);

    // First visit without a saved view: fit once when layout first arrives (no reset on 4s polls).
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
        if (viewReady.current === "pending") return;
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => void setPrefs({ view: { projectId, view: next } }).catch(() => undefined), 900);
      },
      [projectId, setPrefs],
    );

    // Poll orchestration status (Master, Sidecar, Inbox) only while app is active.
    const refreshOrchestration = useCallback(() => {
      if (!projectId) return;
      getMaster({ projectId })
        .then((m) => {
          setMaster(m);
          setMasterError(null);
        })
        .catch((e: unknown) => setMasterError(`编排模块不可用：${e instanceof Error ? e.message : String(e)}`));
      getSidecar({ projectId })
        .then((s) => setSidecar(s))
        .catch(() => undefined);
      getInbox({ projectId, includeRead: true })
        .then((res) => {
          setInboxItems(res.items);
          setInboxUnread(res.unreadCount);
        })
        .catch(() => undefined);
    }, [projectId, getMaster, getSidecar, getInbox]);

    useEffect(() => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let active = AppState.currentState === "active";
      let stopped = false;
      const loop = () => {
        if (stopped) return;
        if (active) refreshOrchestration();
        timer = setTimeout(loop, 12000);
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
    }, [refreshOrchestration]);

    useEffect(() => {
      if (!inboxOpen || inboxTab !== "sidecar" || !projectId) return;
      getSidecarReports({ projectId, limit: 20 })
        .then((r) => setReports(r.reports))
        .catch(() => undefined);
    }, [inboxOpen, inboxTab, projectId, getSidecarReports]);

    const openAgent = useCallback(
      (agentId: string) => {
        if (navigation) navigation.openAgent({ agentId, serverId: host.id });
        else toast.show("当前 Paseo 版本不支持从插件跳转");
      },
      [navigation, host.id, toast],
    );
    const openWorkspace = useCallback((workspaceId: string) => navigation?.openWorkspace({ workspaceId, serverId: host.id }), [navigation, host.id]);
    const openUrl = useCallback((url: string) => void openExternalUrl(url).catch(() => toast.error("无法打开链接")), [toast]);

    const onStartMaster = useCallback(() => {
      setMasterBusy(true);
      setMasterError(null);
      startMaster({ projectId })
        .then((m) => {
          setMaster(m);
          setMasterBusy(false);
          refresh();
          if (m.agentId) openAgent(m.agentId);
        })
        .catch((e: unknown) => {
          setMasterBusy(false);
          setMasterError(`启动失败：${e instanceof Error ? e.message : String(e)}`);
        });
    }, [projectId, startMaster, openAgent, refresh]);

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
          toast.error(`整理失败：${e instanceof Error ? e.message : String(e)}`);
        });
    }, [projectId, organizeMaster, toast, refreshOrchestration]);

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
          toast.error(`巡检失败：${e instanceof Error ? e.message : String(e)}`);
        });
    }, [projectId, runSidecarNow, toast, refreshOrchestration]);

    // ---------- Drag & drop ----------

    const onDrop = useCallback(
      (key: string, delta: Point) => {
        const current = layoutRef.current;
        if (!current) return;
        if (key === "ctrl") {
          update((b) => ({ ...b, ctrlPos: clampPoint({ x: current.ctrl.x + delta.x, y: current.ctrl.y + delta.y }) }), "移动控制区");
          return;
        }
        if (key.startsWith("sec:")) {
          const secId = key.slice(4);
          const sec = current.sections.find((s) => s.section.id === secId);
          if (!sec) return;
          const pos = clampPoint({ x: sec.rect.x + delta.x, y: sec.rect.y + delta.y });
          update(
            (b) => ({
              ...b,
              sections: (b.sections ?? []).map((s) => (s.id === secId ? { ...s, pos } : s)),
            }),
            `移动分区「${sec.section.title}」`,
          );
          return;
        }
        if (key.startsWith("ws:")) {
          const region = current.regions.find((r) => r.key === key);
          if (!region) return;
          const id = region.workspace.id;
          const pos = clampPoint({ x: region.rect.x + delta.x, y: region.rect.y + delta.y });
          update(
            (b) => ({ ...b, regions: { ...b.regions, [id]: { pos, collapsed: b.regions[id]?.collapsed ?? false } } }),
            `移动「${region.workspace.name}」`,
          );
          return;
        }
        if (key.startsWith("card:")) {
          const placed = current.cards.find((x) => `card:${x.card.id}` === key);
          if (!placed) return;
          const world = { x: placed.rect.x + delta.x, y: placed.rect.y + delta.y };
          const target = placeCard(current, world, placed.card.kind);
          update(
            (b) => ({ ...b, cards: b.cards.map((x) => (x.id === placed.card.id ? { ...x, ...target, updatedAt: new Date().toISOString() } : x)) }),
            "移动卡片",
          );
        }
      },
      [update],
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
        color: cardKind === "note" ? "amber" : "default",
        done: false,
        target,
      });
    }, []);

    const spawnFromDock = useCallback(
      (kind: DockItemKind, world: Point) => {
        const current = layoutRef.current;
        if (!current) return;
        setOrganizeOpen(false);
        setInboxOpen(false);
        if (kind === "workspace") {
          setDialog({ kind: "workspace", title: "", pos: clampPoint({ x: world.x - 180, y: world.y - 24 }), busy: false });
          return;
        }
        if (kind === "section") {
          setDialog({ kind: "section", sectionId: null, title: "", color: "blue", workspaceIds: [], pos: clampPoint({ x: world.x - 210, y: world.y - 40 }) });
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
          color: card.color ?? (card.kind === "note" ? "amber" : "default"),
          done: card.done,
          target: { workspaceId: card.workspaceId, pos: card.pos },
        });
      },
      [board],
    );

    const toggleDone = useCallback(
      (cardId: string) =>
        update(
          (b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId ? { ...x, done: !x.done, updatedAt: new Date().toISOString() } : x)) }),
          "勾选待办",
        ),
      [update],
    );

    const recolorCard = useCallback(
      (cardId: string, color: CardColor) =>
        update(
          (b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId ? { ...x, color, updatedAt: new Date().toISOString() } : x)) }),
          "更改卡片颜色",
        ),
      [update],
    );

    const duplicateCard = useCallback(
      (cardId: string) => {
        const card = board?.cards.find((x) => x.id === cardId);
        if (!card) return;
        const now = new Date().toISOString();
        const copy: Card = {
          ...card,
          id: newId("c"),
          pos: { x: card.pos.x + 24, y: card.pos.y + 24 },
          createdBy: "user",
          source: "user",
          createdAt: now,
          updatedAt: now,
        };
        update((b) => ({ ...b, cards: [...b.cards, copy] }), "复制卡片");
        setSelectedCardId(copy.id);
      },
      [board, update],
    );

    const detachCard = useCallback(
      (cardId: string) => {
        const current = layoutRef.current;
        const placed = current?.cards.find((x) => x.card.id === cardId);
        const worldPos = placed ? clampPoint({ x: placed.rect.x + 20, y: placed.rect.y + 20 }) : { x: 20, y: 320 };
        update(
          (b) => ({
            ...b,
            cards: b.cards.map((x) =>
              x.id === cardId ? { ...x, workspaceId: null, pos: worldPos, updatedAt: new Date().toISOString() } : x,
            ),
          }),
          "移出工作区",
        );
      },
      [update],
    );

    const deleteCard = useCallback(
      (cardId: string) => {
        update((b) => ({ ...b, cards: b.cards.filter((x) => x.id !== cardId) }), "删除卡片");
        setSelectedCardId((cur) => (cur === cardId ? null : cur));
      },
      [update],
    );

    // Region & Section actions
    const toggleRegion = useCallback(
      (id: string) =>
        update((b) => ({ ...b, regions: { ...b.regions, [id]: { pos: b.regions[id]?.pos ?? null, collapsed: !b.regions[id]?.collapsed } } })),
      [update],
    );

    const unpinRegion = useCallback(
      (id: string) =>
        update(
          (b) => ({ ...b, regions: { ...b.regions, [id]: { pos: null, collapsed: b.regions[id]?.collapsed ?? false } } }),
          "取消固定工作区",
        ),
      [update],
    );

    const toggleSection = useCallback(
      (sectionId: string) =>
        update((b) => ({
          ...b,
          sections: (b.sections ?? []).map((s) => (s.id === sectionId ? { ...s, collapsed: !s.collapsed } : s)),
        })),
      [update],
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
      if (selectCard) setSelectedCardId(selectCard);
      setTimeout(() => viewport.current?.focusRect(rect), 40);
    }, []);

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
            regions: Object.fromEntries(Object.entries(b.regions).map(([id, r]) => [id, { ...r, pos: null }])),
            sections: b.sections?.map((s) => ({ ...s, pos: null })),
          }),
          "整理全部",
        ),
      [update],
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
          if (selectedCardId && dialog.kind === "none") deleteCard(selectedCardId);
        },
        onEscape: () => {
          setSelectedCardId(null);
          setSelectedRegionId(null);
          setOrganizeOpen(false);
          setInboxOpen(false);
          setSearchOpen(false);
          setDialog({ kind: "none" });
        },
      });
    }, [state.undoLabel, undo, selectedCardId, dialog.kind, deleteCard]);

    if (!projectId) return <Message theme={theme} text="缺少项目参数，请从项目列表进入。" />;
    if (!board || !snapshot || !layout) return error ? <Message theme={theme} text={`加载失败：${error}`} /> : <Loading />;

    const stats = {
      regions: layout.regions.filter((r) => !r.workspace.archived).length,
      running: layout.regions.filter((r) => !r.workspace.archived && r.workspace.status === "running").length,
      needs: layout.regions.filter((r) => !r.workspace.archived && (r.workspace.status === "needs_input" || r.workspace.status === "failed")).length,
      tray: tray.length,
    };

    const masterAgent = master?.agentId ? (snapshot.agents.find((a) => a.id === master.agentId) ?? null) : null;
    const agentChange = state.agentChanges.at(-1) ?? null;
    const actorName = (actor: string) => {
      const id = actor.slice("agent:".length);
      if (id === master?.agentId || id === board.masterAgentId) return "Master";
      return snapshot.agents.find((a) => a.id === id)?.title ?? "Agent";
    };

    const selectedCard = selectedCardId ? board.cards.find((x) => x.id === selectedCardId) ?? null : null;
    const visualLinks = computeVisualLinks(layout, selectedCardId, showWires);
    const liveWorkspaces = snapshot.workspaces.filter((w) => !w.archived && w.id !== board.controlWorkspaceId);

    const focusedRegion = focusWsId ? layout.regions.find((r) => r.workspace.id === focusWsId) ?? null : null;

    return (
      <View style={{ flex: 1, backgroundColor: c.surface0 }}>
        {/* Compact Focus Mode (wireframes v0.4 §02b) */}
        {hostLayout.compact && focusedRegion ? (
          <CompactFocusView
            theme={theme}
            region={focusedRegion}
            cards={board.cards.filter((x) => x.workspaceId === focusedRegion.workspace.id)}
            onBack={() => setFocusWsId(null)}
            onOpenWorkspace={openWorkspace}
            onOpenAgent={openAgent}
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
                onZoomLevel={setZoom}
                onScale={setScale}
                onViewChange={onViewChange}
                onBackgroundTap={() => {
                  setSelectedCardId(null);
                  setSelectedRegionId(null);
                  setOrganizeOpen(false);
                  setInboxOpen(false);
                }}
              >
                <VisualLinksLayer links={visualLinks} theme={theme} />

                {layout.sections.map((sec) => (
                  <SectionView
                    key={sec.section.id}
                    layout={sec}
                    theme={theme}
                    zoom={zoom}
                    onToggle={toggleSection}
                    onEdit={editSection}
                    onDrop={onDrop}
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
                    highlightedAgentId={selectedCard?.agentId ?? null}
                    compact={hostLayout.compact}
                    onSelect={(id) => {
                      setSelectedRegionId(id);
                      setSelectedCardId(null);
                    }}
                    onDrop={onDrop}
                    onToggle={toggleRegion}
                    onUnpin={unpinRegion}
                    onQuickAddCard={(wsId) => openQuickAddInWorkspace(wsId)}
                    onQuickDispatch={(wsId) => openDispatch(wsId)}
                    onOpenWorkspace={openWorkspace}
                    onOpenAgent={openAgent}
                    onFocusCompact={hostLayout.compact ? (wsId) => setFocusWsId(wsId) : undefined}
                  />
                ))}

                {layout.cards.map((card) => (
                  <CardView
                    key={card.card.id}
                    layout={card}
                    theme={theme}
                    zoom={zoom}
                    selected={selectedCardId === card.card.id}
                    onSelect={(id) => {
                      setSelectedCardId(id);
                      setSelectedRegionId(null);
                    }}
                    onDrop={onDrop}
                    onEdit={editCard}
                    onToggleDone={toggleDone}
                    onOpenUrl={openUrl}
                    onRecolor={recolorCard}
                    onDuplicate={duplicateCard}
                    onDetach={detachCard}
                    onDelete={deleteCard}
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
                  onUnpin={() => update((b) => ({ ...b, ctrlPos: null }), "取消固定控制区")}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onImport={() => setWizardOpen(true)}
                  onStartMaster={onStartMaster}
                  onOpenAgent={openAgent}
                  onDispatchTask={() => openDispatch()}
                  onRunSidecar={onRunSidecar}
                  onOpenReports={() => {
                    setInboxTab("sidecar");
                    setInboxOpen(true);
                  }}
                  onJumpNeeds={jumpToNeeds}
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
                onOpenAgent={openAgent}
                onOpenWorkspace={openWorkspace}
                onStartMaster={onStartMaster}
                onToggleTodo={toggleDone}
                onEditCard={editCard}
                onLocateRect={focusRectOnCanvas}
                onQuickAddCard={(wsId) => openQuickAddInWorkspace(wsId)}
                onQuickDispatch={(wsId) => openDispatch(wsId)}
              />
            )}

            {/* Apple Freeform Floating Top Chrome */}
            <FloatingTopBar
              theme={theme}
              compact={hostLayout.compact}
              projectName={snapshot.project?.name ?? "项目"}
              viewMode={viewMode}
              onChangeViewMode={setViewMode}
              onSwitchProject={() => openScreen({ screenId: "home" })}
              stats={stats}
              onJumpNeeds={jumpToNeeds}
              undoLabel={state.undoLabel}
              onUndo={undo}
              inboxUnread={inboxUnread}
              inboxOpen={inboxOpen}
              onToggleInbox={() => {
                setInboxOpen((v) => !v);
                setOrganizeOpen(false);
              }}
              organizeOpen={organizeOpen}
              onToggleOrganize={() => {
                setOrganizeOpen((v) => !v);
                setInboxOpen(false);
              }}
              onOpenSearch={() => setSearchOpen(true)}
              onOpenSettings={() => setSettingsOpen(true)}
              onDockDrop={onDockDrop}
              onDockTap={onDockTap}
              saving={state.saving}
            />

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
                onMasterOrganize={onMasterOrganize}
                onRequestReset={() => setDialog({ kind: "reset" })}
              />
            ) : null}

            {/* Floating Bottom-Left Zoom Pill (canvas mode) */}
            {viewMode === "canvas" ? (
              <FloatingZoomPill
                theme={theme}
                scale={scale}
                zoom={zoom}
                minimapOpen={minimapOpen}
                compact={hostLayout.compact}
                onZoomOut={() => viewport.current?.zoomBy(1 / 1.25)}
                onZoomIn={() => viewport.current?.zoomBy(1.25)}
                onReset100={() => viewport.current?.zoomTo(1)}
                onFit={() => viewport.current?.fit(layout.bounds)}
                onToggleMinimap={() => setMinimapOpen((v) => !v)}
              />
            ) : null}

            {/* Optional Desktop Minimap */}
            {!hostLayout.compact && viewMode === "canvas" && minimapOpen ? (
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

            {/* Floating Agent Change Toast */}
            <AgentChangeToast
              theme={theme}
              entry={agentChange}
              actorName={agentChange ? actorName(agentChange.actor) : ""}
              compact={hostLayout.compact}
              onRevert={revert}
              onOpenLog={() => {
                setInboxTab("log");
                setInboxOpen(true);
              }}
              onDismiss={state.dismissAgentChange}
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
              onItemAction={(itemId, action) => {
                void runInboxAction({ projectId, itemId, action })
                  .then((r) => {
                    if (r.message) toast.show(r.message, { variant: r.ok ? "success" : "warning" });
                    refresh();
                    refreshOrchestration();
                  })
                  .catch((e: unknown) => toast.error(String(e instanceof Error ? e.message : e)));
              }}
              onOpenAgent={openAgent}
              onLocateWorkspace={(wsId) => {
                const reg = layout.regions.find((r) => r.workspace.id === wsId);
                if (reg) focusRectOnCanvas(reg.rect);
              }}
              onRevertLog={(logId) => {
                revert(logId);
                toast.show("已撤销该操作", { variant: "success" });
              }}
              onRunSidecar={onRunSidecar}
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
          onOpenAgent={openAgent}
        />

        {/* Per-Project Orchestration & Sidecar Settings Modal */}
        <ProjectSettingsModal
          open={settingsOpen}
          theme={theme}
          projectId={projectId}
          projectName={snapshot.project?.name ?? "项目"}
          onClose={() => setSettingsOpen(false)}
          onChanged={refreshOrchestration}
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
            update(() => next, `导入 ${count} 个工作区`);
            setWizardOpen(false);
            toast.show(`已导入 ${count} 个工作区，可随时撤销`, { variant: "success" });
            setTimeout(() => viewport.current?.fit(computeLayout(next, snapshot).bounds), 80);
          }}
        />

        {/* Compact Add Sheet */}
        <Modal title="添加到画布" open={compactAddOpen} onOpenChange={setCompactAddOpen}>
          <Modal.Content contentContainerStyle={{ padding: 16, gap: 8 }}>
            {(
              [
                { kind: "workspace", icon: "FolderPlus", label: "新建工作区", hint: "在项目目录中创建 Paseo 工作区" },
                { kind: "note", icon: "StickyNote", label: "新建便签", hint: "彩色文字备注" },
                { kind: "todo", icon: "CheckSquare", label: "新建待办", hint: "可勾选任务项" },
                { kind: "link", icon: "Link2", label: "新建链接", hint: "外部文档或 PR 地址" },
                { kind: "file", icon: "FileText", label: "新建文件卡片", hint: "标注关键代码或数据文件" },
                { kind: "section", icon: "Layers", label: "新建主题分区", hint: "将多个工作区按主题归组" },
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
        <Modal title="整理画布" open={compactOrganizeOpen} onOpenChange={setCompactOrganizeOpen}>
          <Modal.Content contentContainerStyle={{ padding: 16, gap: 8 }}>
            {[
              { label: "自动对齐全部工作区", hint: "取消工作区固定", run: tidyAll },
              {
                label: board.collapseDone ? "展开已完成工作区" : "收起已完成工作区",
                hint: board.collapseDone ? "已收起" : "展开中",
                run: () => update((b) => ({ ...b, collapseDone: !b.collapseDone })),
              },
              {
                label: board.showArchived ? "隐藏归档区内容" : "显示归档区内容",
                hint: board.showArchived ? "显示中" : "已折叠",
                run: () => update((b) => ({ ...b, showArchived: !b.showArchived })),
              },
              ...(tray.length ? [{ label: `导入已有工作区 (${tray.length})`, hint: "从项目导入", run: () => setWizardOpen(true) }] : []),
              { label: "让 Master 按主题整理", hint: "可撤销", run: onMasterOrganize },
              { label: "重置全部布局", hint: "需确认", danger: true, run: () => setDialog({ kind: "reset" }) },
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
              ? `${dialog.cardId ? "编辑" : "新建"}${CARD_KIND_META[dialog.cardKind].label}`
              : dialog.kind === "workspace"
                ? "新建工作区"
                : dialog.kind === "section"
                  ? dialog.sectionId
                    ? "编辑主题分区"
                    : "新建主题分区"
                  : dialog.kind === "dispatch"
                    ? "派发新任务"
                    : "重置全部布局"
          }
          open={dialog.kind !== "none"}
          onOpenChange={(o) => !o && setDialog({ kind: "none" })}
        >
          <Modal.Content contentContainerStyle={{ padding: 18, gap: 14 }}>
            {dialog.kind === "card" ? (
              <CardDialogBody theme={theme} dialog={dialog} onChange={setDialog} />
            ) : dialog.kind === "workspace" ? (
              <Field theme={theme} label={`在 ${snapshot.project?.name ?? "项目"} 目录下创建一个新的 Paseo 工作区，并以工作区框出现在画布上。`}>
                <TextInput
                  autoFocus
                  value={dialog.title}
                  placeholder="工作区名称，例如：混合页实验"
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
                取消所有工作区、主题分区与控制区的固定位置，全部恢复自动分带排列。所有卡片内容与归属保持不变，操作可撤销。
              </Text>
            ) : null}

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
              {dialog.kind === "card" && dialog.cardId ? (
                <View style={{ flex: 1, flexDirection: "row" }}>
                  <ActionButton
                    theme={theme}
                    danger
                    label="删除"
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
                    label="解散分区"
                    onPress={() => {
                      const removeId = dialog.sectionId!;
                      update((b) => ({ ...b, sections: (b.sections ?? []).filter((s) => s.id !== removeId) }), "解散主题分区");
                      setDialog({ kind: "none" });
                    }}
                  />
                </View>
              ) : null}

              <ActionButton theme={theme} label="取消" onPress={() => setDialog({ kind: "none" })} />
              <ActionButton
                theme={theme}
                primary
                danger={dialog.kind === "reset"}
                disabled={
                  (dialog.kind === "workspace" && (dialog.busy || !dialog.title.trim())) ||
                  (dialog.kind === "section" && !dialog.title.trim()) ||
                  (dialog.kind === "dispatch" && (dialog.busy || !dialog.task.trim())) ||
                  (dialog.kind === "card" &&
                    !dialog.text.trim() &&
                    !dialog.title.trim() &&
                    !(dialog.cardKind === "link" && dialog.url.trim()) &&
                    !(dialog.cardKind === "file" && dialog.filePath.trim()))
                }
                label={
                  dialog.kind === "workspace"
                    ? dialog.busy
                      ? "创建中…"
                      : "创建"
                    : dialog.kind === "dispatch"
                      ? dialog.busy
                        ? "派发中…"
                        : "派发任务"
                      : dialog.kind === "reset"
                        ? "确认重置"
                        : "保存"
                }
                onPress={() => {
                  if (dialog.kind === "card") {
                    const now = new Date().toISOString();
                    if (dialog.cardId) {
                      const id = dialog.cardId;
                      update(
                        (b) => ({
                          ...b,
                          cards: b.cards.map((x) =>
                            x.id === id
                              ? {
                                  ...x,
                                  kind: dialog.cardKind,
                                  title: dialog.title.trim() || null,
                                  text: dialog.text.trim(),
                                  url: dialog.url.trim() || null,
                                  filePath: dialog.filePath.trim() || null,
                                  color: dialog.color,
                                  done: dialog.done,
                                  updatedAt: now,
                                }
                              : x,
                          ),
                        }),
                        "编辑卡片",
                      );
                    } else {
                      const created: Card = {
                        id: newId("c"),
                        kind: dialog.cardKind,
                        title: dialog.title.trim() || null,
                        text: dialog.text.trim(),
                        url: dialog.url.trim() || null,
                        filePath: dialog.filePath.trim() || null,
                        color: dialog.color,
                        done: dialog.done,
                        workspaceId: dialog.target.workspaceId,
                        agentId: null,
                        pos: dialog.target.pos,
                        createdBy: "user",
                        source: "user",
                        createdAt: now,
                        updatedAt: now,
                      };
                      update((b) => ({ ...b, cards: [...b.cards, created] }), `新建${CARD_KIND_META[dialog.cardKind].label}`);
                      setSelectedCardId(created.id);
                    }
                    setDialog({ kind: "none" });
                  } else if (dialog.kind === "workspace") {
                    setDialog({ ...dialog, busy: true });
                    createWorkspace({ projectId, title: dialog.title.trim(), pos: dialog.pos })
                      .then(() => {
                        setDialog({ kind: "none" });
                        toast.show("工作区已创建", { variant: "success" });
                        refresh();
                      })
                      .catch((e: unknown) => {
                        toast.error(`创建失败：${e instanceof Error ? e.message : String(e)}`);
                        setDialog({ ...dialog, busy: false });
                      });
                  } else if (dialog.kind === "section") {
                    const title = dialog.title.trim();
                    const pickedSet = new Set(dialog.workspaceIds);
                    if (dialog.sectionId) {
                      const id = dialog.sectionId;
                      update(
                        (b) => ({
                          ...b,
                          sections: (b.sections ?? []).map((s) =>
                            s.id === id
                              ? { ...s, title, color: dialog.color, workspaceIds: dialog.workspaceIds }
                              : { ...s, workspaceIds: s.workspaceIds.filter((wid) => !pickedSet.has(wid)) },
                          ),
                        }),
                        `更新分区「${title}」`,
                      );
                    } else {
                      const created: Section = {
                        id: newId("s"),
                        title,
                        color: dialog.color,
                        workspaceIds: dialog.workspaceIds,
                        collapsed: false,
                        pos: dialog.pos,
                      };
                      update(
                        (b) => ({
                          ...b,
                          sections: [
                            ...(b.sections ?? []).map((s) => ({ ...s, workspaceIds: s.workspaceIds.filter((wid) => !pickedSet.has(wid)) })),
                            created,
                          ],
                        }),
                        `新建分区「${title}」`,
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
                        toast.error(`派发失败：${e instanceof Error ? e.message : String(e)}`);
                        setDialog({ ...dialog, busy: false });
                      });
                  } else if (dialog.kind === "reset") {
                    update(
                      (b) => ({
                        ...b,
                        ctrlPos: null,
                        regions: Object.fromEntries(Object.entries(b.regions).map(([id, r]) => [id, { ...r, pos: null }])),
                        sections: b.sections?.map((s) => ({ ...s, pos: null })),
                      }),
                      "重置布局",
                    );
                    setDialog({ kind: "none" });
                  }
                }}
              />
            </View>
          </Modal.Content>
        </Modal>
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

function CardDialogBody({
  theme,
  dialog,
  onChange,
}: {
  theme: PluginTheme;
  dialog: Extract<Dialog, { kind: "card" }>;
  onChange(d: Dialog): void;
}) {
  const c = theme.colors;
  const meta = CARD_KIND_META[dialog.cardKind];
  return (
    <View style={{ gap: 11 }}>
      {/* Kind switcher when creating a new card */}
      {!dialog.cardId ? (
        <View style={{ flexDirection: "row", gap: 6 }}>
          {(["note", "todo", "link", "file"] as const).map((k) => {
            const on = dialog.cardKind === k;
            return (
              <Pressable
                key={k}
                accessibilityRole="button"
                onPress={() => onChange({ ...dialog, cardKind: k, color: k === "note" && dialog.color === "default" ? "amber" : dialog.color })}
                style={[
                  {
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 5,
                    paddingVertical: 6,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: on ? c.accent : c.border,
                    backgroundColor: on ? withAlpha(c.accent, 0.14) : c.surface0,
                  },
                  webCursor("pointer"),
                ]}
              >
                <Icon name={CARD_KIND_META[k].icon} size={13} color={on ? c.accent : c.foregroundMuted} />
                <Text style={{ color: on ? c.accent : c.foregroundMuted, fontSize: 12, fontWeight: on ? "600" : "400" }}>
                  {CARD_KIND_META[k].label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <Field theme={theme} label="标题（可选）">
        <TextInput
          value={dialog.title}
          placeholder="简短标题"
          placeholderTextColor={c.foregroundMuted}
          onChangeText={(title) => onChange({ ...dialog, title })}
          style={inputStyle(theme)}
        />
      </Field>

      {dialog.cardKind === "file" ? (
        <Field theme={theme} label="文件路径">
          <TextInput
            autoFocus
            autoCapitalize="none"
            value={dialog.filePath}
            placeholder="例如：results/gnr_hash_v2.csv"
            placeholderTextColor={c.foregroundMuted}
            onChangeText={(filePath) => onChange({ ...dialog, filePath })}
            style={inputStyle(theme)}
          />
        </Field>
      ) : null}

      <Field theme={theme} label={dialog.cardKind === "link" ? "说明" : dialog.cardKind === "file" ? "备注（可选）" : "内容"}>
        <TextInput
          autoFocus={dialog.cardKind !== "file"}
          multiline={dialog.cardKind === "note"}
          value={dialog.text}
          placeholder={meta.placeholder}
          placeholderTextColor={c.foregroundMuted}
          onChangeText={(text) => onChange({ ...dialog, text })}
          style={[inputStyle(theme), dialog.cardKind === "note" ? { minHeight: 92, textAlignVertical: "top" as const } : null]}
        />
      </Field>

      {dialog.cardKind === "link" ? (
        <Field theme={theme} label="网址">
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
          <Text style={{ color: c.foreground, fontSize: 13 }}>标记为已完成</Text>
        </Pressable>
      ) : null}

      {/* Freeform color swatches */}
      <Field theme={theme} label="卡片配色">
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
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
                <Text style={{ color: c.foreground, fontSize: 11 }}>{sw.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </Field>

      <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>
        拖进任意工作区框会自动归属该工作区并停靠在其卡片栏；拖到空白处则为自由卡片。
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
  const toggleWs = (id: string) => {
    const has = dialog.workspaceIds.includes(id);
    onChange({
      ...dialog,
      workspaceIds: has ? dialog.workspaceIds.filter((x) => x !== id) : [...dialog.workspaceIds, id],
    });
  };
  return (
    <View style={{ gap: 12 }}>
      <Field theme={theme} label="分区名称">
        <TextInput
          autoFocus
          value={dialog.title}
          placeholder="例如：ASPLOS 审稿修改"
          placeholderTextColor={c.foregroundMuted}
          onChangeText={(title) => onChange({ ...dialog, title })}
          style={inputStyle(theme)}
        />
      </Field>
      <Field theme={theme} label="分区色调">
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
                <Text style={{ color: c.foreground, fontSize: 11 }}>{sw.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </Field>
      <Field theme={theme} label={`包含工作区 (${dialog.workspaceIds.length})`}>
        <ScrollView style={{ maxHeight: 180, borderWidth: 1, borderColor: c.border, borderRadius: 10, backgroundColor: c.surface0 }}>
          {workspaces.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12, padding: 12 }}>当前没有可选的活跃工作区</Text>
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
  return (
    <View style={{ gap: 12 }}>
      <Field theme={theme} label="派发方式">
        <View style={{ flexDirection: "row", gap: 8 }}>
          {[
            { viaMaster: true, title: "通过 Master 编排", hint: "推荐 · 纳入全局追踪" },
            { viaMaster: false, title: "直接启动 Main", hint: "立即创建并执行" },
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

      <Field theme={theme} label="目标工作区">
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
            <Text style={{ color: dialog.workspaceId === null ? c.accent : c.foregroundMuted, fontSize: 12 }}>+ 新建工作区</Text>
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
        <Field theme={theme} label="新工作区名称（可选）">
          <TextInput
            value={dialog.newWorkspaceTitle}
            placeholder="留空则按任务标题自动命名"
            placeholderTextColor={c.foregroundMuted}
            onChangeText={(newWorkspaceTitle) => onChange({ ...dialog, newWorkspaceTitle })}
            style={inputStyle(theme)}
          />
        </Field>
      ) : null}

      <Field theme={theme} label="任务标题（可选）">
        <TextInput
          value={dialog.title}
          placeholder="例如：补充 NUMA 绑定对照实验"
          placeholderTextColor={c.foregroundMuted}
          onChangeText={(title) => onChange({ ...dialog, title })}
          style={inputStyle(theme)}
        />
      </Field>

      <Field theme={theme} label="任务说明">
        <TextInput
          autoFocus
          multiline
          value={dialog.task}
          placeholder="写清目标、范围、完成标准与需要回报的内容…"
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
