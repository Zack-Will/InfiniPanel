/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentToolContext, PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { BoardEventSchema, InboxItemSchema, type BoardEvent } from "../shared/contracts";
import { SnapshotSchema, type Card } from "../shared/model";
import { DEFAULT_ROLE_POLICIES, LABELS, OrchestrationSettingsSchema, WORKER_TOOL_NAMES } from "../shared/orchestration";
import { emitProjectEvent, subscribeProjectEvents } from "../server/events";
import { listInbox, markInboxRead, publishInboxItems, runInboxAction } from "../server/inbox";
import { buildSnapshot } from "../server/snapshot";
import { getOrCreateBoard, mutateBoard, readStoredBoard, revertBoard, revertBatch, saveBoard } from "../server/store";
import { injectCanvasTools } from "../server/tools";
import { makeFake, PROJECT } from "./orchestration-fake";

const projectId = PROJECT.projectId;

async function setUp(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "infinipanel-realtime-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  return makeFake();
}

function register(t: TestContext, fake: ReturnType<typeof makeFake>) {
  const handlers = new Map<string, (data: any, context: any) => any>();
  const hooks = new Map<string, (data: any, context: any) => Promise<void>>();
  const stop = contribute({
    registerSettings: () => ({
      read: async () => ({ status: "ready", values: OrchestrationSettingsSchema.parse({}) }),
      subscribe: () => () => {},
    }),
    handle: (contract: { name: string }, handler: never) => { handlers.set(contract.name, handler); },
    addHook: (name: string, handler: never) => {
      hooks.set(name, handler);
      return () => { hooks.delete(name); };
    },
  } as unknown as PluginServerContext);
  t.after(stop);
  return {
    hooks, stop,
    rpc: (name: string, input: unknown) => handlers.get(`infinipanel.${name}`)!(input, { paseo: fake.api }),
    subscribe: (id: string, signal: AbortSignal, push: (event: BoardEvent) => Promise<void>) =>
      handlers.get("infinipanel.board.events")!({ projectId: id }, { paseo: fake.api, signal, push }),
  };
}

test("project event isolation and subscription cleanup on abort and unload", async (t) => {
  const fake = await setUp(t);
  const { hooks, rpc, stop, subscribe } = register(t, fake);
  const events: BoardEvent[] = [];
  const controller = new AbortController();
  const push = async (event: BoardEvent) => { events.push(BoardEventSchema.parse(event)); };
  assert.equal(subscribe(projectId, controller.signal, push), undefined);
  subscribe("prj_other", new AbortController().signal, async () => { throw new Error("disconnected"); });
  let preAbortedEvents = 0;
  subscribe(projectId, AbortSignal.abort(), async () => { preAbortedEvents++; });
  const remove = subscribeProjectEvents(projectId, () => { throw new Error("listener failure"); });
  t.after(remove);

  emitProjectEvent("prj_other", "board", 4);
  assert.equal(events.length, 0);
  const caps = await rpc("capabilities", {});
  assert.ok(caps.realtimeSubscription && caps.permissionQuickApprove && caps.workerCardTools && caps.batchUndo);

  const workspace = fake.addWorkspace("Live");
  const agent = fake.addAgent({ workspaceId: workspace.id });
  const ctx = { paseo: fake.api, signal: new AbortController().signal };
  await hooks.get("workspace.create.after")!({ workspace: { projectId } }, ctx);
  assert.equal(events.length, 0, "no snapshot event before a board exists");
  const initial = await getOrCreateBoard(projectId, async () => []);
  events.length = 0;
  await hooks.get("agent.create.after")!({ agent }, ctx);
  await hooks.get("agent.turn.before")!({ agent }, ctx);
  await hooks.get("agent.turn.after")!({ agent, outcome: { kind: "completed" } }, ctx);
  await hooks.get("agent.permission.before")!({ agent }, ctx);
  await hooks.get("agent.permission.after")!({ agent }, ctx);
  agent.archivedAt = new Date().toISOString();
  await hooks.get("agent.archive.after")!({ agent }, ctx);
  await hooks.get("workspace.create.after")!({ workspace: { projectId } }, ctx);
  await hooks.get("workspace.archive.after")!({ workspace: { projectId } }, ctx);
  assert.deepEqual(events.map((event) => event.kind), [
    "snapshot", "snapshot", "packet", "snapshot", "packet", "snapshot", "inbox", "packet", "snapshot", "inbox", "snapshot", "snapshot", "snapshot",
  ]);
  assert.deepEqual(
    events.filter((event) => event.kind === "packet").map((event) => event.packet?.kind),
    ["external_in", "external_out", "permission"],
  );

  events.length = 0;
  const saved = await saveBoard(projectId, initial.revision, { ...initial.board, collapseDone: true }, "折叠");
  await saveBoard(projectId, initial.revision, initial.board, "冲突");
  await mutateBoard(projectId, "agent:test", "无变更", (board) => board);
  await revertBoard(projectId, saved.stored.board.log[0].id);
  assert.deepEqual(events.map(({ kind, revision }) => [kind, revision]), [["board", 2], ["board", 3]]);
  events.length = 0;
  const item = InboxItemSchema.parse({
    id: "summary", kind: "master_summary", title: "汇总", detail: "本周进展",
    read: false, createdAt: new Date().toISOString(), actions: ["dismiss"],
  });
  await publishInboxItems(projectId, [item]);
  await publishInboxItems(projectId, [item]);
  await markInboxRead(fake.api, projectId, [item.id]);
  await markInboxRead(fake.api, projectId, [item.id]);
  await runInboxAction(fake.api, projectId, item.id, "dismiss");
  await runInboxAction(fake.api, projectId, item.id, "dismiss");
  assert.deepEqual(events.map(({ kind }) => kind), ["inbox", "inbox", "inbox"]);

  let afterAbort = 0;
  subscribe(projectId, new AbortController().signal, async () => { afterAbort++; });
  controller.abort();
  emitProjectEvent(projectId, "snapshot");
  assert.equal(events.length, 3);
  assert.equal(afterAbort, 1);
  assert.equal(preAbortedEvents, 0);
  await stop();
  emitProjectEvent(projectId, "snapshot");
  assert.equal(afterAbort, 1);
  assert.equal(hooks.size, 0);
});

test("permission details appear in snapshot and Inbox, and RPC validates current agent and request", async (t) => {
  const fake = await setUp(t);
  const { rpc, subscribe } = register(t, fake);
  const workspace = fake.addWorkspace("Live");
  const foreign = fake.addWorkspace("Foreign", "prj_foreign");
  const allow = { id: "continue", label: "继续", behavior: "allow", variant: "primary" };
  const deny = { id: "deny", label: "拒绝", behavior: "deny", variant: "danger" };
  const permissions = [
    { id: "p1", kind: "tool", name: "read", title: "读取文件", description: "确认路径", actions: [allow, deny], input: { secret: true } },
    { id: "p2", kind: "tool", name: "write", actions: [deny] },
  ];
  const agent = fake.addAgent({ workspaceId: workspace.id, pendingPermissions: permissions });
  const external = fake.addAgent({ workspaceId: foreign.id, pendingPermissions: permissions });
  const archived = fake.addAgent({ workspaceId: workspace.id, archivedAt: "2026-11-01T00:00:00Z", pendingPermissions: permissions });
  const snapshot = SnapshotSchema.parse(await buildSnapshot(fake.api, projectId, false));
  const view = snapshot.agents.find((row) => row.id === agent.id)!;
  assert.equal(view.pendingPermissions, 2);
  assert.deepEqual(view.pendingPermissionDetails, permissions.map(({ input, ...display }) => display));
  const items = (await listInbox(fake.api, projectId)).items;
  assert.equal(items.length, 2);
  assert.match(items.find((item) => item.permissionRequestId === "p1")!.detail, /读取文件.*确认路径/);
  assert.match(items.find((item) => item.permissionRequestId === "p2")!.detail, /write/);
  assert.deepEqual(items.find((item) => item.permissionRequestId === "p1")!.permissionActions, [allow, deny]);
  const events: BoardEvent[] = [];
  subscribe(projectId, new AbortController().signal, async (event) => { events.push(event); });
  const respond = (agentId: string, requestId: string, behavior: "allow" | "deny", selectedActionId?: string, message?: string) =>
    rpc("permission.respond", { projectId, agentId, requestId, behavior, selectedActionId, message });
  for (const id of [external.id, archived.id, "missing"]) {
    assert.equal((await respond(id, "p1", "allow")).ok, false);
  }
  assert.deepEqual(await respond(agent.id, "unknown", "allow"), { ok: false, message: "该权限请求已不存在或已处理" });
  assert.equal(fake.calls.filter((call) => call.op === "respondToPermission").length, 0);
  assert.equal(events.length, 0);
  assert.deepEqual(await respond(agent.id, "p1", "allow", allow.id, "仅用于拒绝"), { ok: true, message: "已批准权限请求" });
  assert.deepEqual(await respond(agent.id, "p1", "allow"), { ok: false, message: "该权限请求已不存在或已处理" });
  assert.deepEqual(await respond(agent.id, "p2", "deny", deny.id, "停止"), { ok: true, message: "已拒绝权限请求" });
  assert.deepEqual(fake.calls.filter((call) => call.op === "respondToPermission").map((call) => call.args), [
    { id: agent.id, requestId: "p1", response: { behavior: "allow", selectedActionId: allow.id } },
    { id: agent.id, requestId: "p2", response: { behavior: "deny", selectedActionId: deny.id, message: "停止" } },
  ]);
  assert.deepEqual(events.map((event) => event.kind), ["snapshot", "inbox", "snapshot", "inbox"]);
  assert.deepEqual((await listInbox(fake.api, projectId)).items, []);
});

test("agent changes batch within 25 seconds and restore the starting revision through Inbox or RPC", async (t) => {
  const fake = await setUp(t);
  const { rpc, subscribe } = register(t, fake);
  const firstTime = Date.parse("2026-11-08T00:00:00Z");
  const clock = t.mock.method(Date, "now", () => firstTime);
  const initial = await getOrCreateBoard(projectId, async () => []);
  const first = await mutateBoard(projectId, "agent:master", "折叠", (b) => ({ ...b, collapseDone: true }));
  clock.mock.mockImplementation(() => firstTime + 25_000);
  const second = await mutateBoard(projectId, "agent:master", "显示归档", (b) => ({ ...b, showArchived: true }));
  const [entry, latest] = second.board.log;
  assert.ok(entry.batchId);
  assert.equal(entry.batchId, latest.batchId);
  assert.deepEqual([entry.batchCount, latest.batchCount], [1, 2]);
  const [item] = (await listInbox(fake.api, projectId)).items;
  assert.equal((await listInbox(fake.api, projectId)).items.length, 1);
  assert.deepEqual([item.batchId, item.batchCount, item.logId, item.createdAt], [entry.batchId, 2, latest.id, latest.at]);
  const events: BoardEvent[] = [];
  subscribe(projectId, new AbortController().signal, async (event) => { events.push(event); });
  assert.equal((await runInboxAction(fake.api, projectId, item.id, "revert")).ok, true);
  const restored = (await readStoredBoard(projectId))!;
  assert.deepEqual({ ...restored.board, log: [] }, initial.board);
  assert.deepEqual(restored.board.log.slice(0, 2), second.board.log);
  assert.equal(restored.board.log.at(-1)!.label, "撤销批量操作（2 处）");
  assert.deepEqual(events.map((e) => [e.kind, e.revision]), [["board", second.revision + 1], ["inbox", undefined]]);
  assert.deepEqual((await listInbox(fake.api, projectId)).items, []);
  await assert.rejects(revertBatch(projectId, "missing"), /找不到/);
  assert.equal((await rpc("board.revert_batch", { projectId, batchId: entry.batchId })).revision, restored.revision + 1);

  const separate = await mutateBoard(projectId, "agent:master", "新的整理", (b) => ({ ...b, collapseDone: true }));
  clock.mock.mockImplementation(() => firstTime + 50_001);
  const late = await mutateBoard(projectId, "agent:master", "超出窗口", (b) => ({ ...b, showArchived: true }));
  const other = await mutateBoard(projectId, "agent:other", "不同 agent", (b) => ({ ...b, collapseDone: false }));
  assert.equal(new Set([first, separate, late, other].map((s) => s.board.log.at(-1)!.batchId)).size, 4);
  const explicit = { batchId: "provided" };
  await mutateBoard(projectId, "agent:other", "显式批次", (b) => ({ ...b, showArchived: false }), explicit);
  clock.mock.mockImplementation(() => firstTime + 100_000);
  const latestExplicit = await mutateBoard(projectId, "agent:other", "继续显式批次", (b) => ({ ...b, collapseDone: true }), explicit);
  assert.equal(latestExplicit.board.log.at(-1)!.batchCount, 2);
});

test("Main and Sub card tools enforce project, workspace and current role at injection and execution", async (t) => {
  const fake = await setUp(t);
  const active = fake.addWorkspace("Main");
  const other = fake.addWorkspace("Other");
  const baseline = fake.addWorkspace("Not imported");
  const foreign = fake.addWorkspace("Foreign", "prj_foreign");
  const control = fake.addWorkspace("Control");
  const archived = fake.addWorkspace("Archived");
  Object.assign(archived, { archivingAt: "2026-11-01T00:00:00Z" });
  const main = fake.addAgent({ workspaceId: active.id });
  const sub = fake.addAgent({ workspaceId: active.id, labels: { "paseo.parent-agent-id": main.id } });
  const foreignAgent = fake.addAgent({ workspaceId: foreign.id });
  await getOrCreateBoard(projectId, async () => [baseline.id]);
  const unrelated: Card = {
    id: "other", kind: "note", text: "other workspace", url: null, done: false, workspaceId: other.id, agentId: null,
    pos: { x: 0, y: 0 }, createdBy: "user", createdAt: main.createdAt, updatedAt: main.createdAt,
  };
  await mutateBoard(projectId, "user", "setup", (b) => ({ ...b, controlWorkspaceId: control.id, cards: [unrelated] }));
  const request: PluginSessionOpenRequest = {
    agentId: main.id, workspaceId: active.id, cwd: PROJECT.projectRootPath, purpose: "interactive", provider: "claude",
    reason: "create", title: "Main", background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {},
    appendSystemPrompt: ["原有指引"],
  };
  let roles = { ...DEFAULT_ROLE_POLICIES, subCanEditRegionCards: false };
  const inject = (patch: Partial<PluginSessionOpenRequest> = {}) =>
    injectCanvasTools({ ...request, ...patch }, fake.api, async () => "L2", undefined, async () => roles);
  const subPatch = { agentId: sub.id, labels: sub.labels };
  assert.equal(await inject(subPatch), undefined);
  for (const patch of [
    { workspaceId: null }, { workspaceId: baseline.id }, { workspaceId: control.id }, { workspaceId: archived.id },
    { workspaceId: foreign.id }, { purpose: "history" as const }, { cwd: "/repo/test/../outside" },
    { cwd: "/repo/test-other" }, { labels: { [LABELS.role]: "sidecar" } },
  ]) {
    assert.equal(await inject(patch), undefined);
  }
  roles = { ...roles, mainCanEditRegionCards: false, subCanEditRegionCards: true };
  assert.equal(await inject(), undefined);
  assert.deepEqual((await inject(subPatch))?.tools.map((tool) => tool.name), [...WORKER_TOOL_NAMES]);
  roles.mainCanEditRegionCards = true;
  const worker = (await inject())!;
  assert.deepEqual(worker.tools.map((tool) => tool.name), [...WORKER_TOOL_NAMES]);
  assert.equal(worker.appendSystemPrompt!.length, 2);
  assert.match(worker.appendSystemPrompt![1], /workspace_cards_read/);
  assert.deepEqual(await inject(worker), worker);
  const master = (await inject({ labels: { [LABELS.role]: "master", [LABELS.project]: projectId } }))!;
  assert.ok(master.tools.some((tool) => tool.name === "canvas_read"));
  assert.match(master.appendSystemPrompt![1], /InfiniPanel Master/);
  assert.deepEqual((await inject(master))?.appendSystemPrompt, master.appendSystemPrompt);

  const ctx: AgentToolContext = {
    paseo: fake.api, signal: new AbortController().signal,
    agent: { ...main, parentAgentId: null, background: false, metadata: {} },
  };
  const [read, create, update] = worker.tools;
  const call = (tool: typeof read, input: unknown, context = ctx) => tool.execute(tool.input.parse(input), context);
  assert.deepEqual((await call(read, {})).structuredContent, { cards: [], boardRevision: 2 });
  assert.equal(create.input.safeParse({ kind: "note", text: "illegal", workspaceId: other.id }).success, false);
  assert.equal(update.input.safeParse({ id: "other", workspaceId: active.id }).success, false);
  const created = await call(create, { kind: "todo", text: "验证服务端", title: "任务" });
  assert.equal(created.isError, undefined, created.text);
  const card = (created.structuredContent as { card: Card }).card;
  assert.deepEqual([card.workspaceId, card.agentId, card.source, card.createdBy], [active.id, main.id, "auto", `agent:${main.id}`]);
  const patched = await call(update, { id: card.id, done: true, text: "验证已通过", color: "green" });
  assert.equal((patched.structuredContent as { card: Card }).card.done, true);
  assert.equal((await call(update, { id: unrelated.id, done: true })).isError, true);
  assert.equal((await call(read, {}, { ...ctx, agent: { ...ctx.agent, id: foreignAgent.id } })).isError, true);
  assert.equal((await call(read, {}, { ...ctx, agent: { ...ctx.agent, workspaceId: other.id } })).isError, true);
  const snapshot = await readStoredBoard(projectId);
  roles.mainCanEditRegionCards = false;
  for (const [tool, input] of [[read, {}], [create, { kind: "todo", text: "关闭后创建" }], [update, { id: card.id, done: false }]] as const) {
    const denied = await call(tool, input);
    assert.equal(denied.isError, true);
    assert.match(denied.text!, /权限已关闭/);
  }
  assert.deepEqual(await readStoredBoard(projectId), snapshot);
  const subTools = (await inject(subPatch))!.tools;
  const subCtx = { ...ctx, agent: { ...ctx.agent, id: sub.id, parentAgentId: main.id } };
  assert.equal((await call(subTools[0], {}, subCtx)).isError, undefined);
  roles.subCanEditRegionCards = false;
  assert.match((await call(subTools[2], { id: card.id, done: false }, subCtx)).text!, /权限已关闭/);
});

test("expired batch history cannot partially restore the canvas", async (t) => {
  await setUp(t);
  await getOrCreateBoard(projectId, async () => []);
  t.mock.method(Date, "now", () => Date.parse("2026-11-08T00:00:00Z"));
  const actor = "agent:master";
  for (let i = 0; i < 51; i++) {
    await mutateBoard(projectId, actor, "整理", (board) => ({ ...board, collapseDone: !board.collapseDone }));
  }
  const current = (await readStoredBoard(projectId))!;
  assert.equal(current.board.log[0].batchCount, 2);
  const batchId = current.board.log.at(-1)!.batchId!;
  await assert.rejects(revertBatch(projectId, batchId), /无法撤销/);
  assert.deepEqual(await readStoredBoard(projectId), current);
});
