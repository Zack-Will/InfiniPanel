/// <reference types="node" />
import { isAbsolute, relative, sep } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { AgentToolDefinition, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { DEFAULT_MASTER_PROMPT, LABELS, levelAtLeast, type Level, type MasterCallbackMode, type RolePolicies } from "../../shared/orchestration";
import { listProjects, listWorkspaces } from "../snapshot";
import { readStoredBoard } from "../store";
import { agentTools } from "./agents";
import { canvasTools } from "./canvas";
import { isOnCanvas, type CanvasTool, type ToolSession } from "./scope";
import { masterReportTool, workerCardsAllowed, workerTools } from "./worker";

export function allTools(session: ToolSession): CanvasTool[] {
  return [...canvasTools(session), ...agentTools(session)];
}

export function toolsForLevel(session: ToolSession, level: Level): AgentToolDefinition[] {
  return allTools(session)
    .filter((t) => levelAtLeast(level, t.level))
    .map((t) => t.definition);
}

function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
}

/**
 * Decide whether a session gets canvas tools. Only Master agents of a project that has a board,
 * running inside that project's directory. Returns null for every other agent.
 */
export async function masterSessionFor(
  request: Pick<PluginSessionOpenRequest, "agentId" | "labels" | "cwd" | "purpose">,
  paseo: PaseoApi,
): Promise<{ projectId: string } | null> {
  if (request.purpose !== "interactive") return null;
  if (request.labels[LABELS.role] !== "master") return null;
  const projectId = request.labels[LABELS.project];
  if (!projectId || !projectId.trim() || projectId.includes("\0")) return null;
  const project = (await listProjects(paseo)).find((p) => p.projectId === projectId);
  if (!project || !isUnder(request.cwd, project.projectRootPath)) return null;
  if (!(await readStoredBoard(projectId))) return null;
  return { projectId };
}

export async function injectCanvasTools(
  request: PluginSessionOpenRequest,
  paseo: PaseoApi,
  getLevel: (projectId: string) => Promise<Level>,
  getPinnedMoveMinLevel?: (projectId: string) => Promise<Level>,
  getRoles?: (projectId: string) => Promise<RolePolicies>,
  getMasterPrompt?: (projectId: string) => Promise<string>,
  getCallbackMode?: (projectId: string) => Promise<MasterCallbackMode>,
  getDispatchDefaults?: (projectId: string) => Promise<{ modeId: string; thinking: string }>,
): Promise<PluginSessionOpenRequest | undefined> {
  const role = request.labels[LABELS.role];
  if (role === "master") {
    const target = await masterSessionFor(request, paseo);
    if (!target) return undefined;
    const session: ToolSession = {
      projectId: target.projectId,
      masterId: request.agentId,
      getLevel: () => getLevel(target.projectId),
      getPinnedMoveMinLevel: getPinnedMoveMinLevel && (() => getPinnedMoveMinLevel(target.projectId)),
      getRoles: getRoles && (() => getRoles(target.projectId)),
      getCallbackMode: getCallbackMode && (() => getCallbackMode(target.projectId)),
      getDispatchDefaults: getDispatchDefaults && (() => getDispatchDefaults(target.projectId)),
    };
    const customPrompt = (await getMasterPrompt?.(target.projectId))?.trim() || DEFAULT_MASTER_PROMPT;
    const guide = `[InfiniPanel Master]\n${customPrompt}`;
    return appendCanvasTools(request, toolsForLevel(session, await session.getLevel()), guide);
  }
  const workspaceId = request.workspaceId;
  const dispatchedBy = request.labels[LABELS.dispatchedBy];
  if (role === "sidecar" || request.purpose !== "interactive" || !workspaceId) return undefined;
  const workspace = (await listWorkspaces(paseo)).find((row) => row.id === workspaceId && !row.archivingAt);
  if (!workspace) return undefined;
  const projectId = workspace.projectId;
  const [stored, projects] = await Promise.all([readStoredBoard(projectId), listProjects(paseo)]);
  const project = projects.find((row) => row.projectId === projectId);
  if (!stored || !isOnCanvas(stored.board, workspaceId) || !project || !isAbsolute(request.cwd)) return undefined;
  const rel = relative(project.projectRootPath, request.cwd);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  const isSub = Boolean(request.labels["paseo.parent-agent-id"]);
  const injected: AgentToolDefinition[] = [];
  const guides: string[] = [];

  if (getRoles) {
    const readRoles = () => getRoles(projectId);
    if (workerCardsAllowed(await readRoles(), isSub)) {
      injected.push(...workerTools({ agentId: request.agentId, workspaceId, projectId, isSub, getRoles: readRoles }));
      guides.push(WORKER_GUIDE);
    }
  }
  if (!isSub && dispatchedBy) {
    injected.push(masterReportTool({ agentId: request.agentId, workspaceId, projectId, dispatchedBy }));
    guides.push(DISPATCHED_MAIN_GUIDE);
  }
  if (!injected.length) return undefined;
  let next = request;
  for (const g of guides) {
    next = appendCanvasTools(next, [], g);
  }
  return appendCanvasTools(next, injected, guides[0]);
}

const WORKER_GUIDE = `[InfiniPanel Workspace Cards]
用 workspace_cards_read 查看本工作区的卡片和待办，创建前先查重。
用 workspace_card_create 记录需要跟进的待办、笔记、链接或文件。
用 workspace_card_update 补充进展，将已完成待办的 done 设为 true。`;

const DISPATCHED_MAIN_GUIDE = `[InfiniPanel Domain Lead & Master Callback]
你是本项目由 Master 派发至当前领域工作区的负责人（Domain Lead Main）：
- 简单或强连贯任务由你直接完成，持续沉淀本领域上下文；若任务可拆分或需要并行调研/实现/验证，优先在当前会话内自行派生 Subagent 并行统筹，由你整合把关并避免同工作区内的文件写冲突。
- 你的最终回复会在回合结束后自动汇总回传给 Master，无需额外操作；如长任务中途遇到卡点需要 Master 协调或希望提前汇报阶段进展，可调用 report_to_master。`;

function appendCanvasTools(request: PluginSessionOpenRequest, tools: AgentToolDefinition[], guide: string): PluginSessionOpenRequest {
  const taken = new Set(request.tools.map((t) => t.name));
  const prompts = request.appendSystemPrompt ?? [];
  const marker = guide.split("\n", 1)[0];
  return {
    ...request,
    tools: [...request.tools, ...tools.filter((t) => !taken.has(t.name))],
    appendSystemPrompt: prompts.some((prompt) => prompt.includes(marker)) ? prompts : [...prompts, guide],
  };
}
