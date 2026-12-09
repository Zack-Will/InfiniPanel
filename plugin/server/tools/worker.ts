import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { CardColorSchema, CardKindSchema, type Board, type Card } from "../../shared/model";
import { WORKER_TOOL_NAMES, type RolePolicies, type WorkerToolName } from "../../shared/orchestration";
import { emitPacketEvent, markRecentInternalTrigger } from "../events";
import { findLiveMaster } from "../master";
import { defaultMasterCallbackRelay } from "../master-callback";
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

/**
 * Mid-task active escalation tool injected exclusively into Master-dispatched Main agents.
 * Automatic completion callbacks still guarantee delivery when the turn finishes; this tool lets
 * long-running workers report milestones or request coordination mid-flight.
 */
export function masterReportTool(session: {
  agentId: string;
  workspaceId: string;
  projectId: string;
  dispatchedBy: string;
}): AgentToolDefinition {
  const { agentId, workspaceId, projectId, dispatchedBy } = session;
  return defineAgentTool({
    name: "report_to_master",
    title: "向 Master 主动汇报",
    description:
      "在任务执行中途向本项目 Master 主动发送阶段进展、卡点求助或提前汇报最终结论（排队送达，不打断 Master 当前发言）。普通任务跑完后系统也会自动回传结论，无需重复调用；仅在长任务中途需要同步进度或遇阻需 Master 协调时主动调用。",
    input: z.strictObject({
      kind: z.enum(["progress", "blocked", "completed"]).default("progress").describe("progress(阶段进展) | blocked(卡点求助) | completed(最终结论)"),
      summary: z.string().min(1).max(3000).describe("汇报给 Master 的简明进展、结论或阻塞说明"),
      needsReply: z.boolean().default(false).describe("是否需要 Master 回复指令后再继续"),
    }),
    async execute(args, context) {
      try {
        if (context.agent.id !== agentId || context.agent.workspaceId !== workspaceId) {
          throw new ToolError("这个工具只属于当前被派发的 Main agent");
        }
        const stored = await readStoredBoard(projectId);
        if (!stored) throw new ToolError("这个项目还没有画布");
        const workspaces = await listWorkspaces(context.paseo, projectId);
        const ws = workspaces.find((row) => row.id === workspaceId && !row.archivingAt);
        if (!ws) throw new ToolError("当前工作区已归档或不在本项目中");
        const master = await findLiveMaster(context.paseo, projectId, stored.board.masterAgentId ?? dispatchedBy);
        if (!master) throw new ToolError("当前项目没有活跃的 Master 可接收汇报");

        const kindTitle = args.kind === "blocked" ? "卡点求助" : args.kind === "completed" ? "任务完成汇报" : "阶段进展汇报";
        const replyHint = args.needsReply ? "\n\n（该 agent 标记 needsReply=true，正在等待你的进一步指令）" : "";
        const message = [
          `[InfiniPanel Worker 主动汇报 · ${kindTitle}]`,
          `来源：工作区「${ws.name ?? workspaceId}」 · ${context.agent.title || agentId}（agent: \`${agentId}\`）`,
          "",
          args.summary.trim(),
          replyHint,
        ]
          .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
          .join("\n");

        markRecentInternalTrigger(master.id);
        await context.paseo.agents.ref(master.id).send(message, {
          sourceAgentId: agentId,
          activeTurnBehavior: "queue",
        });

        // If worker explicitly sent its final completion summary, disarm turn-end auto-callback to prevent double delivery.
        if (args.kind === "completed") {
          await defaultMasterCallbackRelay.disarm(projectId, agentId);
        }

        emitPacketEvent(projectId, {
          kind: args.kind === "blocked" ? "permission" : args.kind === "completed" ? "sub_done" : "message",
          from: { type: "agent", id: agentId, workspaceId },
          to: { type: "control" },
          label: args.kind === "blocked" ? "卡点求助" : args.kind === "completed" ? "已汇报" : "进展汇报",
        });

        const result = { delivered: true, masterId: master.id, kind: args.kind };
        return { text: JSON.stringify(result), structuredContent: result };
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  });
}
