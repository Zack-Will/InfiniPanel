/// <reference types="node" />
import type { PaseoApi } from "@getpaseo/client";
import {
  CONTROL_WORKSPACE_TITLE,
  DEFAULT_MASTER_MODEL,
  LABELS,
  MASTER_TITLE,
  type Level,
  type MasterStatus,
} from "../shared/orchestration";
import { listProjects, listWorkspaces } from "./snapshot";
import { mutateBoard, readStoredBoard, serialized } from "./store";

type AgentEntry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number];
type AgentRow = AgentEntry["agent"];

export const MASTER_SYSTEM_PROMPT = `你是 InfiniPanel 里这个项目的 Master，负责总控，不负责亲自干重活。

职责：
- 理解用户的目标，拆成清楚的任务，用 dispatch_task 派给 Main agent（每个 Main 在自己的工作区里执行，可以再开 Sub）。派发时写清目标、范围、完成标准和需要回报的内容。
- 跟踪进度：用 canvas_read 查看各工作区和 agent 的状态，需要时用 send_to_agent 追问或补充要求。
- 保持画布整洁：用卡片记录待办、结论和链接，收起已完成的工作区框，让用户一眼看清全局。

规则：
- 每次行动前先调用 canvas_read，以画布上的真实状态为准，不要凭记忆假设。
- 优先派发，而不是自己读大量代码或跑长任务；你自己只做规划、协调、汇总和简短的核实。
- 只操作本项目的工作区和 agent。不确定用户意图时先问，不要擅自归档或删除别人的东西。
- 工具报权限不足时，告诉用户需要哪一级权限，不要绕开。
- 回复用户时简短说明你做了什么、派给了谁、下一步是什么。`;

function labelsOf(agent: AgentRow): Record<string, string> {
  return (agent.labels ?? {}) as Record<string, string>;
}

export async function listProjectAgents(paseo: PaseoApi, projectId: string, includeArchived: boolean): Promise<AgentRow[]> {
  const rows: AgentRow[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 50; guard++) {
    const page = await paseo.agents.list({
      filter: { includeArchived, includeBackground: true, projectKeys: [projectId] },
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    rows.push(...page.entries.map((e) => e.agent));
    if (!page.pageInfo.hasMore || !page.pageInfo.nextCursor) break;
    cursor = page.pageInfo.nextCursor;
  }
  return rows;
}

/** Live (unarchived) Master agents of the project, preferring the one the board points at, then the newest. */
export async function findLiveMaster(paseo: PaseoApi, projectId: string, preferredId: string | null): Promise<AgentRow | null> {
  const masters = (await listProjectAgents(paseo, projectId, false)).filter((a) => {
    const labels = labelsOf(a);
    return labels[LABELS.role] === "master" && labels[LABELS.project] === projectId && !a.archivedAt;
  });
  if (masters.length === 0) return null;
  return masters.find((a) => a.id === preferredId) ?? [...masters].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/** Most used `provider/model` among the project's agents. */
export async function defaultMasterModel(paseo: PaseoApi, projectId: string): Promise<string> {
  const counts = new Map<string, number>();
  for (const a of await listProjectAgents(paseo, projectId, true)) {
    if (!a.provider || !a.model) continue;
    const key = `${a.provider}/${a.model}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best ?? DEFAULT_MASTER_MODEL;
}

function status(agent: AgentRow | null, controlWorkspaceId: string | null, level: Level): MasterStatus {
  return {
    agentId: agent?.id ?? null,
    status: agent?.status ?? null,
    title: agent?.title ?? null,
    controlWorkspaceId,
    level,
  };
}

export async function masterStatus(paseo: PaseoApi, projectId: string, level: Level): Promise<MasterStatus> {
  const stored = await readStoredBoard(projectId);
  if (!stored) return status(null, null, level);
  const agent = await findLiveMaster(paseo, projectId, stored.board.masterAgentId);
  return status(agent, stored.board.controlWorkspaceId, level);
}

/** Reuse the stored control workspace if Paseo still lists it, else one with the control title, else create it. */
export function ensureControlWorkspace(
  paseo: PaseoApi,
  projectId: string,
  rootPath: string,
  preferredId: string | null = null,
): Promise<string> {
  return serialized(`control:${projectId}`, async () => {
    const stored = await readStoredBoard(projectId);
    if (!stored) throw new Error("这个项目还没有画布，请先在 InfiniPanel 中打开它");
    const workspaces = (await listWorkspaces(paseo, projectId)).filter((w) => !w.archivingAt);
    const existing = workspaces.find((w) => w.id === (stored.board.controlWorkspaceId ?? preferredId))
      ?? workspaces.find((w) => w.name === CONTROL_WORKSPACE_TITLE);
    const control = existing ?? await paseo.workspaces.create({
      source: { kind: "directory", path: rootPath, projectId },
      title: CONTROL_WORKSPACE_TITLE,
    });
    await recordControl(projectId, control.id, undefined, existing ? "关联控制区" : "创建控制区");
    return control.id;
  });
}

const starting = new Map<string, Promise<MasterStatus>>();

/** Ensure the control workspace and one live Master. Concurrent calls for a project share one run. */
export function startMaster(paseo: PaseoApi, projectId: string, level: Level, model?: string): Promise<MasterStatus> {
  const running = starting.get(projectId);
  if (running) return running;
  const task = doStart(paseo, projectId, level, model).finally(() => starting.delete(projectId));
  starting.set(projectId, task);
  return task;
}

async function doStart(paseo: PaseoApi, projectId: string, level: Level, model?: string): Promise<MasterStatus> {
  const stored = await readStoredBoard(projectId);
  if (!stored) throw new Error("这个项目还没有画布，请先在 InfiniPanel 中打开它");
  const project = (await listProjects(paseo)).find((p) => p.projectId === projectId);
  if (!project) throw new Error(`找不到项目 ${projectId}`);

  const live = await findLiveMaster(paseo, projectId, stored.board.masterAgentId);
  const controlId = await ensureControlWorkspace(paseo, projectId, project.projectRootPath, live?.workspaceId ?? null);
  if (live) {
    await recordControl(projectId, controlId, live.id, "关联 Master");
    return status(live, controlId, level);
  }

  const provider = model?.trim() || (await defaultMasterModel(paseo, projectId));
  const handle = await paseo.workspaces.ref(controlId).agents.create({
    config: { provider, systemPrompt: MASTER_SYSTEM_PROMPT },
    title: MASTER_TITLE,
    labels: { [LABELS.role]: "master", [LABELS.project]: projectId },
  });
  await recordControl(projectId, controlId, handle.id, "启动 Master");
  const created = handle.current();
  return {
    agentId: handle.id,
    status: created?.status ?? handle.status ?? "initializing",
    title: created?.title ?? MASTER_TITLE,
    controlWorkspaceId: controlId,
    level,
  };
}

function recordControl(projectId: string, controlWorkspaceId: string, masterAgentId: string | undefined, label: string) {
  return mutateBoard(projectId, "user", label, (board) => {
    const masterId = masterAgentId ?? board.masterAgentId;
    if (board.controlWorkspaceId === controlWorkspaceId && board.masterAgentId === masterId) return board;
    const { [controlWorkspaceId]: _drop, ...regions } = board.regions;
    return { ...board, controlWorkspaceId, masterAgentId: masterId, regions };
  });
}
