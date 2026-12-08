/// <reference types="node" />
import { z } from "zod";
import type { AgentView, Board, Card, Point } from "../../shared/model";
import { CardKindSchema } from "../../shared/model";
import { levelAtLeast } from "../../shared/orchestration";
import { mutateBoard } from "../store";
import {
  canvasTool,
  clip,
  isOnCanvas,
  loadScope,
  newId,
  requireAgent,
  requireCanvasWorkspace,
  requireWorkspace,
  ToolError,
  type CanvasTool,
  type Scope,
  type ToolEnv,
  type ToolSession,
} from "./scope";

const FULL_AGENT_CAP = 8;
const FULL_ITEM_CAP = 6;
const TIMELINE_FETCH = 24;
const MESSAGE_CHARS = 280;
const LOG_TAIL = 10;

/** Default placement grid. Free cards stack in a column left of the control zone, outside auto layout. */
export const CARD_SLOT = { w: 240, h: 100, gap: 20 } as const;
const CTRL_DEFAULT: Point = { x: 0, y: 0 };
/** Control zone height in the client layout (client/layout.ts G.ctrlH); free cards stack below it. */
const CTRL_H = 210;

function overlaps(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < CARD_SLOT.w && Math.abs(a.y - b.y) < CARD_SLOT.h;
}

/** First free slot in a column, skipping existing cards in the same space (free canvas or one region). */
export function defaultCardPos(board: Board, workspaceId: string | null): Point {
  const ctrl = board.ctrlPos ?? CTRL_DEFAULT;
  const origin: Point =
    // Free cards: a column below the control zone (world coordinates stay non-negative).
    // Region cards: the region's card lane, right of its agent trees; positions are lane-relative.
    workspaceId === null ? { x: Math.max(0, ctrl.x), y: Math.max(0, ctrl.y) + CTRL_H + 24 } : { x: 0, y: 0 };
  const taken = board.cards.filter((c) => c.workspaceId === workspaceId).map((c) => c.pos);
  for (let i = 0; i < 500; i++) {
    const p = { x: origin.x, y: origin.y + i * (CARD_SLOT.h + CARD_SLOT.gap) };
    if (!taken.some((t) => overlaps(t, p))) return p;
  }
  return origin;
}

function agentRow(a: AgentView) {
  return {
    id: a.id,
    title: a.title,
    status: a.status,
    role: a.role ?? (a.parentId ? "sub" : "main"),
    parentId: a.parentId,
    dispatchedBy: a.dispatchedBy,
    model: a.model ? `${a.provider}/${a.model}` : a.provider,
    attention: a.requiresAttention || a.pendingPermissions > 0
      ? (a.attentionReason ?? (a.pendingPermissions > 0 ? `等待 ${a.pendingPermissions} 个权限确认` : "需要介入"))
      : null,
    updatedAt: a.updatedAt,
  };
}

function cardRow(c: Card) {
  return {
    id: c.id,
    kind: c.kind,
    text: c.text,
    url: c.url,
    done: c.done,
    workspaceId: c.workspaceId,
    agentId: c.agentId,
    pos: c.pos,
    createdBy: c.createdBy,
  };
}

type TimelineEntry = { item?: { type?: string; text?: string; message?: string; name?: string; status?: string } };

async function recentMessages(env: ToolEnv, agentId: string): Promise<Array<{ type: string; text: string }>> {
  const page = await env.paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: TIMELINE_FETCH });
  const entries = ((page as { entries?: TimelineEntry[] }).entries ?? []).map((e) => e.item).filter(Boolean);
  const rows: Array<{ type: string; text: string }> = [];
  for (const item of entries) {
    if (!item?.type) continue;
    if (item.type === "user_message" || item.type === "assistant_message") {
      const text = clip(item.text ?? "", MESSAGE_CHARS);
      if (text) rows.push({ type: item.type === "user_message" ? "user" : "assistant", text });
    } else if (item.type === "error") {
      rows.push({ type: "error", text: clip(item.message ?? "", MESSAGE_CHARS) });
    } else if (item.type === "tool_call") {
      // Collapse runs of tool calls into one line so they don't crowd out messages.
      const last = rows.at(-1);
      const name = item.name ?? "tool";
      if (last?.type === "tools") last.text = clip(`${last.text}, ${name}`, 120);
      else rows.push({ type: "tools", text: name });
    }
  }
  return rows.slice(-FULL_ITEM_CAP);
}

export async function readCanvas(env: ToolEnv, detail: "summary" | "cards" | "full", workspaceId?: string) {
  const { session } = env;
  const scope = await loadScope(env.paseo, session.projectId);
  const { board, snapshot } = scope;
  if (workspaceId) requireWorkspace(scope, workspaceId);

  const byWorkspace = new Map<string, AgentView[]>();
  for (const a of snapshot.agents) {
    const key = a.workspaceId ?? "";
    byWorkspace.set(key, [...(byWorkspace.get(key) ?? []), a]);
  }
  const workspaces = snapshot.workspaces.filter((w) =>
    workspaceId ? w.id === workspaceId : !w.archived && isOnCanvas(board, w.id),
  );
  const hidden = workspaceId
    ? 0
    : snapshot.workspaces.filter((w) => !w.archived && w.id !== board.controlWorkspaceId && !isOnCanvas(board, w.id)).length;

  const regions = workspaces.map((w) => {
    const region = board.regions[w.id] ?? { pos: null, collapsed: false };
    return {
      workspaceId: w.id,
      name: w.name,
      status: w.status,
      collapsed: region.collapsed,
      pinnedPos: region.pos,
      lastActivityAt: w.lastActivityAt,
      cardCount: board.cards.filter((c) => c.workspaceId === w.id).length,
      agents: (byWorkspace.get(w.id) ?? []).map(agentRow),
    };
  });

  const cards =
    detail === "summary"
      ? undefined
      : board.cards.filter((c) => (workspaceId ? c.workspaceId === workspaceId : true)).map(cardRow);

  let recent: Record<string, Array<{ type: string; text: string }>> | undefined;
  if (detail === "full") {
    const candidates = workspaces
      .flatMap((w) => byWorkspace.get(w.id) ?? [])
      .filter((a) => a.id !== session.masterId)
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
      .slice(0, FULL_AGENT_CAP);
    recent = {};
    const results = await Promise.allSettled(candidates.map((a) => recentMessages(env, a.id)));
    candidates.forEach((a, i) => {
      const r = results[i];
      recent![a.id] = r.status === "fulfilled" ? r.value : [{ type: "error", text: "读取对话失败" }];
    });
  }

  return {
    project: snapshot.project ? { id: snapshot.project.id, name: snapshot.project.name, rootPath: snapshot.project.rootPath } : { id: session.projectId },
    you: { agentId: session.masterId, level: env.level },
    boardRevision: scope.revision,
    control: {
      workspaceId: board.controlWorkspaceId,
      agents: (board.controlWorkspaceId ? byWorkspace.get(board.controlWorkspaceId) ?? [] : []).map(agentRow),
    },
    regions,
    ...(hidden ? { hiddenWorkspaces: hidden, hiddenNote: "还有未导入画布的旧工作区，没有列出" } : {}),
    ...(cards ? { cards } : { cardCount: board.cards.length }),
    ...(recent ? { recentMessages: recent } : {}),
    log: board.log.slice(-LOG_TAIL).map((l) => ({ at: l.at, actor: l.actor, label: l.label })),
  };
}

function findCard(board: Board, id: string): Card {
  const card = board.cards.find((c) => c.id === id);
  if (!card) throw new ToolError(`找不到卡片 ${id}`);
  return card;
}

const KIND_LABEL: Record<Card["kind"], string> = { note: "便签", link: "链接", todo: "待办" };

export function canvasTools(session: ToolSession): CanvasTool[] {
  const read = canvasTool(session, {
    name: "canvas_read",
    level: "L0",
    title: "读取画布",
    description:
      "读取本项目 InfiniPanel 画布的当前状态：项目信息、各工作区框（id/名称/状态/是否收起/固定位置）、每个工作区里的 agent（id/标题/状态/角色/父 agent/是否需要介入）、卡片和最近 10 条画布改动记录。做任何操作前先调用它。detail=summary 只给结构和卡片数量；cards 附带全部卡片；full 再附带最近活跃的若干 agent 的最近几条对话（较慢）。workspaceId 可只看一个工作区。",
    input: z.object({
      detail: z.enum(["summary", "cards", "full"]).default("summary").describe("summary | cards | full"),
      workspaceId: z.string().optional().describe("只读取这个工作区"),
    }),
    run: (input, env) => readCanvas(env, input.detail, input.workspaceId),
  });

  const create = canvasTool(session, {
    name: "canvas_card_create",
    level: "L1",
    title: "新建卡片",
    description:
      "在画布上新建一张卡片：note 便签、link 链接（需要 url）、todo 待办。给 workspaceId 时卡片放进该工作区框（x/y 是相对框的坐标），否则是自由卡片（x/y 是画布世界坐标）。不给 x/y 时自动放到不重叠的位置。agentId 可关联到某个 agent。",
    input: z.object({
      kind: CardKindSchema.describe("note | link | todo"),
      text: z.string().min(1).max(4000).describe("卡片内容"),
      url: z.string().url().optional().describe("link 卡片的地址"),
      workspaceId: z.string().optional().describe("放进哪个工作区框"),
      agentId: z.string().optional().describe("关联的 agent"),
      x: z.number().optional(),
      y: z.number().optional(),
    }),
    run: async (input, env) => {
      if (input.kind === "link" && !input.url) throw new ToolError("link 卡片需要 url");
      if ((input.x === undefined) !== (input.y === undefined)) throw new ToolError("x 和 y 要么都给，要么都不给");
      const scope = await loadScope(env.paseo, session.projectId);
      if (input.workspaceId) requireCanvasWorkspace(scope, input.workspaceId);
      if (input.agentId) requireAgent(scope, input.agentId);
      const id = newId("c");
      const now = new Date().toISOString();
      const stored = await mutateBoard(session.projectId, env.actor, `新建${KIND_LABEL[input.kind]}「${clip(input.text, 16)}」`, (board) => {
        const workspaceId = input.workspaceId ?? null;
        const pos = input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : defaultCardPos(board, workspaceId);
        const card: Card = {
          id,
          kind: input.kind,
          text: input.text,
          url: input.url ?? null,
          done: false,
          workspaceId,
          agentId: input.agentId ?? null,
          pos,
          createdBy: env.actor,
          createdAt: now,
          updatedAt: now,
        };
        return { ...board, cards: [...board.cards, card] };
      });
      return { card: cardRow(findCard(stored.board, id)), boardRevision: stored.revision };
    },
  });

  const update = canvasTool(session, {
    name: "canvas_card_update",
    level: "L1",
    title: "修改卡片",
    description: "修改一张卡片的文字、完成状态（todo）或链接。只传要改的字段。",
    input: z.object({
      id: z.string().describe("卡片 id"),
      text: z.string().min(1).max(4000).optional(),
      done: z.boolean().optional(),
      url: z.string().url().nullable().optional().describe("null 清除链接"),
    }),
    run: async (input, env) => {
      if (input.text === undefined && input.done === undefined && input.url === undefined) throw new ToolError("没有要修改的字段");
      const stored = await mutateBoard(session.projectId, env.actor, "修改卡片", (board) => {
        const card = findCard(board, input.id);
        const next: Card = {
          ...card,
          ...(input.text !== undefined ? { text: input.text } : {}),
          ...(input.done !== undefined ? { done: input.done } : {}),
          ...(input.url !== undefined ? { url: input.url } : {}),
          updatedAt: new Date().toISOString(),
        };
        return { ...board, cards: board.cards.map((c) => (c.id === card.id ? next : c)) };
      });
      return { card: cardRow(findCard(stored.board, input.id)), boardRevision: stored.revision };
    },
  });

  const remove = canvasTool(session, {
    name: "canvas_card_remove",
    level: "L1",
    title: "删除卡片",
    description: "删除一张卡片。用户本人建的卡片需要 L3 权限。删除可以由用户在画布上撤销。",
    input: z.object({ id: z.string().describe("卡片 id") }),
    run: async (input, env) => {
      const stored = await mutateBoard(session.projectId, env.actor, "删除卡片", (board) => {
        const card = findCard(board, input.id);
        if (card.createdBy === "user" && !levelAtLeast(env.level, "L3")) {
          throw new ToolError("这张卡片是用户建的，删除需要 L3 权限。可以改成标记完成，或在回复里建议用户删除");
        }
        return { ...board, cards: board.cards.filter((c) => c.id !== card.id) };
      });
      return { removed: input.id, boardRevision: stored.revision };
    },
  });

  const region = canvasTool(session, {
    name: "canvas_region_update",
    level: "L1",
    title: "调整工作区框",
    description:
      "收起/展开一个工作区框，或固定它在画布上的位置（x/y 世界坐标）。x/y 传 null 取消固定，回到自动布局。已经固定的框再移动或取消固定需要 L3 权限。",
    input: z.object({
      workspaceId: z.string(),
      collapsed: z.boolean().optional(),
      x: z.number().nullable().optional(),
      y: z.number().nullable().optional(),
    }),
    run: async (input, env) => {
      const unpin = input.x === null || input.y === null;
      const pin = typeof input.x === "number" && typeof input.y === "number";
      if (!unpin && !pin && (input.x !== undefined || input.y !== undefined)) throw new ToolError("固定位置需要同时给 x 和 y");
      if (input.collapsed === undefined && !pin && !unpin) throw new ToolError("没有要修改的字段");
      const scope: Scope = await loadScope(env.paseo, session.projectId);
      const ws = requireCanvasWorkspace(scope, input.workspaceId);
      const parts = [input.collapsed === true ? "收起" : input.collapsed === false ? "展开" : "", pin ? "移动" : unpin ? "取消固定" : ""].filter(Boolean);
      const stored = await mutateBoard(session.projectId, env.actor, `${parts.join("并")}工作区「${clip(ws.name, 16)}」`, (board) => {
        const current = board.regions[ws.id] ?? { pos: null, collapsed: false };
        if ((pin || unpin) && current.pos && !levelAtLeast(env.level, "L3")) {
          throw new ToolError("这个工作区框已经被固定，移动或取消固定需要 L3 权限");
        }
        const next = {
          pos: pin ? { x: input.x as number, y: input.y as number } : unpin ? null : current.pos,
          collapsed: input.collapsed ?? current.collapsed,
        };
        if (next.collapsed === current.collapsed && JSON.stringify(next.pos) === JSON.stringify(current.pos)) return board;
        return { ...board, regions: { ...board.regions, [ws.id]: next } };
      });
      return { workspaceId: ws.id, region: stored.board.regions[ws.id], boardRevision: stored.revision };
    },
  });

  return [read, create, update, remove, region];
}
