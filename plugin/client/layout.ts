import { CARD_GAP, CARD_SIZE, WORKSPACE_CARD_SIZE, estimateCardSize, isCustomWorkspaceCardPos, workspaceCardSize } from "../shared/card-layout";
import type { AgentView, Board, Card, CardKind, Connector, ConnectorEndpoint, Point, Section, Snapshot, WorkspaceStatus, WorkspaceView } from "../shared/model";

export { CARD_GAP, CARD_SIZE, WORKSPACE_CARD_SIZE, estimateCardSize, isCustomWorkspaceCardPos, workspaceCardSize };

// ---------- Geometry ----------

export const G = {
  ctrlW: 312,
  ctrlH: 292,
  mainW: 304,
  mainH: 120,
  subW: 282,
  subH: 102,
  indent: 26,
  rowGap: 10,
  treeGap: 20,
  regionPad: 16,
  regionHeader: 48,
  regionFooter: 30,
  regionMinW: 356,
  regionEmptyH: 64,
  regionFlowWidth: 1300,
  regionGap: 36,
  sectionPad: 22,
  sectionTopPad: 38,
  bandLabel: 36,
  bandGap: 58,
  capsuleW: 600,
  capsuleH: 50,
  flowWidth: 2900,
  originX: 376,
  originY: 0,
} as const;

export const BUCKETS: readonly WorkspaceStatus[] = ["needs_input", "failed", "running", "attention", "done"];
export const BUCKET_LABEL: Record<WorkspaceStatus, string> = {
  needs_input: "需要介入",
  failed: "失败",
  running: "运行中",
  attention: "待查看",
  done: "已完成",
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TreeNode {
  agent: AgentView;
  depth: number;
  /** World coordinates. */
  rect: Rect;
  parentRect: Rect | null;
  parentTitle: string | null;
  children: AgentView[];
  /** True when the user manually dragged this session card to a custom position within its workspace. */
  pinned?: boolean;
}

export interface RegionLayout {
  key: string;
  workspace: WorkspaceView;
  rect: Rect;
  nodes: TreeNode[];
  collapsed: boolean;
  pinned: boolean;
  locked: boolean;
  /** True when the user manually dragged the workspace frame to a custom width/height. */
  customSized: boolean;
  /** True when at least one session card in this workspace has a custom manually dragged position. */
  hasPinnedAgents: boolean;
  agentCount: number;
  hiddenArchived: number;
  /** Total archived sessions in this workspace (independent of current visibility). */
  archivedCount: number;
  /** True when the user explicitly expanded archived sessions for this active workspace. */
  showingArchived: boolean;
  cardCount: number;
  todoDone: number;
  todoTotal: number;
  /** Region-local X offset of the subtle vertical divider between sessions (left) and cards (right) when both exist, else null. */
  cardDividerX: number | null;
  /** World origin of the region's right-side card lane. Region card positions are relative to it. */
  lane: Point;
  /** Agent tone counts, for the collapsed capsule. */
  tones: Partial<Record<Tone, number>>;
}

export interface CardLayout {
  card: Card;
  /** World coordinates. */
  rect: Rect;
  /**
   * Max vertical space before reaching the parent workspace's bottom footer divider.
   * Tall workspace-anchored cards fade-clip at this height when idle and expand on hover.
   * Undefined for free cards on the open canvas.
   */
  maxHeight?: number;
}

export interface SectionLayout {
  section: Section;
  rect: Rect;
  collapsed: boolean;
  memberCount: number;
  tones: Partial<Record<Tone, number>>;
  todoDone: number;
  todoTotal: number;
}

export interface BandLabel {
  bucket: WorkspaceStatus;
  x: number;
  y: number;
  count: number;
}

export interface ArchiveLayout {
  rect: Rect;
  open: boolean;
  count: number;
}

export interface VisualLink {
  id: string;
  kind: "dispatch" | "reference" | "custom";
  from: Point;
  to: Point;
  agentId?: string;
  cardId?: string;
  connectorId?: string;
  label?: string | null;
}

export interface CanvasLayout {
  ctrl: Rect & { pinned: boolean };
  sections: SectionLayout[];
  regions: RegionLayout[];
  cards: CardLayout[];
  bands: BandLabel[];
  archive: ArchiveLayout | null;
  controlAgents: AgentView[];
  bounds: Rect;
}

export type Tone = "need" | "run" | "review" | "fail" | "idle" | "archived";

// ---------- Board membership ----------

export function isOnCanvas(board: Board, workspace: WorkspaceView): boolean {
  if (workspace.id === board.controlWorkspaceId) return false;
  if (board.imported.includes(workspace.id) || board.regions[workspace.id]) return true;
  if (board.baseline.includes(workspace.id)) return false;
  // Rebuilt archived workspaces are old history unless they were active after the board existed.
  if (workspace.kind === "archived") return (workspace.lastActivityAt ?? "") > board.createdAt;
  return true;
}

export function trayWorkspaces(board: Board, snapshot: Snapshot): WorkspaceView[] {
  return snapshot.workspaces.filter((w) => w.id !== board.controlWorkspaceId && !isOnCanvas(board, w));
}

// ---------- Tones ----------

export function agentTone(agent: AgentView): Tone {
  if (agent.archivedAt) return "archived";
  if (agent.status === "error" || agent.attentionReason === "error") return "fail";
  if (agent.pendingPermissions > 0 || (agent.requiresAttention && agent.attentionReason === "permission")) return "need";
  if (agent.status === "running" || agent.status === "initializing") return "run";
  if (agent.requiresAttention) return "review";
  return "idle";
}

export function workspaceTone(status: WorkspaceStatus): Tone {
  switch (status) {
    case "needs_input":
      return "need";
    case "failed":
      return "fail";
    case "running":
      return "run";
    case "attention":
      return "review";
    default:
      return "idle";
  }
}

// ---------- Trees ----------

function byCreated(a: AgentView, b: AgentView): number {
  return a.createdAt.localeCompare(b.createdAt);
}

/** Roots are agents without a parent inside the same workspace. Parent cycles promote their earliest member. */
export function buildTrees(agents: AgentView[]): { roots: AgentView[]; children: Map<string, AgentView[]> } {
  const ids = new Set(agents.map((a) => a.id));
  const children = new Map<string, AgentView[]>();
  const roots: AgentView[] = [];
  for (const agent of agents) {
    if (agent.parentId && ids.has(agent.parentId) && agent.parentId !== agent.id) {
      const list = children.get(agent.parentId) ?? [];
      list.push(agent);
      children.set(agent.parentId, list);
    } else {
      roots.push(agent);
    }
  }
  const reachable = new Set<string>();
  const mark = (id: string) => {
    if (reachable.has(id)) return;
    reachable.add(id);
    for (const child of children.get(id) ?? []) mark(child.id);
  };
  for (const root of roots) mark(root.id);
  for (const agent of [...agents].sort(byCreated)) {
    if (reachable.has(agent.id)) continue;
    roots.push(agent);
    const parent = agent.parentId!;
    children.set(parent, (children.get(parent) ?? []).filter((a) => a.id !== agent.id));
    mark(agent.id);
  }
  roots.sort(byCreated);
  for (const list of children.values()) list.sort(byCreated);
  return { roots, children };
}

function layoutTree(root: AgentView, children: Map<string, AgentView[]>) {
  const nodes: TreeNode[] = [];
  let y = 0;
  let maxRight: number = G.mainW;
  const seen = new Set<string>();
  const visit = (agent: AgentView, depth: number, parent: { rect: Rect; title: string | null } | null) => {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    const w = depth === 0 ? G.mainW : G.subW;
    const h = depth === 0 ? G.mainH : G.subH;
    const rect = { x: depth * G.indent, y, w, h };
    const kids = children.get(agent.id) ?? [];
    nodes.push({ agent, depth, rect, parentRect: parent?.rect ?? null, parentTitle: parent?.title ?? null, children: kids });
    maxRight = Math.max(maxRight, rect.x + w);
    y += h + G.rowGap;
    for (const child of kids) visit(child, depth + 1, { rect, title: agent.title });
  };
  visit(root, 0, null);
  return { nodes, w: maxRight, h: y - G.rowGap };
}

function shift(r: Rect, dx: number, dy: number): Rect {
  return { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h };
}

function flow(
  items: { w: number; h: number }[],
  startX: number,
  startY: number,
  width: number,
  gapX: number,
  gapY = gapX,
) {
  const points: Point[] = [];
  let x = startX;
  let y = startY;
  let rowH = 0;
  for (const item of items) {
    if (x > startX && x + item.w > startX + width) {
      x = startX;
      y += rowH + gapY;
      rowH = 0;
    }
    points.push({ x, y });
    x += item.w + gapX;
    rowH = Math.max(rowH, item.h);
  }
  return { points, bottom: items.length ? y + rowH : startY };
}

/**
 * Column-first vertical flow: stacks cards top-to-bottom up to `maxColH`, then wraps right into
 * the next column so the right-side card lane never stretches a workspace taller than its sessions.
 */
function flowColumns(
  items: readonly { w: number; h: number }[],
  startX: number,
  startY: number,
  maxColH: number,
  gapX: number,
  gapY: number,
) {
  const points: Point[] = [];
  let x = startX;
  let y = startY;
  let colW = 0;
  let maxRight = startX;
  let maxBottom = startY;
  for (const item of items) {
    if (y > startY && y + item.h > startY + maxColH) {
      x += colW + gapX;
      y = startY;
      colW = 0;
    }
    points.push({ x, y });
    y += item.h + gapY;
    colW = Math.max(colW, item.w);
    maxRight = Math.max(maxRight, x + item.w);
    maxBottom = Math.max(maxBottom, y - gapY);
  }
  return { points, right: maxRight, bottom: maxBottom };
}

function rectsOverlapWithGap(a: Rect, b: Rect, gapX: number, gapY: number): boolean {
  return a.x < b.x + b.w + gapX && a.x + a.w + gapX > b.x && a.y < b.y + b.h + gapY && a.y + a.h + gapY > b.y;
}

/**
 * Flows unpinned rectangles left-to-right within `[startX, startX + width]` starting at `startY`,
 * automatically routing around any pre-placed obstacle rectangles (such as pinned/locked workspaces)
 * so auto-placed elements never collide with manually positioned siblings.
 */
function flowAvoidingObstacles(
  items: readonly { w: number; h: number }[],
  obstacles: readonly Rect[],
  startX: number,
  startY: number,
  width: number,
  gapX: number,
  gapY = gapX,
): { points: Point[]; bottom: number } {
  if (obstacles.length === 0) return flow(items as { w: number; h: number }[], startX, startY, width, gapX, gapY);

  const taken: Rect[] = [...obstacles];
  const points: Point[] = [];
  let maxBottom = startY;
  const maxRight = startX + width;

  for (const item of items) {
    let x = startX;
    let y = startY;
    for (let guard = 0; guard < 200; guard++) {
      const cand: Rect = { x, y, w: item.w, h: item.h };
      const blockers = taken.filter((o) => rectsOverlapWithGap(cand, o, gapX, gapY));
      if (blockers.length === 0) break;

      const nextX = Math.max(...blockers.map((o) => Math.ceil(o.x + o.w + gapX)));
      if (nextX + item.w <= maxRight) {
        x = nextX;
      } else {
        const bandBlockers = taken.filter((o) => y < o.y + o.h + gapY && y + item.h + gapY > o.y);
        const nextY = bandBlockers.length
          ? Math.min(...bandBlockers.map((o) => Math.ceil(o.y + o.h + gapY)))
          : y + item.h + gapY;
        y = Math.max(y + 1, nextY);
        x = startX;
      }
    }
    const placed: Rect = { x, y, w: item.w, h: item.h };
    taken.push(placed);
    points.push({ x, y });
    maxBottom = Math.max(maxBottom, placed.y + placed.h);
  }

  return { points, bottom: items.length ? maxBottom : startY };
}

function cardDimensions(card: Card): { w: number; h: number } {
  return estimateCardSize(card);
}

/**
 * Region body relative to its top-left (Height-Anchored Right-Lane Multi-Column Grid):
 * - Left area: agent trees flowed horizontally across `sessionFlowW`.
 * - Right area (`lane`): workspace cards (`280×120` uniform row-aligned with hover-to-expand) stacked
 *   column-first up to the session area's height, wrapping into additional columns to the right so
 *   cards never create a bottom-left void and tall notes unfold smoothly downward inside the right lane.
 */
function layoutRegionBody(
  agents: AgentView[],
  cards: Card[],
  agentPos?: Readonly<Record<string, Point>>,
  customSize?: { w: number; h: number } | null,
) {
  const { roots, children } = buildTrees(agents);
  const latest = (root: AgentView): string => {
    let best = root.updatedAt;
    const stack = [...(children.get(root.id) ?? [])];
    while (stack.length) {
      const a = stack.pop()!;
      if (a.updatedAt > best) best = a.updatedAt;
      stack.push(...(children.get(a.id) ?? []));
    }
    return best;
  };
  const cardLaneReserve = cards.length > 0 ? WORKSPACE_CARD_SIZE.w + 28 : 0;
  const sessionFlowW =
    customSize && customSize.w >= G.regionMinW
      ? Math.max(G.mainW, Math.round(customSize.w) - G.regionPad * 2 - cardLaneReserve)
      : G.regionFlowWidth;

  // Most recently active tree first: with many Mains in one workspace, what moved lately leads.
  const trees = [...roots].sort((a, b) => latest(b).localeCompare(latest(a))).map((root) => layoutTree(root, children));
  const top = G.regionHeader + G.regionPad;
  const placed = flow(trees, G.regionPad, top, sessionFlowW, G.treeGap, G.rowGap);
  const nodes: TreeNode[] = [];
  trees.forEach((tree, i) => {
    const p = placed.points[i];
    for (const n of tree.nodes) {
      const custom = agentPos?.[n.agent.id];
      const baseRect = shift(n.rect, p.x, p.y);
      const rect = custom
        ? {
            x: G.regionPad + Math.max(0, Math.round(custom.x)),
            y: top + Math.max(0, Math.round(custom.y)),
            w: baseRect.w,
            h: baseRect.h,
          }
        : baseRect;
      nodes.push({
        ...n,
        rect,
        parentRect: n.parentRect ? shift(n.parentRect, p.x, p.y) : null,
        pinned: Boolean(custom),
      });
    }
  });
  // Sync parentRect after applying custom positions so parent-child connector wires follow moved sessions.
  const rectByAgent = new Map(nodes.map((n) => [n.agent.id, n.rect]));
  for (const n of nodes) {
    if (n.agent.parentId && rectByAgent.has(n.agent.parentId)) {
      n.parentRect = rectByAgent.get(n.agent.parentId)!;
    }
  }
  const hasPinnedAgents = nodes.some((n) => Boolean(n.pinned));
  const treesRight = nodes.reduce((m, n) => Math.max(m, n.rect.x + n.rect.w), 0);
  const treesBottom = nodes.reduce((m, n) => Math.max(m, n.rect.y + n.rect.h), top);

  // Cards attached to the workspace sit in a dedicated right-side lane separated by a crisp hairline divider.
  const cardDividerX = nodes.length > 0 && cards.length > 0 ? treesRight + 14 : null;
  const lane = {
    x: nodes.length > 0 ? treesRight + 28 : G.regionPad,
    y: top,
  };

  let right = treesRight;
  let bottom = nodes.length ? treesBottom : cards.length ? top : top + G.regionEmptyH;

  const indexed = cards.map((card, index) => ({
    card,
    size: workspaceCardSize(card),
    customPos: isCustomWorkspaceCardPos(card),
    index,
  }));

  const autoItems = indexed
    .filter((item) => !item.customPos)
    .sort(
      (a, b) =>
        Math.max(0, a.card.pos.y) - Math.max(0, b.card.pos.y) ||
        Math.max(0, a.card.pos.x) - Math.max(0, b.card.pos.x) ||
        a.index - b.index,
    );
  const pinnedItems = indexed.filter((item) => item.customPos);

  // Anchor card column height to the session area's height (or custom workspace height if taller)
  // so multi-card workspaces wrap right into columns instead of creating a bottom-left void.
  const customInnerH =
    customSize && customSize.h >= 120 ? Math.max(G.mainH, Math.round(customSize.h) - top - G.regionPad - G.regionFooter) : 0;
  const baseColH = nodes.length > 0 ? Math.max(G.mainH, treesBottom - top) : G.mainH * 2 + G.rowGap;
  const maxColH = Math.max(baseColH, customInnerH);

  const autoFlowed = flowColumns(
    autoItems.map((i) => i.size),
    lane.x,
    lane.y,
    maxColH,
    14,
    G.rowGap,
  );

  const placedCards: { card: Card; rect: Rect; size: { w: number; h: number }; index: number }[] = [];
  autoItems.forEach((item, i) => {
    const p = autoFlowed.points[i];
    const rect: Rect = { x: p.x, y: p.y, w: item.size.w, h: item.size.h };
    placedCards.push({ card: item.card, rect, size: item.size, index: item.index });
    right = Math.max(right, rect.x + rect.w);
    bottom = Math.max(bottom, rect.y + rect.h);
  });
  for (const item of pinnedItems) {
    const rect: Rect = {
      x: lane.x + Math.max(0, item.card.pos.x),
      y: lane.y + Math.max(0, item.card.pos.y),
      w: item.size.w,
      h: item.size.h,
    };
    placedCards.push({ card: item.card, rect, size: item.size, index: item.index });
    right = Math.max(right, rect.x + rect.w);
    bottom = Math.max(bottom, rect.y + rect.h);
  }

  const autoW = Math.max(G.regionMinW, right + G.regionPad);
  const autoH = bottom + G.regionPad + G.regionFooter;
  const finalW = customSize && customSize.w >= G.regionMinW ? Math.max(autoW, Math.round(customSize.w)) : autoW;
  const finalH = customSize && customSize.h >= 120 ? Math.max(autoH, Math.round(customSize.h)) : autoH;

  const cardRects: CardLayout[] = placedCards
    .slice()
    .sort((a, b) => a.index - b.index)
    .map(({ card, rect, size }) => ({
      card,
      rect,
      // Strict resting height matching the 120px session row grid (or custom resized height); overflow unfolds cleanly on hover/select.
      maxHeight: size.h,
    }));

  return {
    nodes,
    cardRects,
    lane,
    cardDividerX,
    hasPinnedAgents,
    w: finalW,
    h: finalH,
  };
}

// ---------- Whole canvas ----------

export function computeLayout(
  board: Board,
  snapshot: Snapshot,
  options?: { expandedArchivedWs?: ReadonlySet<string> },
): CanvasLayout {
  const agentsByWs = new Map<string, AgentView[]>();
  for (const agent of snapshot.agents) {
    if (!agent.workspaceId) continue;
    const list = agentsByWs.get(agent.workspaceId) ?? [];
    list.push(agent);
    agentsByWs.set(agent.workspaceId, list);
  }
  const cardsByWs = new Map<string, Card[]>();
  for (const card of board.cards) {
    if (!card.workspaceId) continue;
    cardsByWs.set(card.workspaceId, [...(cardsByWs.get(card.workspaceId) ?? []), card]);
  }

  const onCanvas = snapshot.workspaces.filter((w) => isOnCanvas(board, w));
  const ctrlPos = board.ctrlPos;
  const ctrl = { x: ctrlPos?.x ?? 0, y: ctrlPos?.y ?? 0, w: G.ctrlW, h: G.ctrlH, pinned: Boolean(ctrlPos) };
  const controlAgents = board.controlWorkspaceId ? (agentsByWs.get(board.controlWorkspaceId) ?? []) : [];

  const regions: RegionLayout[] = [];
  const cards: CardLayout[] = [];
  const bands: BandLabel[] = [];
  const sections: SectionLayout[] = [];
  const activity = (w: WorkspaceView) => w.lastActivityAt ?? "";

  const makeRegion = (workspace: WorkspaceView) => {
    const all = agentsByWs.get(workspace.id) ?? [];
    const archivedCount = all.filter((a) => Boolean(a.archivedAt)).length;
    // Expanding the Archive zone (`board.showArchived`) only reveals archived workspaces;
    // active workspaces keep their archived sessions hidden unless explicitly toggled per workspace.
    const showingArchived = !workspace.archived && Boolean(options?.expandedArchivedWs?.has(workspace.id));
    const agents = workspace.archived || showingArchived ? all : all.filter((a) => !a.archivedAt);
    const state = board.regions[workspace.id];
    const collapsed = Boolean(state?.collapsed) || (board.collapseDone && workspace.status === "done");
    const regionCards = cardsByWs.get(workspace.id) ?? [];
    const todos = regionCards.filter((c) => c.kind === "todo");
    const todoDone = todos.filter((c) => c.done).length;
    const tones: Partial<Record<Tone, number>> = {};
    for (const a of agents) {
      const t = agentTone(a);
      tones[t] = (tones[t] ?? 0) + 1;
    }
    const customSize = state?.size ?? null;
    const body = collapsed
      ? {
          nodes: [] as TreeNode[],
          cardRects: [] as CardLayout[],
          lane: { x: 0, y: 0 },
          cardDividerX: null as number | null,
          hasPinnedAgents: false,
          w: G.capsuleW,
          h: G.capsuleH,
        }
      : layoutRegionBody(agents, regionCards, board.agentPos, customSize);
    const region: RegionLayout = {
      key: `ws:${workspace.id}`,
      workspace,
      rect: { x: 0, y: 0, w: body.w, h: body.h },
      nodes: body.nodes,
      collapsed,
      pinned: Boolean(state?.pos),
      locked: Boolean(state?.locked),
      customSized: Boolean(customSize),
      hasPinnedAgents: body.hasPinnedAgents,
      agentCount: agents.length,
      hiddenArchived: all.length - agents.length,
      archivedCount,
      showingArchived,
      cardCount: regionCards.length,
      todoDone,
      todoTotal: todos.length,
      cardDividerX: body.cardDividerX,
      lane: body.lane,
      tones,
    };
    return { region, cardRects: body.cardRects, pin: state?.pos ?? null };
  };

  const place = (built: ReturnType<typeof makeRegion>, origin: Point) => {
    const { region, cardRects } = built;
    region.rect.x = origin.x;
    region.rect.y = origin.y;
    region.lane = { x: region.lane.x + origin.x, y: region.lane.y + origin.y };
    region.nodes = region.nodes.map((n) => ({
      ...n,
      rect: shift(n.rect, origin.x, origin.y),
      parentRect: n.parentRect ? shift(n.parentRect, origin.x, origin.y) : null,
    }));
    for (const c of cardRects) cards.push({ card: c.card, rect: shift(c.rect, origin.x, origin.y), maxHeight: c.maxHeight });
    regions.push(region);
  };

  // Determine which workspaces belong to thematic sections (Freeform frames).
  const boardSections = board.sections ?? [];
  const sectionedWs = new Set<string>();
  for (const s of boardSections) {
    for (const wid of s.workspaceIds) sectionedWs.add(wid);
  }

  // 1. Live regions.
  const liveAll = onCanvas.filter((w) => !w.archived);
  const liveById = new Map(liveAll.map((w) => [w.id, makeRegion(w)]));

  // Place pinned unsectioned regions in top-to-bottom order, separating any vertical overlap caused by
  // an upper workspace growing taller, and track all as obstacles for unpinned bands.
  const pinnedUnsectioned = Array.from(liveById.entries())
    .filter(([id, built]) => !sectionedWs.has(id) && built.pin !== null)
    .map(([, built]) => built)
    .sort((a, b) => a.pin!.y - b.pin!.y || a.pin!.x - b.pin!.x);
  const pinnedUnsectionedRects: Rect[] = [];
  for (const built of pinnedUnsectioned) {
    let x = built.pin!.x;
    let yPos = built.pin!.y;
    for (let pass = 0; pass < pinnedUnsectionedRects.length; pass++) {
      let shifted = false;
      for (const prev of pinnedUnsectionedRects) {
        const cand: Rect = { x, y: yPos, w: built.region.rect.w, h: built.region.rect.h };
        if (rectsOverlapWithGap(cand, prev, G.regionGap, G.regionGap)) {
          yPos = Math.ceil(prev.y + prev.h + G.regionGap);
          shifted = true;
        }
      }
      if (!shifted) break;
    }
    place(built, { x, y: yPos });
    pinnedUnsectionedRects.push({ ...built.region.rect });
  }

  let y: number = G.originY;

  // 1a. Thematic sections first (grouped frames or collapsed capsules).
  for (const section of boardSections) {
    const members = section.workspaceIds
      .map((id) => liveById.get(id))
      .filter((b): b is ReturnType<typeof makeRegion> => Boolean(b));
    const tones: Partial<Record<Tone, number>> = {};
    let todoDone = 0;
    let todoTotal = 0;
    for (const m of members) {
      todoDone += m.region.todoDone;
      todoTotal += m.region.todoTotal;
      for (const [t, cnt] of Object.entries(m.region.tones)) {
        const tone = t as Tone;
        tones[tone] = (tones[tone] ?? 0) + (cnt ?? 0);
      }
    }

    if (section.collapsed) {
      const origin = section.pos ?? { x: G.originX, y };
      sections.push({
        section,
        rect: { x: origin.x, y: origin.y, w: G.capsuleW, h: G.capsuleH },
        collapsed: true,
        memberCount: members.length,
        tones,
        todoDone,
        todoTotal,
      });
      if (!section.pos || (origin.x < G.originX + G.flowWidth && origin.x + G.capsuleW > G.originX)) {
        y = Math.max(y, origin.y + G.capsuleH + G.bandGap);
      }
      continue;
    }

    const origin = section.pos ?? { x: G.originX, y };
    if (members.length === 0) {
      sections.push({
        section,
        rect: { x: origin.x, y: origin.y, w: 420, h: 120 },
        collapsed: false,
        memberCount: 0,
        tones,
        todoDone,
        todoTotal,
      });
      if (!section.pos) y = origin.y + 120 + G.bandGap;
      continue;
    }

    const innerX = origin.x + G.sectionPad;
    const innerY = origin.y + G.sectionTopPad;
    const pinnedMembers = members.filter((m) => m.pin !== null);
    const unpinnedMembers = members.filter((m) => m.pin === null);

    // Place pinned/locked members in top-to-bottom spatial order. Even when two workspaces are
    // both locked, if the upper workspace grows taller (e.g. new sessions or bottom card tier),
    // smoothly push the lower workspace down to maintain G.regionGap so headers never get crushed.
    const orderedPinned = [...pinnedMembers].sort((a, b) => a.pin!.y - b.pin!.y || a.pin!.x - b.pin!.x);
    const obstacleRects: Rect[] = [];
    for (const m of orderedPinned) {
      let x = m.pin!.x;
      let y = m.pin!.y;
      for (let pass = 0; pass < obstacleRects.length; pass++) {
        let shifted = false;
        for (const prev of obstacleRects) {
          const cand: Rect = { x, y, w: m.region.rect.w, h: m.region.rect.h };
          if (rectsOverlapWithGap(cand, prev, G.regionGap, G.regionGap)) {
            y = Math.ceil(prev.y + prev.h + G.regionGap);
            shifted = true;
          }
        }
        if (!shifted) break;
      }
      place(m, { x, y });
      obstacleRects.push({ ...m.region.rect });
    }
    const placed = flowAvoidingObstacles(
      unpinnedMembers.map((m) => m.region.rect),
      obstacleRects,
      innerX,
      innerY,
      G.flowWidth - G.sectionPad * 2,
      G.regionGap,
    );
    unpinnedMembers.forEach((m, i) => place(m, placed.points[i]));

    let minLeft = origin.x;
    let minTop = origin.y;
    let maxRight = origin.x + 420;
    let maxBottom = innerY + 80;
    for (const m of members) {
      minLeft = Math.min(minLeft, m.region.rect.x - G.sectionPad);
      minTop = Math.min(minTop, m.region.rect.y - G.sectionTopPad);
      maxRight = Math.max(maxRight, m.region.rect.x + m.region.rect.w);
      maxBottom = Math.max(maxBottom, m.region.rect.y + m.region.rect.h);
    }
    const rect: Rect = {
      x: minLeft,
      y: minTop,
      w: maxRight - minLeft + G.sectionPad,
      h: maxBottom - minTop + G.sectionPad,
    };
    sections.push({ section, rect, collapsed: false, memberCount: members.length, tones, todoDone, todoTotal });
    if (!section.pos || (rect.x < G.originX + G.flowWidth && rect.x + rect.w > G.originX)) {
      y = Math.max(y, rect.y + rect.h + G.bandGap);
    }
  }

  // 1b. Unsectioned live regions: one band per status.
  const unsectioned = Array.from(liveById.entries())
    .filter(([id]) => !sectionedWs.has(id))
    .map(([, b]) => b);

  for (const bucket of BUCKETS) {
    const members = unsectioned
      .filter((b) => !b.pin && b.region.workspace.status === bucket)
      .sort((a, b) => activity(b.region.workspace).localeCompare(activity(a.region.workspace)));
    if (!members.length) continue;
    bands.push({ bucket, x: G.originX, y, count: members.length });
    const placed = flowAvoidingObstacles(
      members.map((m) => m.region.rect),
      pinnedUnsectionedRects,
      G.originX,
      y + G.bandLabel,
      G.flowWidth,
      G.regionGap,
    );
    members.forEach((m, i) => place(m, placed.points[i]));
    y = placed.bottom + G.bandGap;
  }
  y = Math.max(y, ctrl.y + ctrl.h + G.bandGap);

  // 2. Archive area.
  let archive: ArchiveLayout | null = null;
  const archived = onCanvas.filter((w) => w.archived);
  if (archived.length) {
    const open = board.showArchived;
    if (open) {
      const built = archived.sort((a, b) => activity(b).localeCompare(activity(a))).map(makeRegion);
      const top = y + G.bandLabel + 8;
      const placed = flow(built.map((b) => b.region.rect), G.originX + G.regionPad, top, G.flowWidth, G.regionGap);
      built.forEach((b, i) => place(b, placed.points[i]));
      const right = built.reduce((m, b) => Math.max(m, b.region.rect.x + b.region.rect.w), G.originX + 400);
      archive = { rect: { x: G.originX, y, w: right - G.originX + G.regionPad, h: placed.bottom - y + G.regionPad }, open, count: archived.length };
    } else {
      archive = { rect: { x: G.originX, y, w: G.capsuleW, h: G.capsuleH }, open, count: archived.length };
    }
  }

  // 3. Free cards.
  for (const card of board.cards) {
    if (card.workspaceId) continue;
    const size = cardDimensions(card);
    cards.push({ card, rect: { x: card.pos.x, y: card.pos.y, w: size.w, h: size.h } });
  }

  const all: Rect[] = [
    ctrl,
    ...sections.map((s) => s.rect),
    ...regions.map((r) => r.rect),
    ...cards.map((c) => c.rect),
    ...(archive ? [archive.rect] : []),
  ];
  const minX = Math.min(...all.map((r) => r.x));
  const minY = Math.min(...all.map((r) => r.y));
  const maxX = Math.max(...all.map((r) => r.x + r.w));
  const maxY = Math.max(...all.map((r) => r.y + r.h));
  return {
    ctrl,
    sections,
    regions,
    cards,
    bands,
    archive,
    controlAgents,
    bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
  };
}

function endpointRect(layout: CanvasLayout, ep: ConnectorEndpoint): Rect | null {
  switch (ep.type) {
    case "control":
      return layout.ctrl;
    case "card":
      return layout.cards.find((c) => c.card.id === ep.id)?.rect ?? null;
    case "workspace":
      return layout.regions.find((r) => r.workspace.id === ep.id)?.rect ?? null;
    case "section":
      return layout.sections.find((s) => s.section.id === ep.id)?.rect ?? null;
    case "agent": {
      for (const r of layout.regions) {
        const node = r.nodes.find((n) => n.agent.id === ep.id);
        if (node) return node.rect;
      }
      return null;
    }
  }
}

function edgeAnchors(a: Rect, b: Rect): { from: Point; to: Point } {
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;
  if (Math.abs(bcx - acx) >= Math.abs(bcy - acy)) {
    return bcx >= acx
      ? { from: { x: a.x + a.w, y: acy }, to: { x: b.x, y: bcy } }
      : { from: { x: a.x, y: acy }, to: { x: b.x + b.w, y: bcy } };
  }
  return bcy >= acy
    ? { from: { x: acx, y: a.y + a.h }, to: { x: bcx, y: b.y } }
    : { from: { x: acx, y: a.y }, to: { x: bcx, y: b.y + b.h } };
}

/** Compute visual connector lines (Master -> dispatched Main, selected Card -> source Agent, and custom board.connectors). */
export function computeVisualLinks(
  layout: CanvasLayout,
  selectedCardId: string | null,
  showDispatchWires: boolean,
  connectors: readonly Connector[] = [],
): VisualLink[] {
  const links: VisualLink[] = [];
  const agentRect = new Map<string, Rect>();
  for (const region of layout.regions) {
    for (const node of region.nodes) {
      agentRect.set(node.agent.id, node.rect);
      if (showDispatchWires && node.depth === 0 && node.agent.dispatchedBy) {
        links.push({
          id: `dispatch:${node.agent.id}`,
          kind: "dispatch",
          from: { x: layout.ctrl.x + layout.ctrl.w, y: layout.ctrl.y + 84 },
          to: { x: node.rect.x, y: node.rect.y + 24 },
          agentId: node.agent.id,
        });
      }
    }
  }
  if (selectedCardId) {
    const selected = layout.cards.find((c) => c.card.id === selectedCardId);
    if (selected?.card.agentId) {
      const target = agentRect.get(selected.card.agentId);
      if (target) {
        links.push({
          id: `ref:${selected.card.id}:${selected.card.agentId}`,
          kind: "reference",
          from: { x: selected.rect.x + selected.rect.w / 2, y: selected.rect.y },
          to: { x: target.x + target.w / 2, y: target.y + target.h },
          agentId: selected.card.agentId,
          cardId: selected.card.id,
        });
      }
    }
  }
  for (const conn of connectors) {
    const a = endpointRect(layout, conn.from);
    const b = endpointRect(layout, conn.to);
    if (!a || !b) continue;
    const { from, to } = edgeAnchors(a, b);
    links.push({
      id: `conn:${conn.id}`,
      kind: conn.kind,
      from,
      to,
      connectorId: conn.id,
      label: conn.label ?? null,
    });
  }
  return links;
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function contains(rect: Rect, p: Point): boolean {
  return p.x >= rect.x && p.x <= rect.x + rect.w && p.y >= rect.y && p.y <= rect.y + rect.h;
}

/** The open live region under a world point, if any. */
export function regionAt(layout: CanvasLayout, p: Point): RegionLayout | null {
  for (let i = layout.regions.length - 1; i >= 0; i--) {
    const r = layout.regions[i];
    if (!r.collapsed && !r.workspace.archived && contains(r.rect, p)) return r;
  }
  return null;
}

const WORLD_COORD_LIMIT = 19000;

/** Clamp a free canvas world point across all four quadrants (supports negative coords above/left of origin). */
export function clampWorldPoint(p: Point): Point {
  return {
    x: Math.max(-WORLD_COORD_LIMIT, Math.min(WORLD_COORD_LIMIT, Math.round(p.x))),
    y: Math.max(-WORLD_COORD_LIMIT, Math.min(WORLD_COORD_LIMIT, Math.round(p.y))),
  };
}

/** Clamp a workspace-lane-relative card position so it stays inside the region's card lane. */
export function clampLanePoint(p: Point): Point {
  return {
    x: Math.max(0, Math.min(WORLD_COORD_LIMIT, Math.round(p.x))),
    y: Math.max(0, Math.min(WORLD_COORD_LIMIT, Math.round(p.y))),
  };
}

/**
 * Resolves where a dropped or newly placed card lands:
 * attaches to the open workspace region containing the card's center,
 * or detaches cleanly onto the free canvas at the exact world position.
 */
export function resolveCardPlacement(
  layout: CanvasLayout,
  world: Point,
  kind: CardKind,
  actualSize?: { w: number; h: number } | null,
): Pick<Card, "workspaceId" | "pos"> {
  const size = actualSize && actualSize.w > 0 && actualSize.h > 0 ? actualSize : (CARD_SIZE[kind] ?? CARD_SIZE.note);
  const center: Point = { x: world.x + size.w / 2, y: world.y + size.h / 2 };
  const region = regionAt(layout, center);
  if (region) {
    return {
      workspaceId: region.workspace.id,
      pos: clampLanePoint({ x: world.x - region.lane.x, y: world.y - region.lane.y }),
    };
  }
  return { workspaceId: null, pos: clampWorldPoint(world) };
}

/** Computes a clean free-canvas position outside a card's current workspace when explicitly detached. */
export function detachedCardWorldPos(layout: CanvasLayout, placed: CardLayout): Point {
  if (placed.card.workspaceId) {
    const region = layout.regions.find((r) => r.workspace.id === placed.card.workspaceId);
    if (region) {
      return clampWorldPoint({ x: region.rect.x + region.rect.w + 28, y: placed.rect.y });
    }
  }
  return clampWorldPoint({ x: placed.rect.x + 28, y: placed.rect.y });
}

/** Collects a session node and all of its descendant Sub session IDs within the same workspace region. */
export function agentSubtreeIds(nodes: readonly TreeNode[], rootAgentId: string): Set<string> {
  const byParent = new Map<string, string[]>();
  const present = new Set<string>();
  for (const n of nodes) {
    present.add(n.agent.id);
    if (n.agent.parentId) {
      const list = byParent.get(n.agent.parentId) ?? [];
      list.push(n.agent.id);
      byParent.set(n.agent.parentId, list);
    }
  }
  const result = new Set<string>();
  if (!present.has(rootAgentId)) return result;
  const queue = [rootAgentId];
  result.add(rootAgentId);
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const childId of byParent.get(id) ?? []) {
      if (!result.has(childId) && present.has(childId)) {
        result.add(childId);
        queue.push(childId);
      }
    }
  }
  return result;
}

/**
 * Computes new workspace-body-relative `agentPos` entries when dragging a session card by `delta`.
 * Moves the dragged session together with all of its descendant Sub sessions while preserving
 * their exact relative spacing even when clamped against the top/left edges of the workspace.
 */
export function computeSubtreeMovePositions(
  region: RegionLayout,
  rootAgentId: string,
  delta: Point,
): Record<string, Point> {
  const ids = agentSubtreeIds(region.nodes, rootAgentId);
  if (ids.size === 0) return {};

  const bodyLeft = region.rect.x + G.regionPad;
  const bodyTop = region.rect.y + G.regionHeader + G.regionPad;
  const members = region.nodes
    .filter((n) => ids.has(n.agent.id))
    .map((n) => ({
      id: n.agent.id,
      relX: n.rect.x - bodyLeft,
      relY: n.rect.y - bodyTop,
    }));

  const minRelX = Math.min(...members.map((m) => m.relX));
  const minRelY = Math.min(...members.map((m) => m.relY));
  const dx = Math.max(-minRelX, delta.x);
  const dy = Math.max(-minRelY, delta.y);

  const out: Record<string, Point> = {};
  for (const m of members) {
    out[m.id] = clampLanePoint({ x: m.relX + dx, y: m.relY + dy });
  }
  return out;
}

/** A free spot for a new free card: below the last free card, or below the control zone. */
export function freeSpot(layout: CanvasLayout): Point {
  const freeCards = layout.cards.filter((c) => !c.card.workspaceId);
  if (freeCards.length) {
    const last = freeCards[freeCards.length - 1].rect;
    return { x: last.x, y: last.y + last.h + 16 };
  }
  return { x: layout.ctrl.x, y: layout.ctrl.y + layout.ctrl.h + 24 };
}

export type CanvasHitTarget =
  | { kind: "card"; cardId: string }
  | { kind: "control" }
  | { kind: "agent"; workspaceId: string; agentId: string }
  | { kind: "region"; workspaceId: string }
  | { kind: "archive" }
  | { kind: "section"; sectionId: string }
  | { kind: "canvas" };

/**
 * Pure z-order hit test for a world point on the canvas (topmost interactive layer wins).
 * Priority: selected card -> cards -> control zone -> session cards -> selected/other regions -> archive -> sections -> canvas.
 */
export function hitTestCanvas(
  layout: CanvasLayout,
  world: Point,
  options?: { selectedCardId?: string | null; selectedRegionId?: string | null },
): CanvasHitTarget {
  if (options?.selectedCardId) {
    const sel = layout.cards.find((c) => c.card.id === options.selectedCardId);
    if (sel && contains(sel.rect, world)) return { kind: "card", cardId: sel.card.id };
  }
  for (let i = layout.cards.length - 1; i >= 0; i--) {
    const cl = layout.cards[i];
    if (contains(cl.rect, world)) return { kind: "card", cardId: cl.card.id };
  }

  if (contains(layout.ctrl, world)) return { kind: "control" };

  // Session cards live inside expanded regions above the region background.
  const orderedRegions = options?.selectedRegionId
    ? [
        ...layout.regions.filter((r) => r.workspace.id !== options.selectedRegionId),
        ...layout.regions.filter((r) => r.workspace.id === options.selectedRegionId),
      ]
    : layout.regions;

  for (let i = orderedRegions.length - 1; i >= 0; i--) {
    const reg = orderedRegions[i];
    if (reg.collapsed) continue;
    for (let j = reg.nodes.length - 1; j >= 0; j--) {
      const node = reg.nodes[j];
      if (contains(node.rect, world)) {
        return { kind: "agent", workspaceId: reg.workspace.id, agentId: node.agent.id };
      }
    }
  }

  for (let i = orderedRegions.length - 1; i >= 0; i--) {
    const reg = orderedRegions[i];
    if (contains(reg.rect, world)) return { kind: "region", workspaceId: reg.workspace.id };
  }

  if (layout.archive && contains(layout.archive.rect, world)) {
    return { kind: "archive" };
  }

  for (let i = layout.sections.length - 1; i >= 0; i--) {
    const sec = layout.sections[i];
    if (contains(sec.rect, world)) return { kind: "section", sectionId: sec.section.id };
    if (!sec.collapsed) {
      // Include the floating title pill perched at top: -15 above expanded sections.
      const pillRect: Rect = {
        x: sec.rect.x + 12,
        y: sec.rect.y - 20,
        w: Math.min(Math.max(sec.rect.w, 260), 380),
        h: 34,
      };
      if (contains(pillRect, world)) return { kind: "section", sectionId: sec.section.id };
    }
  }

  return { kind: "canvas" };
}

/**
 * Computes an on-screen top-left position for a floating context menu, flipping left/up near
 * viewport edges and clamping neatly within padding so the menu never clips offscreen.
 */
export function clampContextMenuPosition(
  anchor: Point,
  menuSize: { w: number; h: number },
  viewportSize: { w: number; h: number },
  pad = 10,
): Point {
  const maxX = Math.max(pad, viewportSize.w - menuSize.w - pad);
  const maxY = Math.max(pad, viewportSize.h - menuSize.h - pad);

  let x = anchor.x;
  if (x + menuSize.w > viewportSize.w - pad) {
    x = anchor.x - menuSize.w >= pad ? anchor.x - menuSize.w : maxX;
  }

  let y = anchor.y;
  if (y + menuSize.h > viewportSize.h - pad) {
    y = anchor.y - menuSize.h >= pad ? anchor.y - menuSize.h : maxY;
  }

  return {
    x: Math.round(Math.max(pad, Math.min(maxX, x))),
    y: Math.round(Math.max(pad, Math.min(maxY, y))),
  };
}
