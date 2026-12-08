/// <reference types="node" />
import type { PaseoApi } from "@getpaseo/client";
import { PendingPermissionViewSchema, type AgentView, type ProjectView, type Snapshot, type WorkspaceView } from "../shared/model";
import { LABELS } from "../shared/orchestration";
import { boardRevision } from "./store";

const PARENT_LABEL = "paseo.parent-agent-id";
const PAGE = 200;

type ProjectRow = Awaited<ReturnType<PaseoApi["projects"]["list"]>>["projects"][number];
type WorkspaceRow = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];
type AgentEntry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number];

export async function listProjects(paseo: PaseoApi): Promise<ProjectRow[]> {
  const result = await paseo.projects.list();
  return result.projects;
}

export function toProjectView(row: ProjectRow): ProjectView {
  const extra = row as ProjectRow & { projectKind?: string };
  return {
    id: row.projectId,
    name: row.projectDisplayName,
    rootPath: row.projectRootPath,
    kind: extra.projectKind ?? "directory",
  };
}

export async function listWorkspaces(paseo: PaseoApi, projectId?: string): Promise<WorkspaceRow[]> {
  const rows: WorkspaceRow[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 50; guard++) {
    const page = await paseo.workspaces.list({
      filter: { includeBackground: true, ...(projectId ? { projectId } : {}) },
      page: { limit: PAGE, ...(cursor ? { cursor } : {}) },
    });
    rows.push(...page.entries);
    const info = page.pageInfo as { nextCursor?: string | null; hasMore?: boolean };
    if (!info?.hasMore || !info.nextCursor) break;
    cursor = info.nextCursor;
  }
  return rows;
}

async function listAgents(paseo: PaseoApi, includeArchived: boolean, projectId?: string): Promise<AgentEntry[]> {
  const rows: AgentEntry[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 50; guard++) {
    const page = await paseo.agents.list({
      filter: { includeArchived, includeBackground: true, ...(projectId ? { projectKeys: [projectId] } : {}) },
      page: { limit: PAGE, ...(cursor ? { cursor } : {}) },
    });
    rows.push(...page.entries);
    if (!page.pageInfo.hasMore || !page.pageInfo.nextCursor) break;
    cursor = page.pageInfo.nextCursor;
  }
  return rows;
}

function toWorkspaceView(row: WorkspaceRow): WorkspaceView {
  const extra = row as WorkspaceRow & {
    activityAt?: string | null;
    statusEnteredAt?: string | null;
    createdAt?: string | null;
    diffStat?: { additions: number; deletions: number; filesChanged?: number } | null;
    branch?: string | null;
  };
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    kind: row.workspaceKind,
    directory: row.workspaceDirectory ?? null,
    archived: Boolean(row.archivingAt),
    createdAt: extra.createdAt ?? null,
    lastActivityAt: extra.activityAt ?? extra.statusEnteredAt ?? extra.createdAt ?? null,
    diffStat: extra.diffStat ?? null,
    branch: extra.branch ?? null,
  };
}

function toAgentView(entry: AgentEntry): AgentView {
  const a = entry.agent;
  const labels = (a.labels ?? {}) as Record<string, string>;
  const usage = a.lastUsage as { contextWindowUsedTokens?: number; contextWindowMaxTokens?: number } | undefined;
  const turn = a.activeTurn as { startedAt?: string } | null | undefined;
  return {
    id: a.id,
    workspaceId: a.workspaceId ?? null,
    parentId: labels[PARENT_LABEL]?.trim() || null,
    title: a.title ?? null,
    provider: a.provider,
    model: a.model ?? null,
    thinking: a.effectiveThinkingOptionId ?? a.thinkingOptionId ?? null,
    modeId: a.currentModeId ?? null,
    status: a.status,
    requiresAttention: Boolean(a.requiresAttention),
    attentionReason: a.attentionReason ?? null,
    pendingPermissions: a.pendingPermissions?.length ?? 0,
    pendingPermissionIds: a.pendingPermissions?.map((request) => request.id).filter(Boolean),
    pendingPermissionDetails: a.pendingPermissions?.flatMap((request) => {
      const parsed = PendingPermissionViewSchema.safeParse(request);
      return parsed.success ? [parsed.data] : [];
    }),
    archivedAt: a.archivedAt ?? null,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    lastUserMessageAt: a.lastUserMessageAt ?? null,
    turnStartedAt: a.status === "running" ? (turn?.startedAt ?? null) : null,
    contextUsed: usage?.contextWindowUsedTokens ?? null,
    contextMax: usage?.contextWindowMaxTokens ?? null,
    role: labels[LABELS.role] ?? null,
    dispatchedBy: labels[LABELS.dispatchedBy] ?? null,
  };
}

function isUnder(path: string | null | undefined, root: string): boolean {
  if (!path) return false;
  return path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
}

export async function buildSnapshot(paseo: PaseoApi, projectId: string, includeArchived: boolean): Promise<Snapshot> {
  const projects = await listProjects(paseo);
  const row = projects.find((p) => p.projectId === projectId) ?? null;
  const workspaceRows = await listWorkspaces(paseo, projectId);
  const workspaces = workspaceRows.map(toWorkspaceView);
  const known = new Set(workspaces.map((w) => w.id));

  // The agent directory keys projects by project id (entry.project.projectKey === "prj_…").
  const entries = await listAgents(paseo, includeArchived, projectId);
  const agents: AgentView[] = [];
  for (const entry of entries) {
    const view = toAgentView(entry);
    const inProject =
      (view.workspaceId !== null && known.has(view.workspaceId)) ||
      entry.project?.projectKey === projectId ||
      (row !== null && isUnder(entry.agent.cwd, row.projectRootPath));
    if (!inProject) continue;
    agents.push(view);
  }

  // Archived agents can point at workspaces Paseo no longer lists: rebuild those as archived frames.
  if (includeArchived) {
    const orphans = new Map<string, AgentView[]>();
    for (const agent of agents) {
      if (!agent.workspaceId || known.has(agent.workspaceId)) continue;
      const list = orphans.get(agent.workspaceId) ?? [];
      list.push(agent);
      orphans.set(agent.workspaceId, list);
    }
    for (const [id, list] of orphans) {
      const root = list.find((a) => !a.parentId) ?? list[0];
      workspaces.push({
        id,
        name: root?.title ?? "已归档工作区",
        status: "done",
        kind: "archived",
        directory: null,
        archived: true,
        createdAt: null,
        lastActivityAt: list.map((a) => a.updatedAt).sort().at(-1) ?? null,
      });
    }
  }

  return {
    project: row ? toProjectView(row) : null,
    workspaces,
    agents,
    boardRevision: await boardRevision(projectId),
    fetchedAt: new Date().toISOString(),
  };
}
