import assert from "node:assert/strict";
import {
  agentSubtreeIds,
  CARD_GAP,
  clampContextMenuPosition,
  computeLayout,
  computeSubtreeMovePositions,
  estimateCardSize,
  hitTestCanvas,
  rectsIntersect,
  trayWorkspaces,
  isOnCanvas,
  regionAt,
  resolveCardPlacement,
  detachedCardWorldPos,
  WORKSPACE_CARD_SIZE,
  G,
} from "../client/layout";
import { arrangeWorkspaceCardPositions, nextCardSlot } from "../shared/card-layout";
import { applyImport } from "../client/import-logic";
import { emptyBoard, CardSchema, RegionSchema, SectionSchema, type Board, type Snapshot, type AgentView, type WorkspaceView, type Card } from "../shared/model";

const ws = (id: string, status: WorkspaceView["status"], extra: Partial<WorkspaceView> = {}): WorkspaceView =>
  ({ id, name: id, status, kind: "local_checkout", directory: "/p", archived: false, createdAt: null, lastActivityAt: "2026-11-05T00:00:00Z", ...extra });
const ag = (id: string, wsId: string, parentId: string | null = null, extra: Partial<AgentView> = {}): AgentView =>
  ({ id, workspaceId: wsId, parentId, title: id, provider: "claude", model: "claude-opus-5-5", thinking: "max", modeId: null, status: "idle",
     requiresAttention: false, attentionReason: null, pendingPermissions: 0, archivedAt: null, createdAt: "2026-11-01T00:00:0" + id.length + "Z",
     updatedAt: "2026-11-01T00:00:00Z", lastUserMessageAt: null, turnStartedAt: null, contextUsed: null, contextMax: null, role: null, dispatchedBy: null, ...extra });

const snapshot: Snapshot = {
  project: { id: "prj", name: "P", rootPath: "/p", kind: "git" },
  workspaces: [ws("old1", "done"), ws("old2", "running"), ws("new1", "needs_input"), ws("ctl", "running"),
    ws("arch", "done", { kind: "archived", archived: true, lastActivityAt: "2026-10-01T00:00:00Z" })],
  agents: [ag("a", "new1"), ag("b", "new1", "a"), ag("bb", "new1", "b"), ag("c", "new1"), ag("gone", "new1", null, { archivedAt: "2026-11-02T00:00:00Z" }),
    ag("x", "old2"), ag("loop1", "old2", "loop2"), ag("loop2", "old2", "loop1"), ag("old2_gone", "old2", null, { archivedAt: "2026-11-02T00:00:00Z" }),
    ag("arch_ag", "arch", null, { archivedAt: "2026-10-01T00:00:00Z" }),
    ag("m", "ctl", null, { role: "master" })],
  boardRevision: 1,
  fetchedAt: "",
};
const board: Board = { ...emptyBoard("prj", ["old1", "old2"]), createdAt: "2026-11-06T00:00:00Z", controlWorkspaceId: "ctl" };

// Membership: baseline + old archived wait in the tray; the control workspace never shows as a region.
assert.deepEqual(trayWorkspaces(board, snapshot).map((w) => w.id).sort(), ["arch", "old1", "old2"]);
let L = computeLayout(board, snapshot);
assert.deepEqual(L.regions.map((r) => r.workspace.id), ["new1"]);
assert.deepEqual(L.controlAgents.map((a) => a.id), ["m"]);
const r = L.regions[0];
// archived agent hidden by default and counted
assert.equal(r.hiddenArchived, 1);
assert.ok(!r.nodes.some((n) => n.agent.id === "gone"));
// two Mains side by side, nested subs, breadcrumbs and children
assert.deepEqual(r.nodes.filter((n) => n.depth === 0).map((n) => n.agent.id).sort(), ["a", "c"]);
const bb = r.nodes.find((n) => n.agent.id === "bb")!;
assert.equal(bb.depth, 2);
assert.equal(bb.parentTitle, "b");
assert.deepEqual(r.nodes.find((n) => n.agent.id === "a")!.children.map((x) => x.id), ["b"]);
// all agent cards lie inside their region
for (const n of r.nodes) assert.ok(n.rect.x >= r.rect.x && n.rect.y >= r.rect.y + G.regionHeader && n.rect.x + n.rect.w <= r.rect.x + r.rect.w && n.rect.y + n.rect.h <= r.rect.y + r.rect.h, `node ${n.agent.id} inside region`);

// Import: picked workspaces become regions; archived go to the archive area.
const next = applyImport(board, snapshot.workspaces.filter((w) => ["old1", "old2", "arch"].includes(w.id)));
L = computeLayout(next, snapshot);
assert.deepEqual(L.regions.map((x) => x.workspace.id).sort(), ["new1", "old1", "old2"]);
assert.ok(L.archive && !L.archive.open && L.archive.count === 1);
assert.equal(L.regions.find((x) => x.workspace.id === "old2")!.nodes.length, 3, "cycle agents rendered");

// Expanding the Archive zone (`showArchived: true`) reveals archived workspaces & their sessions,
// without leaking archived sessions into active workspaces.
const archiveOpen = computeLayout({ ...next, showArchived: true }, snapshot);
assert.ok(archiveOpen.archive?.open);
const archRegion = archiveOpen.regions.find((x) => x.workspace.id === "arch");
assert.ok(archRegion, "archived workspace appears when Archive zone is open");
assert.deepEqual(archRegion.nodes.map((n) => n.agent.id), ["arch_ag"], "archived workspace shows its own archived sessions");
const liveNew1 = archiveOpen.regions.find((x) => x.workspace.id === "new1")!;
assert.equal(liveNew1.hiddenArchived, 1, "active workspace keeps its archived sessions hidden when Archive zone opens");
assert.equal(liveNew1.archivedCount, 1);
assert.equal(liveNew1.showingArchived, false);
assert.ok(!liveNew1.nodes.some((n) => n.agent.id === "gone"));
const liveOld2 = archiveOpen.regions.find((x) => x.workspace.id === "old2")!;
assert.equal(liveOld2.hiddenArchived, 1);
assert.ok(!liveOld2.nodes.some((n) => n.agent.id === "old2_gone"));

// Per-workspace toggle reveals archived sessions ONLY in that chosen active workspace.
const singleExpanded = computeLayout({ ...next, showArchived: true }, snapshot, { expandedArchivedWs: new Set(["new1"]) });
const expNew1 = singleExpanded.regions.find((x) => x.workspace.id === "new1")!;
assert.equal(expNew1.showingArchived, true);
assert.equal(expNew1.hiddenArchived, 0);
assert.equal(expNew1.archivedCount, 1);
assert.ok(expNew1.nodes.some((n) => n.agent.id === "gone"));
const stillHiddenOld2 = singleExpanded.regions.find((x) => x.workspace.id === "old2")!;
assert.equal(stillHiddenOld2.showingArchived, false);
assert.equal(stillHiddenOld2.hiddenArchived, 1);
assert.ok(!stillHiddenOld2.nodes.some((n) => n.agent.id === "old2_gone"));

// Pinned regions honor their position; anchored cards live inside the region; free cards in world coords.
const card = (id: string, workspaceId: string | null, x: number, y: number): Card =>
  ({ id, kind: "note", text: id, url: null, done: false, workspaceId, agentId: null, pos: { x, y }, createdBy: "user", createdAt: "", updatedAt: "" });
const withCards: Board = { ...next, regions: { new1: { pos: { x: 5000, y: 6000 }, collapsed: false }, old1: { pos: null, collapsed: true } },
  cards: [card("in", "new1", 900, 80), card("free", null, 10, 900)] };
L = computeLayout(withCards, snapshot);
const pinned = L.regions.find((x) => x.workspace.id === "new1")!;
assert.deepEqual([pinned.rect.x, pinned.rect.y], [5000, 6000]);
const inCard = L.cards.find((x) => x.card.id === "in")!;
assert.deepEqual([inCard.rect.x, inCard.rect.y], [pinned.lane.x + 900, pinned.lane.y + 80]);
assert.ok(pinned.lane.x > Math.max(...pinned.nodes.map((n) => n.rect.x + n.rect.w)), "card lane sits cleanly to the right of the session trees");
assert.ok(pinned.cardDividerX !== null, "vertical divider separates session area and card lane when both exist");
assert.ok(pinned.rect.x + pinned.rect.w >= inCard.rect.x + inCard.rect.w, "region grows to contain its cards");
assert.ok(
  typeof inCard.maxHeight === "number" && inCard.rect.y + inCard.maxHeight <= pinned.rect.y + pinned.rect.h - G.regionFooter,
  "workspace card maxHeight stops cleanly above the workspace footer divider",
);
const freeCard = L.cards.find((x) => x.card.id === "free")!;
assert.deepEqual([freeCard.rect.x, freeCard.rect.y], [10, 900]);
assert.equal(freeCard.maxHeight, undefined, "free cards on open canvas have no workspace clip cap");
assert.equal(regionAt(L, { x: 5010, y: 6100 })?.workspace.id, "new1");
// collapsed region is a capsule and is not a drop target
const col = L.regions.find((x) => x.workspace.id === "old1")!;
assert.ok(col.collapsed && col.rect.h === G.capsuleH);
assert.equal(regionAt(L, { x: col.rect.x + 5, y: col.rect.y + 5 }), null);
assert.equal(isOnCanvas(board, ws("late", "done", { kind: "archived", archived: true, lastActivityAt: "2026-11-07T00:00:00Z" })), true);

// Dragging cards out of a workspace group onto the underlying canvas (including negative coords above/left of top groups).
{
  const topBoard: Board = {
    ...board,
    sections: [{ id: "sec1", title: "Top Group", workspaceIds: ["new1"], collapsed: false, pos: null }],
    cards: [card("c_in", "new1", 0, 0)],
  };
  const topLayout = computeLayout(topBoard, snapshot);
  const topRegion = topLayout.regions.find((x) => x.workspace.id === "new1")!;
  const placedIn = topLayout.cards.find((x) => x.card.id === "c_in")!;

  // 1. Dragging UP above the top section/workspace (negative y) detaches cleanly and preserves negative y.
  const droppedAbove = resolveCardPlacement(topLayout, { x: placedIn.rect.x, y: -160 }, "note", { w: placedIn.rect.w, h: placedIn.rect.h });
  assert.equal(droppedAbove.workspaceId, null);
  assert.deepEqual(droppedAbove.pos, { x: Math.round(placedIn.rect.x), y: -160 });

  // 2. Dragging RIGHT so the card center crosses past the workspace right edge detaches even if top-left is still inside.
  const rightEdgeWorldX = topRegion.rect.x + topRegion.rect.w - placedIn.rect.w / 2 + 10;
  assert.ok(rightEdgeWorldX + 60 < topRegion.rect.x + topRegion.rect.w, "top-left probe would have stayed trapped inside");
  const droppedRight = resolveCardPlacement(topLayout, { x: rightEdgeWorldX, y: placedIn.rect.y }, "note", { w: placedIn.rect.w, h: placedIn.rect.h });
  assert.equal(droppedRight.workspaceId, null);
  assert.equal(droppedRight.pos.x, Math.round(rightEdgeWorldX));

  // 3. Dragging DOWN past bottom border using actual card height (e.g. tall image card) detaches cleanly.
  const imgSize = { w: 340, h: 260 };
  const bottomWorldY = topRegion.rect.y + topRegion.rect.h - imgSize.h / 2 + 8;
  const droppedDown = resolveCardPlacement(topLayout, { x: placedIn.rect.x, y: bottomWorldY }, "image", imgSize);
  assert.equal(droppedDown.workspaceId, null);
  assert.equal(droppedDown.pos.y, Math.round(bottomWorldY));

  // 4. Dragging LEFT past origin into negative x detaches cleanly and preserves negative x.
  const droppedLeft = resolveCardPlacement(topLayout, { x: -240, y: 120 }, "note", { w: 248, h: 124 });
  assert.equal(droppedLeft.workspaceId, null);
  assert.deepEqual(droppedLeft.pos, { x: -240, y: 120 });

  // 5. Explicit Detach places the card completely outside its workspace so nudging it does not re-capture it.
  const detachedPos = detachedCardWorldPos(topLayout, placedIn);
  assert.ok(detachedPos.x > topRegion.rect.x + topRegion.rect.w);
  const afterDetach = resolveCardPlacement(topLayout, detachedPos, "note", { w: placedIn.rect.w, h: placedIn.rect.h });
  assert.equal(afterDetach.workspaceId, null);

  // 6. Dropping a free card with its center inside an open workspace attaches cleanly into its lane (>= 0).
  const droppedInside = resolveCardPlacement(
    topLayout,
    { x: topRegion.rect.x + 12, y: topRegion.rect.y + 80 },
    "note",
    { w: 248, h: 124 },
  );
  assert.equal(droppedInside.workspaceId, "new1");
  assert.ok(droppedInside.pos.x >= 0 && droppedInside.pos.y >= 0);

  // 7. Layout bounds accurately expand to cover negative free-card world coordinates.
  const negBoard: Board = { ...topBoard, cards: [card("c_neg", null, -300, -180)] };
  const negLayout = computeLayout(negBoard, snapshot);
  assert.equal(negLayout.bounds.x, -300);
  assert.equal(negLayout.bounds.y, -180);
}

// Custom session card dragging within a workspace (`board.agentPos`) & auto-arrange reset.
{
  const autoLayout = computeLayout(board, snapshot);
  const autoReg = autoLayout.regions.find((x) => x.workspace.id === "new1")!;
  assert.equal(autoReg.hasPinnedAgents, false);
  const autoNodeA = autoReg.nodes.find((n) => n.agent.id === "a")!;

  const customBoard: Board = {
    ...board,
    agentPos: {
      a: { x: 420, y: 180 },
      b: { x: 60, y: 20 },
    },
    cards: [card("ws_card", "new1", 0, 0)],
  };
  const customLayout = computeLayout(customBoard, snapshot);
  const customReg = customLayout.regions.find((x) => x.workspace.id === "new1")!;
  assert.equal(customReg.hasPinnedAgents, true);

  const nodeA = customReg.nodes.find((n) => n.agent.id === "a")!;
  const nodeB = customReg.nodes.find((n) => n.agent.id === "b")!;
  assert.equal(nodeA.pinned, true);
  assert.equal(nodeA.rect.x, customReg.rect.x + G.regionPad + 420);
  assert.equal(nodeA.rect.y, customReg.rect.y + G.regionHeader + G.regionPad + 180);
  assert.deepEqual(nodeB.parentRect, nodeA.rect, "child parentRect tracks manually dragged parent session");

  // Right-side card lane shifts cleanly past the moved session card and workspace grows to enclose both.
  assert.ok(customReg.lane.x > nodeA.rect.x + nodeA.rect.w);
  assert.ok(customReg.rect.x + customReg.rect.w >= nodeA.rect.x + nodeA.rect.w + G.regionPad);
  assert.ok(customReg.rect.y + customReg.rect.h >= nodeA.rect.y + nodeA.rect.h + G.regionPad + G.regionFooter);

  // Clearing `agentPos` restores automatic tree layout cleanly.
  const resetLayout = computeLayout({ ...customBoard, agentPos: {} }, snapshot);
  const resetReg = resetLayout.regions.find((x) => x.workspace.id === "new1")!;
  assert.equal(resetReg.hasPinnedAgents, false);
  const resetNodeA = resetReg.nodes.find((n) => n.agent.id === "a")!;
  assert.deepEqual(resetNodeA.rect, autoNodeA.rect);

  // Dragging a Main session moves its entire Sub subtree together, preserving relative indent & spacing.
  const subtree = agentSubtreeIds(autoReg.nodes, "a");
  assert.deepEqual([...subtree].sort(), ["a", "b", "bb"]);
  assert.equal(subtree.has("c"), false, "sibling Main is not included in subtree");

  const movedTree = computeSubtreeMovePositions(autoReg, "a", { x: 200, y: 120 });
  assert.deepEqual(Object.keys(movedTree).sort(), ["a", "b", "bb"]);
  const autoB = autoReg.nodes.find((n) => n.agent.id === "b")!;
  const autoBB = autoReg.nodes.find((n) => n.agent.id === "bb")!;
  assert.equal(movedTree.b.x - movedTree.a.x, autoB.rect.x - autoNodeA.rect.x);
  assert.equal(movedTree.b.y - movedTree.a.y, autoB.rect.y - autoNodeA.rect.y);
  assert.equal(movedTree.bb.x - movedTree.b.x, autoBB.rect.x - autoB.rect.x);

  // Clamping a subtree drag against the left/top boundary preserves relative indent instead of squashing nodes.
  const clampedTree = computeSubtreeMovePositions(autoReg, "a", { x: -500, y: -500 });
  assert.equal(clampedTree.a.x, 0);
  assert.equal(clampedTree.a.y, 0);
  assert.equal(clampedTree.b.x, G.indent, "Sub keeps exact indent relative to Main");
  assert.equal(clampedTree.bb.x, G.indent * 2, "Nested Sub keeps exact indent");

  // Dragging a leaf Sub moves only that Sub card.
  const movedLeaf = computeSubtreeMovePositions(autoReg, "bb", { x: 40, y: 30 });
  assert.deepEqual(Object.keys(movedLeaf), ["bb"]);

  // CardSchema, RegionSchema, and SectionSchema support optional `locked` flags while staying backward-compatible.
  const parsedLocked = CardSchema.parse({ ...card("c_lock", null, 10, 20), locked: true });
  assert.equal(parsedLocked.locked, true);
  const parsedLegacy = CardSchema.parse(card("c_old", null, 10, 20));
  assert.equal(parsedLegacy.locked, undefined);

  const parsedLockedRegion = RegionSchema.parse({ pos: { x: 100, y: 200 }, collapsed: false, locked: true });
  assert.equal(parsedLockedRegion.locked, true);
  assert.equal(RegionSchema.parse({ pos: null, collapsed: false }).locked, undefined);

  const parsedLockedSection = SectionSchema.parse({ id: "s_lock", title: "Pinned", workspaceIds: ["new1"], collapsed: false, pos: { x: 10, y: 20 }, locked: true });
  assert.equal(parsedLockedSection.locked, true);
  assert.equal(SectionSchema.parse({ id: "s_old", title: "Auto", workspaceIds: [], collapsed: false }).locked, undefined);

  // computeLayout exposes `region.locked` accurately for locked vs unlocked workspaces.
  const lockBoard: Board = {
    ...next,
    regions: {
      new1: { pos: { x: 400, y: 500 }, collapsed: false, locked: true },
      old2: { pos: null, collapsed: false },
    },
  };
  const lockLayout = computeLayout(lockBoard, snapshot);
  assert.equal(lockLayout.regions.find((x) => x.workspace.id === "new1")?.locked, true);
  assert.equal(lockLayout.regions.find((x) => x.workspace.id === "old2")?.locked, false);

  // hitTestCanvas resolves exact z-order targets for right-click context menus.
  const hitBoard: Board = {
    ...next,
    sections: [{ id: "sec_hit", title: "Focus", workspaceIds: ["new1"], collapsed: false, pos: null }],
    cards: [card("c_in", "new1", 0, 0), card("c_top", null, 1200, 900), card("c_overlap", null, 1200, 900)],
  };
  const hitLayout = computeLayout(hitBoard, snapshot);
  const hitCardIn = hitLayout.cards.find((x) => x.card.id === "c_in")!;
  const hitReg = hitLayout.regions.find((x) => x.workspace.id === "new1")!;
  const hitNode = hitReg.nodes[0];
  const hitSec = hitLayout.sections[0];

  // Card inside workspace wins over workspace region.
  assert.deepEqual(
    hitTestCanvas(hitLayout, { x: hitCardIn.rect.x + 12, y: hitCardIn.rect.y + 12 }),
    { kind: "card", cardId: "c_in" },
  );
  // Selected card wins over overlapping later card.
  assert.deepEqual(
    hitTestCanvas(hitLayout, { x: 1210, y: 910 }, { selectedCardId: "c_top" }),
    { kind: "card", cardId: "c_top" },
  );
  // Control zone hit.
  assert.deepEqual(
    hitTestCanvas(hitLayout, { x: hitLayout.ctrl.x + 20, y: hitLayout.ctrl.y + 20 }),
    { kind: "control" },
  );
  // Session card inside expanded workspace wins over region background.
  assert.deepEqual(
    hitTestCanvas(hitLayout, { x: hitNode.rect.x + 10, y: hitNode.rect.y + 10 }),
    { kind: "agent", workspaceId: "new1", agentId: hitNode.agent.id },
  );
  // Workspace header hits workspace region.
  assert.deepEqual(
    hitTestCanvas(hitLayout, { x: hitReg.rect.x + 16, y: hitReg.rect.y + 12 }),
    { kind: "region", workspaceId: "new1" },
  );
  // Section floating title pill above section top edge hits section.
  assert.deepEqual(
    hitTestCanvas(hitLayout, { x: hitSec.rect.x + 40, y: hitSec.rect.y - 8 }),
    { kind: "section", sectionId: "sec_hit" },
  );
  // Archive zone hit.
  assert.ok(hitLayout.archive);
  assert.deepEqual(
    hitTestCanvas(hitLayout, { x: hitLayout.archive!.rect.x + 12, y: hitLayout.archive!.rect.y + 12 }),
    { kind: "archive" },
  );
  // Empty canvas (including negative coords) falls back to canvas.
  assert.deepEqual(hitTestCanvas(hitLayout, { x: -420, y: -280 }), { kind: "canvas" });

  // clampContextMenuPosition keeps menus inside viewport bounds and flips near right/bottom edges.
  assert.deepEqual(clampContextMenuPosition({ x: 200, y: 150 }, { w: 236, h: 300 }, { w: 1200, h: 800 }), { x: 200, y: 150 });
  assert.deepEqual(clampContextMenuPosition({ x: 1120, y: 740 }, { w: 236, h: 300 }, { w: 1200, h: 800 }), { x: 884, y: 440 });
  assert.deepEqual(clampContextMenuPosition({ x: 5, y: 4 }, { w: 236, h: 300 }, { w: 1200, h: 800 }), { x: 10, y: 10 });

  // Tall Master note + Sidecar todos never overlap: both new slot placement (nextCardSlot)
  // and legacy overlapping coordinates (layoutRegionBody) separate cleanly with proper maxHeight.
  const longMasterNote: Card = {
    ...card("master_note", "new1", 0, 0),
    kind: "note",
    title: "分组索引 · Tools Development",
    text: [
      "### Paseo · Duet · 2",
      "- daemon 侧完成回执 (Fleet) · 已结束，Mac 的 fleet-bridge 已升级并重启",
      "- Google 域名独立分组 · 等你在 OpenClash 操作（见下方两张待办）",
      "- 底部放量站监控与回滚方案待确认",
      "- 补充压测与回归验证记录",
    ].join("\n"),
    source: "master",
  };
  const sidecarTodo1: Card = {
    ...card("sc_todo_1", "new1", 0, 120), // Legacy hardcoded 120px slot that used to collide with note above
    kind: "todo",
    title: "已核实 · OpenClash 手动更新订阅与分流策略",
    text: "**Master 核实 (12-09)**: Google 会话的最终回复确认了以下情况，需要先更新订阅再验证节点连通性。",
    source: "sidecar",
  };
  const sidecarTodo2: Card = {
    ...card("sc_todo_2", "new1", 0, 240), // Legacy hardcoded 240px slot that used to touch/overlap todo1
    kind: "todo",
    title: "已核实 · Google 改选具体节点并复测",
    text: "**巡检报告**: hc 上的 Fleet 已升级到 0.9.0 (12 个工具)，但 claude.ai 的连接器可能还在旧节点。",
    source: "sidecar",
  };
  const sideColCard: Card = {
    ...card("side_col", "new1", 280, 0), // Second column to the right must stay at y = 0
    kind: "todo",
    title: "旁列卡片",
    text: "位于右侧第二列",
  };

  // 1. Content-aware size estimation gives tall note & 3-line Sidecar todos realistic heights.
  const noteSize = estimateCardSize(longMasterNote);
  const todoSize = estimateCardSize(sidecarTodo1);
  assert.ok(noteSize.h >= 200, `expected tall note height >= 200, got ${noteSize.h}`);
  assert.ok(todoSize.h >= 124, `expected 3-line Sidecar todo height >= 124, got ${todoSize.h}`);

  // 2. nextCardSlot places a newly added Sidecar todo strictly below the tall note with CARD_GAP.
  const slot1 = nextCardSlot([longMasterNote], { x: 0, y: 0 }, todoSize, CARD_GAP);
  assert.equal(slot1.x, 0);
  assert.equal(slot1.y, noteSize.h + CARD_GAP);
  const slot2 = nextCardSlot([longMasterNote, { ...sidecarTodo1, pos: slot1 }], { x: 0, y: 0 }, todoSize, CARD_GAP);
  assert.equal(slot2.y, slot1.y + todoSize.h + CARD_GAP);

  // 3. Height-Anchored Right-Lane Multi-Column Grid: workspace cards (Master note + Sidecar todos at x=0)
  // standardize to 280×120 (row-aligned with 120px sessions, hover-to-expand inside the right lane),
  // stacking column-first up to the session area's height and wrapping into a second right column when exceeded.
  const twoRowSnapshot: Snapshot = {
    ...snapshot,
    agents: [
      ag("m1", "new1"),
      ag("m2", "new1"),
      ag("m3", "new1"),
      ag("m4", "new1"),
      ag("m5", "new1"),
    ],
  };
  const crowdedBoard: Board = { ...board, cards: [longMasterNote, sidecarTodo1, sidecarTodo2, sideColCard] };
  const crowdedLayout = computeLayout(crowdedBoard, twoRowSnapshot);
  const crowdedReg = crowdedLayout.regions.find((x) => x.workspace.id === "new1")!;
  const placedNote = crowdedLayout.cards.find((x) => x.card.id === "master_note")!;
  const placedTodo1 = crowdedLayout.cards.find((x) => x.card.id === "sc_todo_1")!;
  const placedTodo2 = crowdedLayout.cards.find((x) => x.card.id === "sc_todo_2")!;
  const placedSide = crowdedLayout.cards.find((x) => x.card.id === "side_col")!;

  assert.deepEqual([placedNote.rect.w, placedNote.rect.h], [WORKSPACE_CARD_SIZE.w, WORKSPACE_CARD_SIZE.h]);
  assert.deepEqual([placedTodo1.rect.w, placedTodo1.rect.h], [WORKSPACE_CARD_SIZE.w, WORKSPACE_CARD_SIZE.h]);
  assert.deepEqual([placedTodo2.rect.w, placedTodo2.rect.h], [WORKSPACE_CARD_SIZE.w, WORKSPACE_CARD_SIZE.h]);
  assert.equal(placedNote.maxHeight, WORKSPACE_CARD_SIZE.h, "unresized workspace note rests at 120px and expands on hover");
  assert.equal(placedTodo1.maxHeight, WORKSPACE_CARD_SIZE.h);
  // In a 2-row session workspace (250px tall), cards 1 & 2 fill column 1 matching session rows 1 & 2,
  // and card 3 wraps cleanly to column 2 row 1 — zero bottom-left void!
  assert.equal(placedNote.rect.x, crowdedReg.lane.x);
  assert.equal(placedNote.rect.y, crowdedReg.lane.y);
  assert.equal(placedTodo1.rect.x, crowdedReg.lane.x);
  assert.equal(placedTodo1.rect.y, crowdedReg.lane.y + WORKSPACE_CARD_SIZE.h + G.rowGap);
  assert.equal(placedTodo2.rect.x, crowdedReg.lane.x + WORKSPACE_CARD_SIZE.w + 14);
  assert.equal(placedTodo2.rect.y, crowdedReg.lane.y);
  // Manually placed card (x > 0) keeps its custom lane offset.
  assert.deepEqual([placedSide.rect.x, placedSide.rect.y], [crowdedReg.lane.x + 280, crowdedReg.lane.y]);
  assert.ok(
    placedTodo1.rect.y + placedTodo1.rect.h + G.regionPad + G.regionFooter <= crowdedReg.rect.y + crowdedReg.rect.h,
    "workspace region grows to fully enclose all cards",
  );

  // 4. Manual workspace resizing (`region.size`) narrows session columns & folds right-lane cards into 1 column when taller.
  const narrowedBoard: Board = {
    ...board,
    regions: { new1: { pos: null, collapsed: false, size: { w: 980, h: 520 } } },
    cards: [longMasterNote, sidecarTodo1, sidecarTodo2],
  };
  const narrowedLayout = computeLayout(narrowedBoard, twoRowSnapshot);
  const narrowedReg = narrowedLayout.regions.find((x) => x.workspace.id === "new1")!;
  assert.equal(narrowedReg.customSized, true);
  assert.ok(narrowedReg.rect.w >= 980 && narrowedReg.rect.w < 1020, `narrowed 2-col + card lane width expected ~980, got ${narrowedReg.rect.w}`);
  assert.ok(narrowedReg.rect.h >= 520, "respects custom minimum height");
  const nNote = narrowedLayout.cards.find((x) => x.card.id === "master_note")!;
  const nTodo1 = narrowedLayout.cards.find((x) => x.card.id === "sc_todo_1")!;
  const nTodo2 = narrowedLayout.cards.find((x) => x.card.id === "sc_todo_2")!;
  assert.equal(nNote.rect.x, narrowedReg.lane.x);
  assert.equal(nTodo1.rect.x, narrowedReg.lane.x);
  assert.equal(nTodo2.rect.x, narrowedReg.lane.x, "all 3 cards fold cleanly into 1 right column once sessions wrap to 3 rows");
  assert.equal(nTodo2.rect.y, nTodo1.rect.y + WORKSPACE_CARD_SIZE.h + G.rowGap);

  // 5. Manually resized workspace card (`card.size`) honors its custom width & height.
  const customSizedCard: Card = { ...longMasterNote, id: "big_note", size: { w: 420, h: 240 } };
  const bigLayout = computeLayout({ ...board, cards: [customSizedCard] }, snapshot);
  const placedBig = bigLayout.cards.find((x) => x.card.id === "big_note")!;
  assert.deepEqual([placedBig.rect.w, placedBig.rect.h, placedBig.maxHeight], [420, 240, 240]);

  // 6. arrangeWorkspaceCardPositions packs scattered/overlapping unlocked cards into a neat column while preserving locked cards.
  const lockedMid: Card = { ...card("locked_mid", "new1", 0, 220), kind: "todo", title: "锁定待办", text: "保持原位", locked: true };
  const scattered1: Card = { ...card("sc1", "new1", 310, 40), kind: "todo", title: "散落 1", text: "第一张未锁定待办", pinnedPos: true };
  const scattered2: Card = { ...card("sc2", "new1", 12, 160), kind: "todo", title: "散落 2", text: "第二张未锁定待办", pinnedPos: true };
  const otherWsCard: Card = { ...card("other_ws", "old2", 99, 99), kind: "note", text: "其他工作区不受影响" };
  const arranged = arrangeWorkspaceCardPositions([lockedMid, scattered1, scattered2, otherWsCard], "new1");
  assert.equal(arranged.locked_mid, undefined, "locked card stays anchored");
  assert.equal(arranged.other_ws, undefined, "other workspace card untouched");
  assert.deepEqual(arranged.sc1, { x: 0, y: 0 }, "first unlocked card fits neatly above locked card");
  assert.deepEqual(arranged.sc2, { x: 0, y: 220 + WORKSPACE_CARD_SIZE.h + CARD_GAP }, "second unlocked card routes cleanly below locked card");

  // 7. Obstacle-aware section layout: pinned/locked members inside a section NEVER overlap each other or unpinned siblings even when an upper locked workspace grows taller.
  const mixedSectionBoard: Board = {
    ...next,
    regions: {
      // Simulate both top and lower workspaces locked from an earlier layout before the top one grew taller.
      new1: { pos: { x: G.originX + G.sectionPad, y: G.sectionTopPad }, collapsed: false, locked: true },
      old2: { pos: { x: G.originX + G.sectionPad, y: G.sectionTopPad + 160 }, collapsed: false, locked: true },
    },
    sections: [{ id: "sec_mix", title: "Mixed Section", workspaceIds: ["new1", "old2", "old1"], collapsed: false, pos: null }],
    cards: [longMasterNote, sidecarTodo1, sidecarTodo2],
  };
  const mixedLayout = computeLayout(mixedSectionBoard, snapshot);
  const secRegions = mixedLayout.regions.filter((r) => ["new1", "old2", "old1"].includes(r.workspace.id));
  assert.equal(secRegions.length, 3);
  for (let i = 0; i < secRegions.length; i++) {
    for (let j = i + 1; j < secRegions.length; j++) {
      assert.equal(
        rectsIntersect(secRegions[i].rect, secRegions[j].rect),
        false,
        `section workspaces ${secRegions[i].workspace.id} and ${secRegions[j].workspace.id} must not overlap`,
      );
    }
  }
  const lockedTop = secRegions.find((r) => r.workspace.id === "new1")!;
  const lockedBelow = secRegions.find((r) => r.workspace.id === "old2")!;
  assert.ok(
    lockedBelow.rect.y >= lockedTop.rect.y + lockedTop.rect.h + G.regionGap,
    "lower locked workspace shifts down cleanly by G.regionGap when upper locked workspace grows taller",
  );
  const mixSec = mixedLayout.sections.find((s) => s.section.id === "sec_mix")!;
  for (const reg of secRegions) {
    assert.ok(
      reg.rect.x >= mixSec.rect.x &&
        reg.rect.y >= mixSec.rect.y &&
        reg.rect.x + reg.rect.w <= mixSec.rect.x + mixSec.rect.w &&
        reg.rect.y + reg.rect.h <= mixSec.rect.y + mixSec.rect.h,
      `section frame wraps member ${reg.workspace.id}`,
    );
  }
}

console.log("layout tests passed");
