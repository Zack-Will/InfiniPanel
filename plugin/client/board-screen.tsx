import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginOpenScreenInput, PluginScreenProps } from "@getpaseo/plugin/client";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Loading, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { prefsGetRpc, prefsSetRpc, workspaceCreateRpc, type Board, type Card, type CardKind, type Point } from "../shared/model";
import { masterStartRpc, masterStatusRpc, type MasterStatus } from "../shared/orchestration";
import { ArchiveView, BandLabelView, CardView, ControlZone, RegionView } from "./elements";
import { ImportWizard } from "./import-wizard";
import { CARD_SIZE, computeLayout, regionAt, trayWorkspaces, type CanvasLayout } from "./layout";
import { Palette, type PaletteKind } from "./palette";
import { useBoard } from "./use-board";
import { Viewport, type ViewportHandle, type ZoomLevel } from "./viewport";

function clampPoint(p: Point): Point {
  return { x: Math.max(0, Math.round(p.x)), y: Math.max(0, Math.round(p.y)) };
}

function newCardId(): string {
  return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function ToolButton({ theme, label, onPress, primary, disabled }: { theme: PluginTheme; label: string; onPress(): void; primary?: boolean; disabled?: boolean }) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: primary ? c.accent : c.border,
        backgroundColor: primary ? c.accent : c.surface1,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text style={{ color: primary ? c.accentForeground : c.foreground, fontSize: 12, fontWeight: primary ? "600" : "400" }}>{label}</Text>
    </Pressable>
  );
}

function Field({ theme, label, children }: { theme: PluginTheme; label: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      {children}
    </View>
  );
}

type Dialog =
  | { kind: "none" }
  | { kind: "card"; cardId: string; text: string; url: string; done: boolean; isNew: boolean }
  | { kind: "workspace"; title: string; pos: Point | null; busy: boolean }
  | { kind: "reset" };

/** Placement of a new or moved card: inside the region under it, else free on the canvas. */
function placeCard(layout: CanvasLayout, world: Point, kind: CardKind): Pick<Card, "workspaceId" | "pos"> {
  const size = CARD_SIZE[kind];
  const probe = { x: world.x + Math.min(size.w / 2, 60), y: world.y + 14 };
  const region = regionAt(layout, probe);
  if (region) {
    // Lane-relative: a card dropped onto the agent trees snaps into the lane on their right.
    return { workspaceId: region.workspace.id, pos: clampPoint({ x: world.x - region.lane.x, y: world.y - region.lane.y }) };
  }
  return { workspaceId: null, pos: clampPoint(world) };
}

export function createBoardScreen(openScreen: (input: PluginOpenScreenInput) => void) {
  return function BoardScreen({ theme, params, navigation, host, layout: hostLayout }: PluginScreenProps) {
    const projectId = params.projectId ?? "";
    const c = theme.colors;
    const toast = useToast();
    const state = useBoard(projectId);
    const { board, snapshot, error, update } = state;
    const viewport = useRef<ViewportHandle>(null);
    const [zoom, setZoom] = useState<ZoomLevel>("mid");
    const [wizardOpen, setWizardOpen] = useState(false);
    const [dialog, setDialog] = useState<Dialog>({ kind: "none" });
    const [master, setMaster] = useState<MasterStatus | null>(null);
    const [masterError, setMasterError] = useState<string | null>(null);
    const viewReady = useRef<"pending" | "restored" | "fit">("pending");

    const getPrefs = useRpc(prefsGetRpc);
    const setPrefs = useRpc(prefsSetRpc);
    const createWorkspace = useRpc(workspaceCreateRpc);
    const getMaster = useRpc(masterStatusRpc);
    const startMaster = useRpc(masterStartRpc);

    const layout: CanvasLayout | null = useMemo(() => (board && snapshot ? computeLayout(board, snapshot) : null), [board, snapshot]);
    const layoutRef = useRef(layout);
    layoutRef.current = layout;
    const tray = useMemo(() => (board && snapshot ? trayWorkspaces(board, snapshot) : []), [board, snapshot]);

    // Remember this project and restore its last view.
    useEffect(() => {
      if (!projectId) return;
      viewReady.current = "pending";
      void setPrefs({ lastProjectId: projectId }).catch(() => undefined);
      getPrefs({})
        .then((prefs) => {
          const saved = prefs.views[projectId];
          if (saved && viewReady.current === "pending") {
            viewReady.current = "restored";
            viewport.current?.setView(saved);
          }
        })
        .catch(() => undefined);
    }, [projectId, getPrefs, setPrefs]);

    // First visit without a saved view: fit the board. Offer the import wizard once.
    useEffect(() => {
      if (!layout || !board) return;
      if (viewReady.current === "pending") {
        const timer = setTimeout(() => {
          if (viewReady.current !== "pending") return;
          viewReady.current = "fit";
          viewport.current?.fit(layoutRef.current?.bounds ?? layout.bounds);
        }, 400);
        return () => clearTimeout(timer);
      }
      return undefined;
    }, [layout, board]);
    useEffect(() => {
      if (!board || !snapshot) return;
      if (!board.importOffered) {
        if (tray.length > 0) setWizardOpen(true);
        else update((b) => ({ ...b, importOffered: true }));
      }
    }, [board, snapshot, tray.length, update]);

    const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const onViewChange = useCallback(
      (view: { x: number; y: number; scale: number }) => {
        if (viewReady.current === "pending") return;
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => void setPrefs({ view: { projectId, view } }).catch(() => undefined), 900);
      },
      [projectId, setPrefs],
    );

    // Master status (the orchestration module may not be ready; show that instead of failing).
    const refreshMaster = useCallback(() => {
      if (!projectId) return;
      getMaster({ projectId })
        .then((m) => {
          setMaster(m);
          setMasterError(null);
        })
        .catch((e: unknown) => setMasterError(`编排模块不可用：${e instanceof Error ? e.message : String(e)}`));
    }, [projectId, getMaster]);
    useEffect(() => {
      refreshMaster();
      const id = setInterval(refreshMaster, 15000);
      return () => clearInterval(id);
    }, [refreshMaster]);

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
      setMasterError("正在启动 Master…");
      startMaster({ projectId })
        .then((m) => {
          setMaster(m);
          setMasterError(null);
          if (m.agentId) openAgent(m.agentId);
        })
        .catch((e: unknown) => setMasterError(`启动失败：${e instanceof Error ? e.message : String(e)}`));
    }, [projectId, startMaster, openAgent]);

    // ---------- Drops ----------

    const onDrop = useCallback(
      (key: string, delta: Point) => {
        const current = layoutRef.current;
        if (!current) return;
        if (key === "ctrl") {
          update((b) => ({ ...b, ctrlPos: clampPoint({ x: current.ctrl.x + delta.x, y: current.ctrl.y + delta.y }) }), "移动控制区");
          return;
        }
        if (key.startsWith("ws:")) {
          const region = current.regions.find((r) => r.key === key);
          if (!region) return;
          const id = region.workspace.id;
          const pos = clampPoint({ x: region.rect.x + delta.x, y: region.rect.y + delta.y });
          update((b) => ({ ...b, regions: { ...b.regions, [id]: { pos, collapsed: b.regions[id]?.collapsed ?? false } } }), `移动「${region.workspace.name}」`);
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

    const addCard = useCallback(
      (kind: CardKind, world: Point) => {
        const current = layoutRef.current;
        if (!current) return;
        const size = CARD_SIZE[kind];
        const target = placeCard(current, { x: world.x - size.w / 2, y: world.y - 16 }, kind);
        const now = new Date().toISOString();
        const card: Card = { id: newCardId(), kind, text: "", url: null, done: false, agentId: null, createdBy: "user", createdAt: now, updatedAt: now, ...target };
        update((b) => ({ ...b, cards: [...b.cards, card] }), `添加${kind === "note" ? "便签" : kind === "link" ? "链接" : "待办"}`);
        setDialog({ kind: "card", cardId: card.id, text: "", url: "", done: false, isNew: true });
      },
      [update],
    );

    const onPaletteDrop = useCallback(
      (kind: PaletteKind, pageX: number, pageY: number) => {
        const world = viewport.current?.pageToWorld(pageX, pageY);
        if (!world) return;
        if (kind === "workspace") setDialog({ kind: "workspace", title: "", pos: clampPoint({ x: world.x - 170, y: world.y - 20 }), busy: false });
        else addCard(kind, world);
      },
      [addCard],
    );
    const onPaletteTap = useCallback(
      (kind: PaletteKind) => {
        const world = viewport.current?.centerWorld() ?? { x: 0, y: 0 };
        if (kind === "workspace") setDialog({ kind: "workspace", title: "", pos: clampPoint({ x: world.x - 170, y: world.y - 60 }), busy: false });
        else addCard(kind, world);
      },
      [addCard],
    );

    const toggleRegion = useCallback(
      (id: string) => update((b) => ({ ...b, regions: { ...b.regions, [id]: { pos: b.regions[id]?.pos ?? null, collapsed: !b.regions[id]?.collapsed } } })),
      [update],
    );
    const editCard = useCallback(
      (cardId: string) => {
        const card = board?.cards.find((x) => x.id === cardId);
        if (card) setDialog({ kind: "card", cardId, text: card.text, url: card.url ?? "", done: card.done, isNew: false });
      },
      [board],
    );
    const toggleDone = useCallback(
      (cardId: string) => update((b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId ? { ...x, done: !x.done, updatedAt: new Date().toISOString() } : x)) }), "勾选待办"),
      [update],
    );

    const tidy = () =>
      update((b) => ({ ...b, regions: Object.fromEntries(Object.entries(b.regions).map(([id, r]) => [id, { ...r, pos: null }])) }), "整理全部");

    if (!projectId) return <Message theme={theme} text="缺少项目参数，请从项目列表进入。" />;
    if (!board || !snapshot || !layout) return error ? <Message theme={theme} text={`加载失败：${error}`} /> : <Loading />;

    const stats = {
      regions: layout.regions.filter((r) => !r.workspace.archived).length,
      running: layout.regions.filter((r) => r.workspace.status === "running").length,
      needs: layout.regions.filter((r) => r.workspace.status === "needs_input").length,
      tray: tray.length,
    };
    const masterAgent = master?.agentId ? (snapshot.agents.find((a) => a.id === master.agentId) ?? null) : null;
    const agentChange = state.agentChanges.at(-1) ?? null;
    const actorName = (actor: string) => {
      const id = actor.slice("agent:".length);
      if (id === master?.agentId || id === board.masterAgentId) return "Master";
      return snapshot.agents.find((a) => a.id === id)?.title ?? "agent";
    };

    return (
      <View style={{ flex: 1, backgroundColor: c.surface0 }}>
        <View style={{ borderBottomWidth: 1, borderBottomColor: c.border }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, padding: 8, alignItems: "center" }}>
            <Pressable accessibilityRole="button" accessibilityLabel="切换项目" onPress={() => openScreen({ screenId: "home" })} style={{ flexDirection: "row", alignItems: "center", gap: 4, marginRight: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>{snapshot.project?.name ?? "项目"}</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>⇅</Text>
            </Pressable>
            <ToolButton theme={theme} label="−" onPress={() => viewport.current?.zoomBy(1 / 1.25)} />
            <ToolButton theme={theme} label="+" onPress={() => viewport.current?.zoomBy(1.25)} />
            <ToolButton theme={theme} label="适应" onPress={() => viewport.current?.fit(layout.bounds)} />
            <ToolButton theme={theme} label="整理" onPress={tidy} />
            <ToolButton theme={theme} label={board.collapseDone ? "展开已完成" : "收起已完成"} onPress={() => update((b) => ({ ...b, collapseDone: !b.collapseDone }))} />
            <ToolButton theme={theme} label={board.showArchived ? "隐藏归档" : "显示归档"} onPress={() => update((b) => ({ ...b, showArchived: !b.showArchived }))} />
            <ToolButton theme={theme} label={`导入${tray.length ? ` ${tray.length}` : ""}`} onPress={() => setWizardOpen(true)} disabled={!tray.length} />
            {state.undoLabel ? <ToolButton theme={theme} label={`撤销「${state.undoLabel}」`} onPress={state.undo} /> : null}
            <ToolButton theme={theme} label="重置布局" onPress={() => setDialog({ kind: "reset" })} />
          </ScrollView>
        </View>
        {error ? <Text style={{ color: c.statusDanger, fontSize: 12, paddingHorizontal: 10, paddingVertical: 4 }}>{error}</Text> : null}
        {agentChange ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: c.surface2, borderBottomWidth: 1, borderBottomColor: c.border }}>
            <Text style={{ color: c.accent, fontSize: 12 }}>◆</Text>
            <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12 }}>
              {actorName(agentChange.actor)}：{agentChange.label}
            </Text>
            <Pressable accessibilityRole="button" onPress={() => state.revert(agentChange.id)}>
              <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>撤销</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => state.dismissAgentChange(agentChange.id)}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>知道了</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={{ flex: 1, flexDirection: "row" }}>
          <Viewport ref={viewport} background={c.surface0} onZoomLevel={setZoom} onViewChange={onViewChange}>
            {layout.bands.map((band) => (
              <BandLabelView key={band.bucket} band={band} theme={theme} zoom={zoom} />
            ))}
            {layout.archive ? <ArchiveView archive={layout.archive} theme={theme} onToggle={() => update((b) => ({ ...b, showArchived: !b.showArchived }))} /> : null}
            {layout.regions.map((region) => (
              <RegionView
                key={region.key}
                region={region}
                theme={theme}
                zoom={zoom}
                onDrop={onDrop}
                onToggle={toggleRegion}
                onOpenWorkspace={openWorkspace}
                onOpenAgent={openAgent}
              />
            ))}
            {layout.cards.map((card) => (
              <CardView key={card.card.id} layout={card} theme={theme} zoom={zoom} onDrop={onDrop} onEdit={editCard} onToggleDone={toggleDone} onOpenUrl={openUrl} />
            ))}
            <ControlZone
              rect={layout.ctrl}
              theme={theme}
              stats={stats}
              master={master}
              masterAgent={masterAgent}
              masterError={masterError}
              onDrop={onDrop}
              onImport={() => setWizardOpen(true)}
              onStartMaster={onStartMaster}
              onOpenAgent={openAgent}
            />
          </Viewport>
          <Palette theme={theme} compact={hostLayout.compact} onDrop={onPaletteDrop} onTap={onPaletteTap} />
        </View>

        {hostLayout.compact ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 11, textAlign: "center", padding: 6 }}>单指拖动画布 · 双指缩放 · 长按拖动元素</Text>
        ) : null}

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
            toast.show(`已导入 ${count} 个工作区，可在工具栏撤销`, { variant: "success" });
            setTimeout(() => viewport.current?.fit(computeLayout(next, snapshot).bounds), 80);
          }}
        />

        <Modal
          title={dialog.kind === "card" ? (dialog.isNew ? "新卡片" : "编辑卡片") : dialog.kind === "workspace" ? "新建工作区" : "重置布局"}
          open={dialog.kind !== "none"}
          onOpenChange={(o) => !o && setDialog({ kind: "none" })}
        >
          <Modal.Content>
            {dialog.kind === "card" ? (
              <CardForm theme={theme} dialog={dialog} kind={board.cards.find((x) => x.id === dialog.cardId)?.kind ?? "note"} onChange={setDialog} />
            ) : dialog.kind === "workspace" ? (
              <Field theme={theme} label={`在 ${snapshot.project?.name ?? "项目"} 目录下新建一个 Paseo 工作区，它会作为一个分区出现在画布上。`}>
                <TextInput
                  autoFocus
                  value={dialog.title}
                  placeholder="工作区名称，例如：混合页实验"
                  placeholderTextColor={c.foregroundMuted}
                  onChangeText={(title) => setDialog({ ...dialog, title })}
                  style={inputStyle(theme)}
                />
              </Field>
            ) : dialog.kind === "reset" ? (
              <Text style={{ color: c.foreground, fontSize: 13 }}>取消所有工作区和控制区的固定位置，全部按默认布局重新排列。卡片位置不变。可以撤销。</Text>
            ) : null}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
              {dialog.kind === "card" ? (
                <View style={{ flex: 1 }}>
                  <ToolButton
                    theme={theme}
                    label="删除"
                    onPress={() => {
                      update((b) => ({ ...b, cards: b.cards.filter((x) => x.id !== dialog.cardId) }), "删除卡片");
                      setDialog({ kind: "none" });
                    }}
                  />
                </View>
              ) : null}
              <ToolButton theme={theme} label="取消" onPress={() => setDialog({ kind: "none" })} />
              <ToolButton
                theme={theme}
                primary
                disabled={dialog.kind === "workspace" && (dialog.busy || !dialog.title.trim())}
                label={dialog.kind === "workspace" ? (dialog.busy ? "创建中…" : "创建") : dialog.kind === "reset" ? "重置" : "保存"}
                onPress={() => {
                  if (dialog.kind === "card") {
                    const { cardId, text, url, done } = dialog;
                    update(
                      (b) => ({ ...b, cards: b.cards.map((x) => (x.id === cardId ? { ...x, text: text.trim(), url: url.trim() || null, done, updatedAt: new Date().toISOString() } : x)) }),
                      "编辑卡片",
                    );
                    setDialog({ kind: "none" });
                  } else if (dialog.kind === "workspace") {
                    setDialog({ ...dialog, busy: true });
                    createWorkspace({ projectId, title: dialog.title.trim(), pos: dialog.pos })
                      .then(() => {
                        setDialog({ kind: "none" });
                        toast.show("工作区已创建", { variant: "success" });
                        state.refresh();
                      })
                      .catch((e: unknown) => {
                        toast.error(`创建失败：${e instanceof Error ? e.message : String(e)}`);
                        setDialog({ ...dialog, busy: false });
                      });
                  } else if (dialog.kind === "reset") {
                    update((b) => ({ ...b, ctrlPos: null, regions: Object.fromEntries(Object.entries(b.regions).map(([id, r]) => [id, { ...r, pos: null }])) }), "重置布局");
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
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    color: theme.colors.foreground,
    fontSize: 13,
  };
}

function CardForm({
  theme,
  dialog,
  kind,
  onChange,
}: {
  theme: PluginTheme;
  dialog: Extract<Dialog, { kind: "card" }>;
  kind: CardKind;
  onChange(d: Dialog): void;
}) {
  const c = theme.colors;
  return (
    <View style={{ gap: 10 }}>
      <Field theme={theme} label={kind === "link" ? "标题" : kind === "todo" ? "待办内容" : "便签内容"}>
        <TextInput
          autoFocus
          multiline={kind === "note"}
          value={dialog.text}
          onChangeText={(text) => onChange({ ...dialog, text })}
          style={[inputStyle(theme), kind === "note" ? { minHeight: 90, textAlignVertical: "top" as const } : null]}
        />
      </Field>
      {kind === "link" ? (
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
      {kind === "todo" ? (
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: dialog.done }} onPress={() => onChange({ ...dialog, done: !dialog.done })} style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <View style={{ width: 16, height: 16, borderRadius: 4, borderWidth: 1.5, borderColor: dialog.done ? c.statusSuccess : c.foregroundMuted, backgroundColor: dialog.done ? c.statusSuccess : "transparent" }} />
          <Text style={{ color: c.foreground, fontSize: 13 }}>已完成</Text>
        </Pressable>
      ) : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>拖进某个工作区分区，卡片就归属这个工作区，排在它的 agent 右侧；拖到空白处是自由卡片。</Text>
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
