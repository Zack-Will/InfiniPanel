import assert from "node:assert/strict";
import {
  agentSubtreeIds,
  computeLayout,
  computeSubtreeMovePositions,
  trayWorkspaces,
  isOnCanvas,
  regionAt,
  resolveCardPlacement,
  detachedCardWorldPos,
  G,
} from "../client/layout";
import { applyImport } from "../client/import-logic";
import { emptyBoard, type Board, type Snapshot, type AgentView, type WorkspaceView, type Card } from "../shared/model";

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
assert.ok(pinned.lane.x > Math.max(...pinned.nodes.map((n) => n.rect.x + n.rect.w)), "card lane is right of the trees");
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

  // Card lane shifts cleanly right of the moved session card and workspace grows to enclose both.
  assert.ok(customReg.lane.x >= nodeA.rect.x + nodeA.rect.w + G.treeGap);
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
}

console.log("layout tests passed");
