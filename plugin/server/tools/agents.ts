/// <reference types="node" />
import { z } from "zod";
import { DEFAULT_ROLE_POLICIES, LABELS } from "../../shared/orchestration";
import { createWorkspaceRegion } from "../actions";
import { emitPacketEvent, markRecentInternalTrigger } from "../events";
import { defaultMasterCallbackRelay, DispatchNotifySchema, resolveDispatchNotify } from "../master-callback";
import {
  canvasTool,
  clip,
  isOnCanvas,
  listActiveCanvasWorkspaces,
  listRunningDispatchedAgents,
  loadScope,
  requireAgent,
  requireWorkspace,
  ToolError,
  type CanvasTool,
  type Scope,
  type ToolSession,
} from "./scope";

/** `provider/model`; a bare model name is taken to be on the Master's own provider. */
export function resolveModel(requested: string | undefined, master: { provider: string; model: string | null } | null): string {
  const fallbackProvider = master?.provider ?? "claude";
  if (requested?.trim()) {
    const value = requested.trim();
    return value.includes("/") ? value : `${fallbackProvider}/${value}`;
  }
  if (master?.model) return `${master.provider}/${master.model}`;
  if (master) return master.provider;
  throw new ToolError("读不到 Master 自己的模型，请显式指定 model（provider/model）");
}

function assertWorkspaceBudget(scope: Scope, maxActiveWorkspaces: number): void {
  if (maxActiveWorkspaces <= 0) return;
  const active = listActiveCanvasWorkspaces(scope);
  if (active.length < maxActiveWorkspaces) return;
  const list = active.map((w) => `${w.name} (${w.id})`).join("、");
  throw new ToolError(
    `画布活跃工作区已达上限（${active.length}/${maxActiveWorkspaces}），禁止继续新建碎片工作区。请优先传 workspaceId 复用已有领域工作区：${list}；或先征得用户同意归档旧工作区，或让用户在 InfiniPanel 设置中调高「活跃工作区上限」。`,
  );
}

function assertConcurrencyBudget(scope: Scope, maxConcurrent: number): void {
  if (maxConcurrent <= 0) return;
  const running = listRunningDispatchedAgents(scope);
  if (running.length < maxConcurrent) return;
  const list = running.map((a) => `${a.title || a.id} (${a.id}, ${a.status})`).join("、");
  throw new ToolError(
    `并发派发代理已达上限（${running.length}/${maxConcurrent}）。当前正在运行的派发任务：${list}。请等待已派发任务自动回传结果，或用 send_to_agent 与已有会话沟通，不要无止境继续新起代理（如需更高并发，用户可在 InfiniPanel 设置中调高「最大并行派发代理数」）。`,
  );
}

export function agentTools(session: ToolSession): CanvasTool[] {
  const workspaceCreate = canvasTool(session, {
    name: "workspace_create",
    level: "L2",
    title: "新建工作区",
    description:
      "在本项目目录下新建一个长期领域工作区，并在画布上画出它的工作区框（受项目「活跃工作区上限」约束）。返回 workspaceId。请勿为每个一次性小任务新建单会话工作区；优先复用已有领域工作区。",
    input: z.object({ title: z.string().min(1).max(80).describe("工作区名称") }),
    run: async (input, env) => {
      const scope = await loadScope(env.paseo, session.projectId);
      const roles = (await session.getRoles?.()) ?? DEFAULT_ROLE_POLICIES;
      assertWorkspaceBudget(scope, roles.maxActiveWorkspaces);
      const { workspaceId } = await createWorkspaceRegion(env.paseo, { projectId: session.projectId, title: input.title, pos: null, actor: env.actor });
      return { workspaceId, title: input.title.trim() };
    },
  });

  const dispatch = canvasTool(session, {
    name: "dispatch_task",
    level: "L2",
    title: "派发任务",
    description:
      "把一项任务派发给一个新的 Main agent：优先传 workspaceId 放入已有的长期领域工作区（同一工作区可并排运行多个 Main 会话）；仅在开辟全新主题域或需要独立隔离环境时，才显式传 newWorkspaceTitle 新建工作区（受活跃工作区上限与并行派发上限约束）。model 用 provider/model 格式，默认与 Master 相同；可指定 modeId（如 auto）与 thinking（如 low/medium/high），未指定时沿用项目默认派发设置。任务完成后会自动把结论摘要与同批进度回传给你（可用 notify 指定 each/all_done/none）。返回新 agent 的 id。",
    input: z.object({
      task: z.string().min(1).max(20000).describe("交给 Main 的完整任务说明"),
      title: z.string().max(80).optional().describe("Main 的标题，默认取任务开头"),
      workspaceId: z.string().optional().describe("优先：放入已有领域工作区"),
      newWorkspaceTitle: z.string().max(80).optional().describe("仅开辟全新主题域时使用：新建工作区并放进去"),
      model: z.string().optional().describe("provider/model，例如 claude/claude-opus-5-5"),
      modeId: z.string().max(64).optional().describe("可选 Paseo 会话权限模式（例如 auto），留空则使用项目默认派发模式"),
      thinking: z.string().max(32).optional().describe("可选思考档位（例如 off/low/medium/high/max），留空则使用项目默认"),
      notify: DispatchNotifySchema.optional().describe("完成回传策略：each（完成后自动回报/突发合并）| all_done（等同批派发全结束后统一汇报）| none（不自动回传）"),
    }),
    run: async (input, env) => {
      if (input.workspaceId && input.newWorkspaceTitle) throw new ToolError("workspaceId 和 newWorkspaceTitle 只能给一个");
      const scope = await loadScope(env.paseo, session.projectId);
      const roles = (await session.getRoles?.()) ?? DEFAULT_ROLE_POLICIES;
      assertConcurrencyBudget(scope, roles.maxConcurrentDispatchedAgents);

      const master = scope.snapshot.agents.find((a) => a.id === session.masterId) ?? null;
      const provider = resolveModel(input.model, master);
      const dispatchDefaults = (await session.getDispatchDefaults?.()) ?? { modeId: "", thinking: "" };
      const modeId = input.modeId?.trim() || dispatchDefaults.modeId || undefined;
      const thinkingOptionId = input.thinking?.trim() || dispatchDefaults.thinking || undefined;
      const title = input.title?.trim() || clip(input.task, 40);

      let workspaceId: string;
      let createdWorkspace = false;
      if (input.workspaceId) {
        workspaceId = requireWorkspace(scope, input.workspaceId).id;
      } else {
        const active = listActiveCanvasWorkspaces(scope);
        if (!input.newWorkspaceTitle?.trim() && active.length > 0) {
          const list = active.map((w) => `${w.name} (${w.id})`).join("、");
          throw new ToolError(
            `请先显式指定目标 workspaceId 复用已有领域工作区（避免每个小任务新建 1-agent 碎片工作区）。当前可复用工作区：${list}。仅在确需开辟全新长期主题域或独立 worktree 时，才显式传 newWorkspaceTitle 新建工作区。`,
          );
        }
        assertWorkspaceBudget(scope, roles.maxActiveWorkspaces);
        const wsTitle = input.newWorkspaceTitle?.trim() || title;
        workspaceId = (await createWorkspaceRegion(env.paseo, { projectId: session.projectId, title: wsTitle, pos: null, actor: env.actor })).workspaceId;
        createdWorkspace = true;
      }

      const handle = await env.paseo.workspaces.ref(workspaceId).agents.create({
        config: {
          provider,
          ...(modeId ? { modeId } : {}),
          ...(thinkingOptionId ? { thinkingOptionId } : {}),
        },
        title,
        prompt: input.task,
        labels: { [LABELS.dispatchedBy]: session.masterId, [LABELS.project]: session.projectId },
      });
      const callbackMode = (await session.getCallbackMode?.()) ?? "coalesce";
      const notify = resolveDispatchNotify(input.notify, callbackMode);
      await defaultMasterCallbackRelay.arm({
        projectId: session.projectId,
        agentId: handle.id,
        workspaceId,
        title,
        masterId: session.masterId,
        notify,
      });
      markRecentInternalTrigger(handle.id);
      emitPacketEvent(session.projectId, {
        kind: "dispatch",
        from: { type: "control" },
        to: { type: "agent", id: handle.id, workspaceId },
        label: clip(title, 18),
      });
      return {
        agentId: handle.id,
        workspaceId,
        createdWorkspace,
        model: provider,
        ...(modeId ? { modeId } : {}),
        ...(thinkingOptionId ? { thinking: thinkingOptionId } : {}),
        title,
        notify,
      };
    },
  });

  const send = canvasTool(session, {
    name: "send_to_agent",
    level: "L2",
    title: "给 agent 发消息",
    description: "给本项目里的某个 agent 发一条消息（追问、补充要求、让它汇报进度）。消息采用队列方式送达，不会打断正在运行的回合；对方回复结束后会自动把结论回传给你。",
    input: z.object({
      agentId: z.string(),
      text: z.string().min(1).max(20000),
      notify: DispatchNotifySchema.optional().describe("可选覆盖本轮完成后的自动回传策略：each | all_done | none"),
    }),
    run: async (input, env) => {
      if (input.agentId === session.masterId) throw new ToolError("不能给自己发消息");
      const scope = await loadScope(env.paseo, session.projectId);
      const agent = requireAgent(scope, input.agentId);
      const callbackMode = (await session.getCallbackMode?.()) ?? "coalesce";
      const notify = resolveDispatchNotify(input.notify, callbackMode);
      await defaultMasterCallbackRelay.arm({
        projectId: session.projectId,
        agentId: agent.id,
        workspaceId: agent.workspaceId,
        title: agent.title || agent.id,
        masterId: session.masterId,
        notify,
      });
      markRecentInternalTrigger(agent.id);
      await env.paseo.agents.ref(agent.id).send(input.text, {
        sourceAgentId: session.masterId,
        activeTurnBehavior: "queue",
      });
      const onCanvasTarget = agent.workspaceId ? isOnCanvas(scope.board, agent.workspaceId) : false;
      emitPacketEvent(session.projectId, {
        kind: onCanvasTarget ? "message" : "external_out",
        from: { type: "control" },
        to: onCanvasTarget ? { type: "agent", id: agent.id, workspaceId: agent.workspaceId } : { type: "external" },
        label: onCanvasTarget ? undefined : clip(agent.title || "外部代理", 18),
      });
      return { sent: true, agentId: agent.id, title: agent.title, status: agent.status, notify };
    },
  });

  const archive = canvasTool(session, {
    name: "agent_archive",
    level: "L3",
    title: "归档 agent",
    description: "归档本项目里的一个 agent（停止并收进归档区）。只在任务已经完成、或用户明确要求时使用。",
    input: z.object({ agentId: z.string() }),
    run: async (input, env) => {
      if (input.agentId === session.masterId) throw new ToolError("不能归档自己");
      const scope = await loadScope(env.paseo, session.projectId);
      const agent = requireAgent(scope, input.agentId);
      const result = await env.paseo.agents.ref(agent.id).archive();
      return { archived: agent.id, title: agent.title, archivedAt: result.archivedAt };
    },
  });

  return [workspaceCreate, dispatch, send, archive];
}
