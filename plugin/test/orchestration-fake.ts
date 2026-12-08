/// <reference types="node" />
// Fake PaseoApi for orchestration tests. Records every write so tests can assert on it.
import type { PaseoApi } from "@getpaseo/client";

export interface FakeAgent {
  id: string;
  workspaceId: string | null;
  provider: string;
  model: string | null;
  title: string | null;
  status: string;
  labels: Record<string, string>;
  cwd: string;
  archivedAt: string | null;
  updatedAt: string;
  createdAt: string;
  requiresAttention?: boolean;
  attentionReason?: string | null;
  pendingPermissions?: unknown[];
  thinkingOptionId?: string;
}
export interface FakeWorkspace { id: string; name: string; projectId: string; archivingAt: string | null; status: string }

export const PROJECT = { projectId: "prj_test1", projectDisplayName: "Test", projectRootPath: "/repo/test" };

export function makeFake() {
  const workspaces: FakeWorkspace[] = [];
  const agents: FakeAgent[] = [];
  const calls: Array<{ op: string; args: unknown }> = [];
  const timelines = new Map<string, Array<{ item: Record<string, unknown>; turnId?: string; timestamp?: string; seqEnd?: number }>>();
  const runReplies: string[] = [];
  let seq = 0;
  const now = () => new Date(Date.UTC(2026, 10, 7, 0, 0, seq++)).toISOString();

  const addWorkspace = (name: string, projectId = PROJECT.projectId) => {
    const ws = { id: `wks_${++seq}`, name, projectId, archivingAt: null, status: "done" };
    workspaces.push(ws);
    return ws;
  };
  const addAgent = (a: Partial<FakeAgent> & { workspaceId: string | null }) => {
    const agent: FakeAgent = {
      id: `ag_${++seq}`, provider: "claude", model: "claude-opus-5-5", title: "agent", status: "idle", labels: {},
      cwd: PROJECT.projectRootPath, archivedAt: null, updatedAt: now(), createdAt: now(), ...a,
    };
    agents.push(agent);
    return agent;
  };
  const toEntry = (a: FakeAgent) => ({
    agent: { ...a, pendingPermissions: a.pendingPermissions ?? [], lastUsage: undefined, activeTurn: null },
    project: { projectKey: workspaces.find((w) => w.id === a.workspaceId)?.projectId ?? PROJECT.projectId },
  });
  const agentRef = (id: string) => ({
    id,
    status: agents.find((a) => a.id === id)?.status ?? null,
    current: () => agents.find((a) => a.id === id) ?? null,
    refresh: async () => {
      const agent = agents.find((a) => a.id === id);
      return agent ? toEntry(agent) : null;
    },
    run: async (text: string) => {
      calls.push({ op: "run", args: { id, text } });
      agents.find((a) => a.id === id)!.status = "idle";
      return { status: "idle", lastMessage: runReplies.shift() ?? '{"findings":[]}' };
    },
    send: async (text: string) => { calls.push({ op: "send", args: { id, text } }); },
    respondToPermission: async (options: Parameters<ReturnType<PaseoApi["agents"]["ref"]>["respondToPermission"]>[0]) => {
      const agent = agents.find((a) => a.id === id)!;
      calls.push({ op: "respondToPermission", args: { id, ...options } });
      agent.pendingPermissions = agent.pendingPermissions?.filter((request) => (request as { id: string }).id !== options.requestId);
    },
    archive: async () => {
      const a = agents.find((x) => x.id === id)!;
      a.archivedAt = now();
      calls.push({ op: "archive", args: { id } });
      return { archivedAt: a.archivedAt };
    },
    timeline: {
      refetch: async (opts: unknown) => {
        calls.push({ op: "timeline", args: { id, opts } });
        return {
          entries: timelines.get(id) ?? [
            { item: { type: "user_message", text: "请实现 X" } },
            { item: { type: "tool_call", name: "shell" } },
            { item: { type: "tool_call", name: "apply_patch" } },
            { item: { type: "assistant_message", text: "完成了 " + "很长".repeat(400) } },
          ],
        };
      },
    },
  });

  const api = {
    projects: { list: async () => ({ projects: [PROJECT] }) },
    workspaces: {
      list: async (opts: { filter?: { projectId?: string } }) => ({
        entries: workspaces
          .filter((w) => !opts?.filter?.projectId || w.projectId === opts.filter.projectId)
          .map((w) => ({ ...w, workspaceKind: "directory", workspaceDirectory: PROJECT.projectRootPath })),
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      create: async (opts: { title: string; source: { projectId: string } }) => {
        calls.push({ op: "workspaces.create", args: opts });
        return { id: addWorkspace(opts.title, opts.source.projectId).id };
      },
      ref: (wsId: string) => ({
        id: wsId,
        agents: {
          create: async (opts: { config: { provider: string; systemPrompt?: string; thinkingOptionId?: string }; title?: string; labels?: Record<string, string>; prompt?: string }) => {
            calls.push({ op: "agents.create", args: { workspaceId: wsId, ...opts } });
            const [provider, model] = opts.config.provider.split("/");
            const a = addAgent({ workspaceId: wsId, provider, model: model ?? null, thinkingOptionId: opts.config.thinkingOptionId, title: opts.title ?? null, labels: opts.labels ?? {}, status: "initializing" });
            return agentRef(a.id);
          },
        },
      }),
    },
    agents: {
      list: async (opts: { filter?: { includeArchived?: boolean; projectKeys?: string[] } }) => ({
        entries: agents
          .filter((a) => opts?.filter?.includeArchived || !a.archivedAt)
          .map(toEntry)
          .filter((e) => !opts?.filter?.projectKeys || opts.filter.projectKeys.includes(e.project.projectKey)),
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      ref: (id: string) => agentRef(id),
    },
  };
  return { api: api as unknown as PaseoApi, workspaces, agents, calls, timelines, runReplies, addWorkspace, addAgent };
}
