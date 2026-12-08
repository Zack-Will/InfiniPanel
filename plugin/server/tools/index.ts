/// <reference types="node" />
import { isAbsolute, relative, sep } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { AgentToolDefinition, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { LABELS, levelAtLeast, type Level, type RolePolicies } from "../../shared/orchestration";
import { listProjects, listWorkspaces } from "../snapshot";
import { readStoredBoard } from "../store";
import { agentTools } from "./agents";
import { canvasTools } from "./canvas";
import { isOnCanvas, type CanvasTool, type ToolSession } from "./scope";
import { workerCardsAllowed, workerTools } from "./worker";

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
    };
    return appendCanvasTools(request, toolsForLevel(session, await session.getLevel()), MASTER_GUIDE);
  }
  const workspaceId = request.workspaceId;
  if (role === "sidecar" || request.purpose !== "interactive" || !workspaceId || !getRoles) return undefined;
  const workspace = (await listWorkspaces(paseo)).find((row) => row.id === workspaceId && !row.archivingAt);
  if (!workspace) return undefined;
  const projectId = workspace.projectId;
  const [stored, projects] = await Promise.all([readStoredBoard(projectId), listProjects(paseo)]);
  const project = projects.find((row) => row.projectId === projectId);
  if (!stored || !isOnCanvas(stored.board, workspaceId) || !project || !isAbsolute(request.cwd)) return undefined;
  const rel = relative(project.projectRootPath, request.cwd);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  const isSub = Boolean(request.labels["paseo.parent-agent-id"]);
  const readRoles = () => getRoles(projectId);
  if (!workerCardsAllowed(await readRoles(), isSub)) return undefined;
  return appendCanvasTools(request, workerTools({ agentId: request.agentId, workspaceId, projectId, isSub, getRoles: readRoles }), WORKER_GUIDE);
}

const MASTER_GUIDE = `[InfiniPanel Master]
整理前用 canvas_read 查看分区、已有卡片和未完成待办。复用已有卡片与分区，操作后简述改动。
放入工作区的卡片会自动排在 agent 树右侧的独立卡片栏，默认坐标不会遮挡 agent 卡片。
派发前确认目标工作区与任务范围，再使用 dispatch_task。按现有权限操作。`;

const WORKER_GUIDE = `[InfiniPanel Workspace Cards]
用 workspace_cards_read 查看本工作区的卡片和待办，创建前先查重。
用 workspace_card_create 记录需要跟进的待办、笔记、链接或文件。
用 workspace_card_update 补充进展，将已完成待办的 done 设为 true。`;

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
