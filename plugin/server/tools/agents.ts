/// <reference types="node" />
import { z } from "zod";
import { LABELS } from "../../shared/orchestration";
import { createWorkspaceRegion } from "../actions";
import { canvasTool, clip, loadScope, requireAgent, requireWorkspace, ToolError, type CanvasTool, type ToolSession } from "./scope";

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

export function agentTools(session: ToolSession): CanvasTool[] {
  const workspaceCreate = canvasTool(session, {
    name: "workspace_create",
    level: "L2",
    title: "新建工作区",
    description: "在本项目目录下新建一个 Paseo 工作区，并在画布上画出它的工作区框。返回 workspaceId。一般直接用 dispatch_task 的 newWorkspaceTitle 更方便。",
    input: z.object({ title: z.string().min(1).max(80).describe("工作区名称") }),
    run: async (input, env) => {
      await loadScope(env.paseo, session.projectId);
      const { workspaceId } = await createWorkspaceRegion(env.paseo, { projectId: session.projectId, title: input.title, pos: null, actor: env.actor });
      return { workspaceId, title: input.title.trim() };
    },
  });

  const dispatch = canvasTool(session, {
    name: "dispatch_task",
    level: "L2",
    title: "派发任务",
    description:
      "把一项任务派发给一个新的 Main agent：在指定工作区（workspaceId）或新建的工作区（newWorkspaceTitle）里创建 Main，任务文本作为它的第一条消息。两者都不给时按 title 新建工作区。model 用 provider/model 格式，默认与 Master 相同。返回新 agent 的 id。任务要写清目标、范围、完成标准和需要回报的内容。",
    input: z.object({
      task: z.string().min(1).max(20000).describe("交给 Main 的完整任务说明"),
      title: z.string().max(80).optional().describe("Main 的标题，默认取任务开头"),
      workspaceId: z.string().optional().describe("放进已有工作区"),
      newWorkspaceTitle: z.string().max(80).optional().describe("新建工作区并放进去"),
      model: z.string().optional().describe("provider/model，例如 claude/claude-opus-5-5"),
    }),
    run: async (input, env) => {
      if (input.workspaceId && input.newWorkspaceTitle) throw new ToolError("workspaceId 和 newWorkspaceTitle 只能给一个");
      const scope = await loadScope(env.paseo, session.projectId);
      const master = scope.snapshot.agents.find((a) => a.id === session.masterId) ?? null;
      const provider = resolveModel(input.model, master);
      const title = input.title?.trim() || clip(input.task, 40);

      let workspaceId: string;
      let createdWorkspace = false;
      if (input.workspaceId) {
        workspaceId = requireWorkspace(scope, input.workspaceId).id;
      } else {
        const wsTitle = input.newWorkspaceTitle?.trim() || title;
        workspaceId = (await createWorkspaceRegion(env.paseo, { projectId: session.projectId, title: wsTitle, pos: null, actor: env.actor })).workspaceId;
        createdWorkspace = true;
      }

      const handle = await env.paseo.workspaces.ref(workspaceId).agents.create({
        config: { provider },
        title,
        prompt: input.task,
        labels: { [LABELS.dispatchedBy]: session.masterId, [LABELS.project]: session.projectId },
      });
      return { agentId: handle.id, workspaceId, createdWorkspace, model: provider, title };
    },
  });

  const send = canvasTool(session, {
    name: "send_to_agent",
    level: "L2",
    title: "给 agent 发消息",
    description: "给本项目里的某个 agent 发一条消息（追问、补充要求、让它汇报进度）。agent 正在运行时消息会排队或打断，由 Paseo 处理。",
    input: z.object({ agentId: z.string(), text: z.string().min(1).max(20000) }),
    run: async (input, env) => {
      if (input.agentId === session.masterId) throw new ToolError("不能给自己发消息");
      const scope = await loadScope(env.paseo, session.projectId);
      const agent = requireAgent(scope, input.agentId);
      await env.paseo.agents.ref(agent.id).send(input.text);
      return { sent: true, agentId: agent.id, title: agent.title, status: agent.status };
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
