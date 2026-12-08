import assert from "node:assert/strict";
import { computeLayout, trayWorkspaces, isOnCanvas, regionAt, G } from "../client/layout";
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
console.log("layout tests passed");
