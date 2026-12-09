/// <reference types="node" />
import type { PaseoApi } from "@getpaseo/client";
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from "@getpaseo/plugin/server";
import { defineAgentTool } from "@getpaseo/plugin/server";
import type { z } from "zod";
import type { AgentView, Board, Snapshot, WorkspaceView } from "../../shared/model";
import { levelAtLeast, type Level, type MasterCallbackMode, type RolePolicies } from "../../shared/orchestration";
import { buildSnapshot } from "../snapshot";
import { readStoredBoard } from "../store";

/** Fixed per Master session when the tools are injected. */
export interface ToolSession {
  projectId: string;
  masterId: string;
  /** Read at every call so lowering the level takes effect without reopening the session. */
  getLevel: () => Promise<Level>;
  getPinnedMoveMinLevel?: () => Promise<Level>;
  getRoles?: () => Promise<RolePolicies>;
  getCallbackMode?: () => Promise<MasterCallbackMode>;
  getDispatchDefaults?: () => Promise<{ modeId: string; thinking: string }>;
}

export interface ToolEnv {
  session: ToolSession;
  level: Level;
  paseo: PaseoApi;
  context: AgentToolContext;
  actor: string;
}

export interface CanvasTool {
  level: Level;
  definition: AgentToolDefinition;
}

/** Thrown for problems the agent should read and fix; becomes `{ isError, text }`. */
export class ToolError extends Error {}

export function canvasTool<Input extends z.ZodType>(
  session: ToolSession,
  spec: {
    name: string;
    level: Level;
    title?: string;
    description: string;
    input: Input;
    run: (input: z.output<Input>, env: ToolEnv) => Promise<Record<string, unknown>>;
  },
): CanvasTool {
  const definition = defineAgentTool({
    name: spec.name,
    title: spec.title,
    description: spec.description,
    input: spec.input,
    async execute(input, context): Promise<AgentToolResult> {
      try {
        if (context.agent.id !== session.masterId) throw new ToolError("这个工具只属于本项目的 Master");
        const level = await session.getLevel();
        if (!levelAtLeast(level, spec.level)) {
          throw new ToolError(`当前 Master 权限是 ${level}，${spec.name} 需要 ${spec.level}。请让用户在 InfiniPanel 设置里调高权限`);
        }
        const result = await spec.run(input, { session, level, paseo: context.paseo, context, actor: `agent:${session.masterId}` });
        return { text: JSON.stringify(result), structuredContent: result };
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  });
  return { level: spec.level, definition };
}

/** Live project state plus the board, used to validate every id a tool receives. */
export interface Scope {
  snapshot: Snapshot;
  board: Board;
  revision: number;
}

export async function loadScope(paseo: PaseoApi, projectId: string, includeArchived = false): Promise<Scope> {
  const stored = await readStoredBoard(projectId);
  if (!stored) throw new ToolError("这个项目还没有画布");
  const snapshot = await buildSnapshot(paseo, projectId, includeArchived);
  return { snapshot, board: stored.board, revision: stored.revision };
}

/** A regular (non-control, live) workspace of the project. */
export function requireWorkspace(scope: Scope, workspaceId: string): WorkspaceView {
  const ws = scope.snapshot.workspaces.find((w) => w.id === workspaceId);
  if (!ws) throw new ToolError(`工作区 ${workspaceId} 不在本项目中`);
  if (ws.archived) throw new ToolError(`工作区「${ws.name}」已归档`);
  if (ws.id === scope.board.controlWorkspaceId) throw new ToolError("控制区不是普通工作区，不能这样操作");
  return ws;
}

/** A workspace that is drawn on the canvas, for tools that place or change things on it. */
export function requireCanvasWorkspace(scope: Scope, workspaceId: string): WorkspaceView {
  const ws = requireWorkspace(scope, workspaceId);
  if (!isOnCanvas(scope.board, ws.id)) throw new ToolError(`工作区「${ws.name}」还没有导入画布，请用户先在 InfiniPanel 里导入`);
  return ws;
}

export function requireAgent(scope: Scope, agentId: string): AgentView {
  const agent = scope.snapshot.agents.find((a) => a.id === agentId);
  if (!agent) throw new ToolError(`agent ${agentId} 不在本项目中`);
  if (agent.archivedAt) throw new ToolError(`agent「${agent.title ?? agentId}」已归档`);
  return agent;
}

/** Workspaces the canvas draws: everything except un-imported baseline workspaces and the control workspace. */
export function isOnCanvas(board: Board, workspaceId: string): boolean {
  if (workspaceId === board.controlWorkspaceId) return false;
  return !board.baseline.includes(workspaceId) || board.imported.includes(workspaceId);
}

/** Active non-control workspaces currently drawn on the canvas. */
export function listActiveCanvasWorkspaces(scope: Scope): WorkspaceView[] {
  return scope.snapshot.workspaces.filter((w) => !w.archived && isOnCanvas(scope.board, w.id));
}

/** Live Master-dispatched agents currently running or initializing in this project. */
export function listRunningDispatchedAgents(scope: Scope): AgentView[] {
  return scope.snapshot.agents.filter(
    (a) => !a.archivedAt && Boolean(a.dispatchedBy) && (a.status === "running" || a.status === "initializing"),
  );
}

export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
