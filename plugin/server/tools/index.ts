/// <reference types="node" />
import type { PaseoApi } from "@getpaseo/client";
import type { AgentToolDefinition, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { LABELS, levelAtLeast, type Level } from "../../shared/orchestration";
import { listProjects } from "../snapshot";
import { readStoredBoard } from "../store";
import { agentTools } from "./agents";
import { canvasTools } from "./canvas";
import type { CanvasTool, ToolSession } from "./scope";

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
  if (!projectId || !/^prj_[A-Za-z0-9_-]+$/.test(projectId)) return null;
  if (!(await readStoredBoard(projectId))) return null;
  const project = (await listProjects(paseo)).find((p) => p.projectId === projectId);
  if (!project || !isUnder(request.cwd, project.projectRootPath)) return null;
  return { projectId };
}

export async function injectCanvasTools(
  request: PluginSessionOpenRequest,
  paseo: PaseoApi,
  getLevel: (projectId: string) => Promise<Level>,
  getPinnedMoveMinLevel?: (projectId: string) => Promise<Level>,
): Promise<PluginSessionOpenRequest | undefined> {
  const target = await masterSessionFor(request, paseo);
  if (!target) return undefined;
  const session: ToolSession = {
    projectId: target.projectId,
    masterId: request.agentId,
    getLevel: () => getLevel(target.projectId),
    getPinnedMoveMinLevel: getPinnedMoveMinLevel && (() => getPinnedMoveMinLevel(target.projectId)),
  };
  const tools = toolsForLevel(session, await session.getLevel());
  const taken = new Set(request.tools.map((t) => t.name));
  return { ...request, tools: [...request.tools, ...tools.filter((t) => !taken.has(t.name))] };
}
