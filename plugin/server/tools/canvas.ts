/// <reference types="node" />
import { z } from "zod";
import { SNAPSHOT_DETAILS, SNAPSHOT_SCOPES, SNAPSHOT_THEMES } from "../../shared/canvas-render";
import { CARD_GAP, CARD_SIZE, estimateCardSize, nextCardSlot, type CardSizeInput } from "../../shared/card-layout";
import type { AgentView, Board, Card, Point, Section } from "../../shared/model";
import { CardColorSchema, CardKindSchema, PointSchema } from "../../shared/model";
import { DEFAULT_ROLE_POLICIES, levelAtLeast } from "../../shared/orchestration";
import { captureCanvasSnapshot } from "../canvas-snapshot";
import { mutateBoard } from "../store";
import {
  canvasTool,
  clip,
  isOnCanvas,
  listActiveCanvasWorkspaces,
  listRunningDispatchedAgents,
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

/** Default placement grid. Free cards stack in a column below the control zone, outside auto layout. */
export const CARD_SLOT = { w: CARD_SIZE.note.w, h: CARD_SIZE.note.h, gap: CARD_GAP } as const;
const CTRL_DEFAULT: Point = { x: 0, y: 0 };
/** Control zone height in the client layout (client/layout.ts G.ctrlH); free cards stack below it. */
const CTRL_H = 292;

/** First free slot in a column, skipping existing cards' true estimated heights in the same space. */
export function defaultCardPos(board: Board, workspaceId: string | null, candidate?: CardSizeInput): Point {
  const ctrl = board.ctrlPos ?? CTRL_DEFAULT;
  const origin: Point =
    // Free cards: a column below the control zone (world coordinates stay non-negative).
    // Region cards: the region's card lane, right of its agent trees; positions are lane-relative.
    workspaceId === null ? { x: Math.max(0, ctrl.x), y: Math.max(0, ctrl.y) + CTRL_H + 24 } : { x: 0, y: 0 };
  const existing = board.cards.filter((c) => c.workspaceId === workspaceId);
  const newSize = candidate ? estimateCardSize(candidate) : { w: CARD_SLOT.w, h: CARD_SLOT.h };
  return nextCardSlot(existing, origin, newSize, CARD_GAP);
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
    title: c.title ?? null,
    text: c.text,
    url: c.url,
    filePath: c.filePath ?? null,
    ...(c.imageId ? { imageId: c.imageId, imageWidth: c.imageWidth ?? null, imageHeight: c.imageHeight ?? null } : {}),
    ...(c.locked ? { locked: true } : {}),
    color: c.color ?? "default",
    done: c.done,
    workspaceId: c.workspaceId,
    agentId: c.agentId,
    pos: c.pos,
    createdBy: c.createdBy,
    source: c.source ?? (c.createdBy.startsWith("agent:") ? "master" : "user"),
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

function sectionRow(section: Section) {
  const { pos, color, ...fields } = section;
  return { ...fields, color: color ?? "default", pinnedPos: pos ?? null };
}

function findSection(board: Board, id: string): Section {
  const section = board.sections?.find((entry) => entry.id === id);
  if (!section) throw new ToolError(`找不到分区 ${id}`);
  return section;
}

function checkSectionMembers(board: Board, workspaceIds: string[], currentId?: string): void {
  for (const id of workspaceIds) {
    if (!isOnCanvas(board, id)) throw new ToolError(`工作区 ${id} 不在画布上`);
    const other = board.sections?.find((section) => section.id !== currentId && section.workspaceIds.includes(id));
    if (other) throw new ToolError(`工作区 ${id} 已属于分区「${other.title}」，请先从该分区移除`);
  }
}

function samePosition(a: Point | null | undefined, b: Point | null | undefined): boolean {
  return a?.x === b?.x && a?.y === b?.y;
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
      ...(region.locked ? { locked: true } : {}),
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

  const roles = (await session.getRoles?.()) ?? DEFAULT_ROLE_POLICIES;
  const dispatchDefaults = (await session.getDispatchDefaults?.()) ?? { modeId: "", thinking: "" };
  const activeWorkspaces = listActiveCanvasWorkspaces(scope).length;
  const runningDispatchedAgents = listRunningDispatchedAgents(scope).length;

  return {
    project: snapshot.project ? { id: snapshot.project.id, name: snapshot.project.name, rootPath: snapshot.project.rootPath } : { id: session.projectId },
    you: { agentId: session.masterId, level: env.level },
    boardRevision: scope.revision,
    limits: {
      activeWorkspaces,
      maxActiveWorkspaces: roles.maxActiveWorkspaces,
      runningDispatchedAgents,
      maxConcurrentDispatchedAgents: roles.maxConcurrentDispatchedAgents,
      defaultDispatchModeId: dispatchDefaults.modeId || null,
      defaultDispatchThinking: dispatchDefaults.thinking || null,
    },
    control: {
      workspaceId: board.controlWorkspaceId,
      agents: (board.controlWorkspaceId ? byWorkspace.get(board.controlWorkspaceId) ?? [] : []).map(agentRow),
    },
    regions,
    sections: (board.sections ?? []).filter((s) => !workspaceId || s.workspaceIds.includes(workspaceId)).map(sectionRow),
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

const KIND_LABEL: Record<Card["kind"], string> = { note: "便签", link: "链接", todo: "待办", file: "文件", image: "图片" };

export function canvasTools(session: ToolSession): CanvasTool[] {
  const read = canvasTool(session, {
    name: "canvas_read",
    level: "L0",
    title: "读取画布",
    description:
      "读取本项目 InfiniPanel 画布的当前状态：项目信息、活跃工作区与并行派发配额（limits）、主题分区、各工作区框（id/名称/状态/是否收起/固定位置）、每个工作区里的 agent（id/标题/状态/角色/父 agent/是否需要介入）、卡片和最近 10 条画布改动记录。做任何操作前先调用它。detail=summary 只给结构和卡片数量；cards 附带全部卡片；full 再附带最近活跃的若干 agent 的最近几条对话（较慢）。workspaceId 可只看一个工作区。",
    input: z.object({
      detail: z.enum(["summary", "cards", "full"]).default("summary").describe("summary | cards | full"),
      workspaceId: z.string().optional().describe("只读取这个工作区"),
    }),
    run: (input, env) => readCanvas(env, input.detail, input.workspaceId),
  });

  const snapshotTool = canvasTool(session, {
    name: "canvas_snapshot",
    level: "L0",
    title: "画布视觉快照与诊断",
    description:
      "捕获当前 InfiniPanel 画布的高清 PNG 截图并返回本地路径（imagePath）、编号→真实ID与矩形坐标的 legend 映射以及几何诊断（overlaps/outliers/crowdedWorkspaces）。前端窗口打开时直接对真实 UI 画布做所见即所得（WYSIWYG）捕获并叠加 [W1]/[S1]/[C1]/[CTRL] 编号角标、世界坐标尺与重叠红框；无前端窗口时自动回退至服务端无头矢量渲染（通过 captureMode 标明来源）。多模态模型可直接用图像/文件读取工具查看 imagePath，再按 legend 中的 ID 精准调整布局。scope 支持 overview/section/workspace/rect；render=false 仅返回几何诊断。",
    input: z.object({
      scope: z.enum(SNAPSHOT_SCOPES).default("overview").describe("overview | section | workspace | rect"),
      sectionId: z.string().optional().describe("scope='section' 时的分区 ID"),
      workspaceId: z.string().optional().describe("scope='workspace' 时的工作区 ID"),
      rect: z
        .object({
          x: z.number(),
          y: z.number(),
          w: z.number().positive(),
          h: z.number().positive(),
        })
        .optional()
        .describe("scope='rect' 时的世界坐标矩形 { x, y, w, h }"),
      annotate: z.boolean().default(true).describe("是否叠加 [W1]/[S1]/[C1] 编号角标、坐标标尺和重叠警示框（默认 true）"),
      theme: z.enum(SNAPSHOT_THEMES).default("auto").describe("auto（默认，跟随实时 UI 主题）| dark | light"),
      detail: z.enum(SNAPSHOT_DETAILS).default("standard").describe("low(1024px) | standard(1600px) | high(2200px)"),
      showWires: z.boolean().default(true).describe("是否显示连线"),
      render: z.boolean().default(true).describe("设为 false 时跳过图片渲染，仅快速返回 legend 与几何诊断"),
    }),
    run: async (input, env) => {
      const scope = await loadScope(env.paseo, session.projectId);
      if (input.scope === "workspace" && input.workspaceId) requireCanvasWorkspace(scope, input.workspaceId);
      try {
        const out = await captureCanvasSnapshot(
          { projectId: session.projectId, board: scope.board, snapshot: scope.snapshot, revision: scope.revision },
          input,
        );
        return out as unknown as Record<string, unknown>;
      } catch (error) {
        throw new ToolError(error instanceof Error ? error.message : String(error));
      }
    },
  });

  const create = canvasTool(session, {
    name: "canvas_card_create",
    level: "L1",
    title: "新建卡片",
    description:
      "在画布上新建一张卡片：note 便签、link 链接（需要 url）、todo 待办、file 文件（建议提供 filePath）。给 workspaceId 时卡片会自动排在该工作区框内 agent 树右侧的独立卡片栏中（x/y 是卡片栏内相对坐标，(0, 0) 绝不会遮挡 agent 卡片）；不给 workspaceId 则是自由卡片（x/y 是画布世界坐标）。不给 x/y 时自动放到不重叠的位置。agentId 可关联到某个 agent。",
    input: z.object({
      kind: CardKindSchema.describe("note | link | todo | file | image"),
      title: z.string().max(120).optional().describe("可选标题"),
      text: z.string().min(1).max(4000).describe("卡片内容"),
      url: z.string().url().optional().describe("link / image 卡片的地址"),
      filePath: z.string().max(500).optional().describe("file 卡片的文件路径"),
      color: CardColorSchema.optional().describe("卡片配色：default | amber | blue | green | rose | purple"),
      workspaceId: z.string().optional().describe("放进哪个工作区框"),
      agentId: z.string().optional().describe("关联的 agent"),
      x: z.number().optional(),
      y: z.number().optional(),
    }),
    run: async (input, env) => {
      if (input.kind === "link" && !input.url) throw new ToolError("link 卡片需要 url");
      if (input.kind === "image" && !input.url) throw new ToolError("image 卡片需要图片 url");
      if ((input.x === undefined) !== (input.y === undefined)) throw new ToolError("x 和 y 要么都给，要么都不给");
      const scope = await loadScope(env.paseo, session.projectId);
      if (input.workspaceId) requireCanvasWorkspace(scope, input.workspaceId);
      if (input.agentId) requireAgent(scope, input.agentId);
      const id = newId("c");
      const now = new Date().toISOString();
      const stored = await mutateBoard(session.projectId, env.actor, `新建${KIND_LABEL[input.kind]}「${clip(input.text, 16)}」`, (board) => {
        const workspaceId = input.workspaceId ?? null;
        const pos =
          input.x !== undefined && input.y !== undefined
            ? { x: input.x, y: input.y }
            : defaultCardPos(board, workspaceId, {
                kind: input.kind,
                title: input.title ?? null,
                text: input.text,
                url: input.url ?? null,
                filePath: input.filePath ?? null,
              });
        const card: Card = {
          id,
          kind: input.kind,
          title: input.title ?? null,
          text: input.text,
          url: input.url ?? null,
          filePath: input.filePath ?? null,
          color: input.color ?? null,
          done: false,
          workspaceId,
          agentId: input.agentId ?? null,
          pos,
          createdBy: env.actor,
          source: "master",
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
    description: "修改一张卡片的标题、文字、完成状态（todo）、配色或链接。只传要改的字段。",
    input: z.object({
      id: z.string().describe("卡片 id"),
      title: z.string().max(120).nullable().optional(),
      text: z.string().min(1).max(4000).optional(),
      done: z.boolean().optional(),
      color: CardColorSchema.nullable().optional(),
      url: z.string().url().nullable().optional().describe("null 清除链接"),
      filePath: z.string().max(500).nullable().optional(),
    }),
    run: async (input, env) => {
      if (
        input.title === undefined &&
        input.text === undefined &&
        input.done === undefined &&
        input.color === undefined &&
        input.url === undefined &&
        input.filePath === undefined
      ) {
        throw new ToolError("没有要修改的字段");
      }
      const stored = await mutateBoard(session.projectId, env.actor, "修改卡片", (board) => {
        const card = findCard(board, input.id);
        const next: Card = {
          ...card,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.text !== undefined ? { text: input.text } : {}),
          ...(input.done !== undefined ? { done: input.done } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
          ...(input.url !== undefined ? { url: input.url } : {}),
          ...(input.filePath !== undefined ? { filePath: input.filePath } : {}),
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
        if (card.locked) {
          throw new ToolError("这张卡片已锁定，请先在画布解锁后再删除");
        }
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
      "收起/展开一个工作区框，或固定它在画布上的位置（x/y 世界坐标）。x/y 传 null 取消固定，回到自动布局。已经固定的框再移动或取消固定需要达到项目设置的权限。",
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
      const pinnedLevel = await session.getPinnedMoveMinLevel?.() ?? "L3";
      const stored = await mutateBoard(session.projectId, env.actor, `${parts.join("并")}工作区「${clip(ws.name, 16)}」`, (board) => {
        const current = board.regions[ws.id] ?? { pos: null, collapsed: false };
        const next = {
          ...current,
          pos: pin ? { x: input.x as number, y: input.y as number } : unpin ? null : current.pos,
          collapsed: input.collapsed ?? current.collapsed,
        };
        const moved = !samePosition(next.pos, current.pos);
        if (moved && current.locked) {
          throw new ToolError("这个工作区已锁定，请先在画布解锁后再移动或取消固定");
        }
        if (moved && current.pos && !levelAtLeast(env.level, pinnedLevel)) {
          throw new ToolError(`这个工作区框已经被固定，移动或取消固定需要 ${pinnedLevel} 权限`);
        }
        if (next.collapsed === current.collapsed && !moved) return board;
        return { ...board, regions: { ...board.regions, [ws.id]: next } };
      });
      return { workspaceId: ws.id, region: stored.board.regions[ws.id], boardRevision: stored.revision };
    },
  });

  const sectionTitle = z.string().trim().min(1).max(120);
  const workspaceIds = z.array(z.string()).max(500);
  const sectionCreate = canvasTool(session, {
    name: "canvas_section_create",
    level: "L1",
    title: "新建主题分区",
    description: "在本项目画布新建主题分区。可加入已在画布且尚未分组的工作区。返回新分区 id。",
    input: z.object({ title: sectionTitle, color: CardColorSchema.optional(), workspaceIds: workspaceIds.default([]) }),
    run: async (input, env) => {
      const scope = await loadScope(env.paseo, session.projectId);
      const ids = [...new Set(input.workspaceIds)];
      for (const id of ids) requireCanvasWorkspace(scope, id);
      const section: Section = { ...input, id: newId("s"), workspaceIds: ids, collapsed: false, pos: null };
      const stored = await mutateBoard(session.projectId, env.actor, `新建分区「${clip(section.title, 16)}」`, (board) => {
        checkSectionMembers(board, ids);
        return { ...board, sections: [...(board.sections ?? []), section] };
      });
      return { section: sectionRow(section), boardRevision: stored.revision };
    },
  });

  const sectionUpdate = canvasTool(session, {
    name: "canvas_section_update",
    level: "L1",
    title: "调整主题分区",
    description: "更新主题分区的标题、配色或收起状态。workspaceIds 替换成员列表，addWorkspaceIds/removeWorkspaceIds 增减成员。pinnedPos 设世界坐标，null 取消固定。移动或取消固定已有位置需要达到项目设置的权限。",
    input: z.object({
      id: z.string(),
      title: sectionTitle.optional(),
      color: CardColorSchema.nullable().optional(),
      collapsed: z.boolean().optional(),
      workspaceIds: workspaceIds.optional(),
      addWorkspaceIds: workspaceIds.optional(),
      removeWorkspaceIds: workspaceIds.optional(),
      pinnedPos: PointSchema.nullable().optional(),
    }).refine((input) => input.workspaceIds === undefined || (!input.addWorkspaceIds && !input.removeWorkspaceIds),
      "workspaceIds 不能与增减成员参数同时使用"),
    run: async ({ id, workspaceIds, addWorkspaceIds, removeWorkspaceIds, pinnedPos, ...fields }, env) => {
      const additions = workspaceIds ?? addWorkspaceIds;
      if (additions?.length) {
        const scope = await loadScope(env.paseo, session.projectId);
        for (const workspaceId of additions) requireCanvasWorkspace(scope, workspaceId);
      }
      const pinnedLevel = await session.getPinnedMoveMinLevel?.() ?? "L3";
      const stored = await mutateBoard(session.projectId, env.actor, "调整主题分区", (board) => {
        const section = findSection(board, id);
        if (pinnedPos !== undefined && section.locked && !samePosition(section.pos, pinnedPos)) {
          throw new ToolError("这个分区已锁定，请先在画布解锁后再移动或取消固定");
        }
        if (pinnedPos !== undefined && section.pos && !samePosition(section.pos, pinnedPos) && !levelAtLeast(env.level, pinnedLevel)) {
          throw new ToolError(`这个分区已经被固定，移动或取消固定需要 ${pinnedLevel} 权限`);
        }
        if (additions) checkSectionMembers(board, additions, id);
        const removed = new Set(removeWorkspaceIds);
        const members = workspaceIds ?? [...section.workspaceIds.filter((member) => !removed.has(member)), ...(addWorkspaceIds ?? [])];
        const next = { ...section, ...fields, workspaceIds: [...new Set(members)], ...(pinnedPos !== undefined ? { pos: pinnedPos } : {}) };
        if (JSON.stringify(next) === JSON.stringify(section)) return board;
        return { ...board, sections: board.sections!.map((s) => s.id === id ? next : s) };
      });
      return { section: sectionRow(findSection(stored.board, id)), boardRevision: stored.revision };
    },
  });

  const sectionRemove = canvasTool(session, {
    name: "canvas_section_remove",
    level: "L1",
    title: "解散主题分区",
    description: "解散主题分区，保留工作区。非空分区需要 L3 权限，固定分区还需达到项目设置的权限。",
    input: z.object({ id: z.string() }),
    run: async ({ id }, env) => {
      const pinnedLevel = await session.getPinnedMoveMinLevel?.() ?? "L3";
      const stored = await mutateBoard(session.projectId, env.actor, "解散主题分区", (board) => {
        const section = findSection(board, id);
        if (section.locked) {
          throw new ToolError("这个分区已锁定，请先在画布解锁后再解散");
        }
        if (section.pos && !levelAtLeast(env.level, pinnedLevel)) {
          throw new ToolError(`解散已固定分区需要 ${pinnedLevel} 权限`);
        }
        if (section.workspaceIds.length && !levelAtLeast(env.level, "L3")) {
          throw new ToolError("解散非空分区需要 L3 权限");
        }
        const connectors = board.connectors?.filter(({ from, to }) =>
          !(from.type === "section" && from.id === id) && !(to.type === "section" && to.id === id));
        return { ...board, sections: board.sections!.filter((s) => s.id !== id), ...(connectors ? { connectors } : {}) };
      });
      return { removed: id, boardRevision: stored.revision };
    },
  });

  return [read, snapshotTool, create, update, remove, region, sectionCreate, sectionUpdate, sectionRemove];
}
