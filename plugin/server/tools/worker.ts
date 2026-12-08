import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { CardColorSchema, CardKindSchema, type Board, type Card } from "../../shared/model";
import { WORKER_TOOL_NAMES, type RolePolicies, type WorkerToolName } from "../../shared/orchestration";
import { listWorkspaces } from "../snapshot";
import { mutateBoard, readStoredBoard } from "../store";
import { defaultCardPos } from "./canvas";
import { clip, isOnCanvas, newId, ToolError } from "./scope";

export interface WorkerSession {
  agentId: string;
  workspaceId: string;
  projectId: string;
  isSub: boolean;
  getRoles: () => Promise<RolePolicies>;
}

export function workerCardsAllowed(roles: RolePolicies, isSub: boolean): boolean {
  return isSub ? roles.subCanEditRegionCards : roles.mainCanEditRegionCards;
}

export function workerTools(session: WorkerSession): AgentToolDefinition[] {
  const { projectId, workspaceId, agentId } = session;
  const actor = `agent:${agentId}`;
  const belongs = (card: Card) => card.workspaceId === workspaceId;

  async function requireAccess(board: Board) {
    if (!isOnCanvas(board, workspaceId)) throw new ToolError("当前工作区已离开画布");
    if (!workerCardsAllowed(await session.getRoles(), session.isSub)) {
      throw new ToolError("当前角色的工作区卡片编辑权限已关闭");
    }
  }

  function tool<Input extends z.ZodType>(
    name: WorkerToolName,
    description: string,
    input: Input,
    run: (input: z.output<Input>) => Promise<Record<string, unknown>>,
  ): AgentToolDefinition {
    return defineAgentTool({
      name, description, input,
      async execute(args, context) {
        try {
          if (context.agent.id !== agentId || context.agent.workspaceId !== workspaceId) {
            throw new ToolError("这个工具只属于当前 agent 的工作区");
          }
          const workspace = (await listWorkspaces(context.paseo, projectId))
            .find((row) => row.id === workspaceId && row.projectId === projectId && !row.archivingAt);
          if (!workspace) throw new ToolError("当前工作区已归档或不在本项目中");
          context.signal.throwIfAborted();
          const result = await run(args);
          return { text: JSON.stringify(result), structuredContent: result };
        } catch (error) {
          return { isError: true, text: error instanceof Error ? error.message : String(error) };
        }
      },
    });
  }

  const [readName, createName, updateName] = WORKER_TOOL_NAMES;
  const text = z.string().min(1).max(4000);
  const title = z.string().max(120);
  const url = z.string().url();
  const filePath = z.string().max(500);

  return [
    tool(readName, "读取当前工作区的卡片和待办。", z.strictObject({}), async () => {
      const stored = await readStoredBoard(projectId);
      if (!stored) throw new ToolError("这个项目还没有画布");
      await requireAccess(stored.board);
      return { cards: stored.board.cards.filter(belongs), boardRevision: stored.revision };
    }),
    tool(createName, "在当前工作区新建 note、todo、link 或 file 卡片。链接卡片需要 url。", z.strictObject({
      kind: CardKindSchema, text, title: title.optional(), url: url.optional(),
      filePath: filePath.optional(), color: CardColorSchema.optional(),
    }), async (input) => {
      const id = newId("c");
      const stored = await mutateBoard(projectId, actor, `新建工作区卡片「${clip(input.title || input.text, 16)}」`, async (board) => {
        await requireAccess(board);
        if (input.kind === "link" && !input.url) throw new ToolError("link 卡片需要 url");
        if (input.kind === "image" && !input.url) throw new ToolError("image 卡片需要图片 url");
        const now = new Date().toISOString();
        const card: Card = {
          ...input, id, workspaceId, agentId, createdBy: actor, source: "auto",
          url: input.url ?? null,
          done: false,
          pos: defaultCardPos(board, workspaceId, {
            kind: input.kind,
            title: input.title ?? null,
            text: input.text,
            url: input.url ?? null,
            filePath: input.filePath ?? null,
          }),
          createdAt: now, updatedAt: now,
        };
        return { ...board, cards: [...board.cards, card] };
      });
      return { card: stored.board.cards.find((card) => card.id === id), boardRevision: stored.revision };
    }),
    tool(updateName, "修改当前工作区卡片的指定字段。将待办的 done 设为 true 可标记完成。", z.strictObject({
      id: z.string(), text: text.optional(), title: title.nullable().optional(), done: z.boolean().optional(),
      url: url.nullable().optional(), filePath: filePath.nullable().optional(), color: CardColorSchema.nullable().optional(),
    }), async ({ id, ...patch }) => {
      const stored = await mutateBoard(projectId, actor, "修改工作区卡片", async (board) => {
        await requireAccess(board);
        const card = board.cards.find((item) => item.id === id && belongs(item));
        if (!card) throw new ToolError("找不到当前工作区内的这张卡片");
        const changed = Object.entries(patch).filter(([key, value]) =>
          value !== undefined && value !== card[key as keyof typeof patch]);
        if (!changed.length) return board;
        const next = { ...card, ...Object.fromEntries(changed), updatedAt: new Date().toISOString() };
        return { ...board, cards: board.cards.map((item) => item === card ? next : item) };
      });
      return { card: stored.board.cards.find((card) => card.id === id && belongs(card)), boardRevision: stored.revision };
    }),
  ];
}
