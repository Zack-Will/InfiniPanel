/// <reference types="node" />
// Run: npx -y tsx@4.19.2 test/orchestration.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolDefinition, PluginSessionOpenRequest } from "@getpaseo/plugin/server";

import { makeFake, PROJECT } from "./orchestration-fake";
import { getOrCreateBoard, readStoredBoard, saveBoard } from "../server/store";
import { injectCanvasTools, allTools } from "../server/tools";
import { defaultMasterModel, startMaster, masterStatus, MASTER_SYSTEM_PROMPT } from "../server/master";
import { levelReader } from "../server/orchestration";
import { CARD_GAP, estimateCardSize } from "../shared/card-layout";
import { LABELS, TOOL_LEVELS, CONTROL_WORKSPACE_TITLE, type Level } from "../shared/orchestration";

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (error) {
    console.log(`FAIL ${name}`);
    throw error;
  }
}

function openRequest(over: Partial<PluginSessionOpenRequest>): PluginSessionOpenRequest {
  return {
    agentId: "ag_x", workspaceId: null, provider: "claude", cwd: PROJECT.projectRootPath, reason: "create", purpose: "interactive",
    title: "Master", labels: {}, tools: [], env: {}, mcpServers: {}, ...over,
  } as PluginSessionOpenRequest;
}
const names = (r: PluginSessionOpenRequest | undefined) => r?.tools.map((t) => t.name) ?? null;

async function main() {
// store.ts resolves PASEO_HOME on every call, so setting it here keeps all writes in a temp dir.
const home = await mkdtemp(join(tmpdir(), "infinipanel-test-"));
process.env.PASEO_HOME = home;
try {
  const fake = makeFake();
  const { api } = fake;
  const wsA = fake.addWorkspace("Alpha");
  const wsOld = fake.addWorkspace("Old baseline");
  const otherWs = fake.addWorkspace("Other project", "prj_other");
  // Baseline: wsOld existed before the board (not imported); wsA is "new".
  await getOrCreateBoard(PROJECT.projectId, async () => [wsOld.id]);
  // Popular model among project agents: codex/gpt-6.1-sol (x2) vs claude (x1).
  const mainA = fake.addAgent({ workspaceId: wsA.id, provider: "codex", model: "gpt-6.1-sol", title: "Main A", status: "running" });
  fake.addAgent({ workspaceId: wsA.id, provider: "codex", model: "gpt-6.1-sol", title: "Sub", labels: { "paseo.parent-agent-id": mainA.id } });
  fake.addAgent({ workspaceId: wsOld.id, title: "Old main", archivedAt: "2026-01-01T00:00:00Z" });
  const foreign = fake.addAgent({ workspaceId: otherWs.id, title: "Foreign" });

  let level: Level = "L2";
  const getLevel = async () => level;

  // ---------------- Master lifecycle ----------------
  let masterId = "";
  let controlId = "";
  await test("status before start is empty", async () => {
    const s = await masterStatus(api, PROJECT.projectId, "L2");
    assert.deepEqual(s, { agentId: null, status: null, title: null, controlWorkspaceId: null, level: "L2" });
  });
  await test("status without a board", async () => {
    const s = await masterStatus(api, "prj_noboard", "L2");
    assert.equal(s.agentId, null);
  });
  await test("start without a board fails", async () => {
    await assert.rejects(startMaster(api, "prj_noboard", "L2"), /还没有画布/);
  });
  await test("start creates control workspace and Master (concurrent calls share one)", async () => {
    const [s1, s2] = await Promise.all([startMaster(api, PROJECT.projectId, "L2"), startMaster(api, PROJECT.projectId, "L2")]);
    assert.equal(s1.agentId, s2.agentId);
    const creates = fake.calls.filter((c) => c.op === "agents.create");
    assert.equal(creates.length, 1);
    const wsCreates = fake.calls.filter((c) => c.op === "workspaces.create");
    assert.equal(wsCreates.length, 1);
    assert.equal((wsCreates[0].args as { title: string }).title, CONTROL_WORKSPACE_TITLE);
    const args = creates[0].args as { workspaceId: string; config: { provider: string; systemPrompt: string }; title: string; labels: Record<string, string> };
    assert.equal(args.config.provider, "codex/gpt-6.1-sol", "default model = most used");
    assert.equal(args.config.systemPrompt, MASTER_SYSTEM_PROMPT);
    assert.equal(args.title, "Master");
    assert.deepEqual(args.labels, { [LABELS.role]: "master", [LABELS.project]: PROJECT.projectId });
    masterId = s1.agentId!;
    controlId = s1.controlWorkspaceId!;
    assert.equal(args.workspaceId, controlId);
    const board = (await readStoredBoard(PROJECT.projectId))!.board;
    assert.equal(board.masterAgentId, masterId);
    assert.equal(board.controlWorkspaceId, controlId);
    assert.ok(!(controlId in board.regions), "control workspace must not be a region");
  });
  await test("start again reuses the live Master", async () => {
    const before = fake.calls.length;
    const s = await startMaster(api, PROJECT.projectId, "L2", "claude/other");
    assert.equal(s.agentId, masterId);
    assert.equal(fake.calls.slice(before).filter((c) => c.op.endsWith("create")).length, 0);
    const st = await masterStatus(api, PROJECT.projectId, "L3");
    assert.equal(st.agentId, masterId);
    assert.equal(st.level, "L3");
    assert.equal(st.title, "Master");
  });
  await test("start after Master archived creates a new one in the same control workspace, honoring model", async () => {
    fake.agents.find((a) => a.id === masterId)!.archivedAt = "2026-11-07T01:00:00Z";
    assert.equal((await masterStatus(api, PROJECT.projectId, "L2")).agentId, null);
    const s = await startMaster(api, PROJECT.projectId, "L2", "claude/claude-opus-5-5");
    assert.notEqual(s.agentId, masterId);
    assert.equal(s.controlWorkspaceId, controlId);
    assert.equal(fake.calls.filter((c) => c.op === "workspaces.create").length, 1);
    const last = fake.calls.filter((c) => c.op === "agents.create").at(-1)!.args as { config: { provider: string } };
    assert.equal(last.config.provider, "claude/claude-opus-5-5");
    masterId = s.agentId!;
    assert.equal((await readStoredBoard(PROJECT.projectId))!.board.masterAgentId, masterId);
  });
  await test("fallback default model when project has no agents with models", async () => {
    assert.equal(await defaultMasterModel(api, "prj_empty"), "claude/claude-opus-5-5");
  });

  // ---------------- Injection gating ----------------
  const masterLabels = { [LABELS.role]: "master", [LABELS.project]: PROJECT.projectId };
  await test("no tools for ordinary agents", async () => {
    assert.equal(await injectCanvasTools(openRequest({ agentId: mainA.id, labels: {} }), api, getLevel), undefined);
    assert.equal(await injectCanvasTools(openRequest({ labels: { [LABELS.role]: "sidecar", [LABELS.project]: PROJECT.projectId } }), api, getLevel), undefined);
    assert.equal(await injectCanvasTools(openRequest({ labels: { [LABELS.role]: "master" } }), api, getLevel), undefined);
  });
  await test("no tools when project has no board, bad id, cwd outside project, or history purpose", async () => {
    assert.equal(await injectCanvasTools(openRequest({ labels: { ...masterLabels, [LABELS.project]: "prj_other" } }), api, getLevel), undefined);
    assert.equal(await injectCanvasTools(openRequest({ labels: { ...masterLabels, [LABELS.project]: "../etc" } }), api, getLevel), undefined);
    assert.equal(await injectCanvasTools(openRequest({ labels: masterLabels, cwd: "/elsewhere" }), api, getLevel), undefined);
    assert.equal(await injectCanvasTools(openRequest({ labels: masterLabels, cwd: "/repo/test-sibling" }), api, getLevel), undefined);
    assert.equal(await injectCanvasTools(openRequest({ labels: masterLabels, purpose: "history" }), api, getLevel), undefined);
  });
  await test("Master gets tools filtered by level, keeping other plugins' tools", async () => {
    const other = { name: "other_tool", description: "x" } as AgentToolDefinition;
    const r = await injectCanvasTools(openRequest({ agentId: masterId, labels: masterLabels, tools: [other] }), api, getLevel);
    assert.deepEqual(names(r), ["other_tool", "canvas_read", "canvas_snapshot", "canvas_card_create", "canvas_card_update", "canvas_card_remove", "canvas_region_update", "canvas_section_create", "canvas_section_update", "canvas_section_remove", "workspace_create", "dispatch_task", "send_to_agent"]);
    const r0 = await injectCanvasTools(openRequest({ agentId: masterId, labels: masterLabels }), api, async () => "L0");
    assert.deepEqual(names(r0), ["canvas_read", "canvas_snapshot"]);
    const r3 = await injectCanvasTools(openRequest({ agentId: masterId, labels: masterLabels }), api, async () => "L3");
    assert.ok(names(r3)!.includes("agent_archive"));
    for (const t of r3!.tools) {
      assert.match(t.name, /^[a-z][a-z0-9_]*$/);
      assert.ok(t.name.length <= 64);
      assert.equal(TOOL_LEVELS[t.name as keyof typeof TOOL_LEVELS] !== undefined, true);
    }
  });
  await test("levelReader: defaults, overrides, invalid settings -> L0", async () => {
    assert.equal(await levelReader(null)("prj_a"), "L2");
    const ready = { read: async () => ({ status: "ready" as const, revision: "1", values: { masterLevel: "L1" as const, projectMasterLevels: { prj_a: "L3" as const } } }), subscribe: () => () => {} };
    assert.equal(await levelReader(ready as never)("prj_a"), "L3");
    assert.equal(await levelReader(ready as never)("prj_b"), "L1");
    const bad = { read: async () => ({ status: "invalid" as const, revision: "1", error: "x" }), subscribe: () => () => {} };
    assert.equal(await levelReader(bad as never)("prj_a"), "L0");
  });

  // ---------------- Tools ----------------
  const session = { projectId: PROJECT.projectId, masterId, getLevel };
  const tools = new Map(allTools(session).map((t) => [t.definition.name, t.definition]));
  const ctx = { agent: { id: masterId, workspaceId: controlId, parentAgentId: null, provider: "claude", cwd: PROJECT.projectRootPath, title: "Master", background: false, metadata: {} }, paseo: api, signal: new AbortController().signal };
  async function call(name: string, input: unknown, context = ctx) {
    const def = tools.get(name)!;
    const parsed = def.input.parse(input);
    return def.execute(parsed, context);
  }
  const ok = (r: { isError?: boolean; text?: string; structuredContent?: unknown }) => {
    assert.ok(!r.isError, `unexpected error: ${r.text}`);
    return r.structuredContent as any;
  };
  const err = (r: { isError?: boolean; text?: string }, pattern: RegExp) => {
    assert.equal(r.isError, true, `expected error, got ${r.text}`);
    assert.match(r.text!, pattern);
  };

  await test("canvas_read summary lists on-canvas regions, control, hides baseline", async () => {
    const r = ok(await call("canvas_read", {}));
    assert.equal(r.project.name, "Test");
    assert.deepEqual(r.regions.map((x: any) => x.workspaceId), [wsA.id]);
    assert.equal(r.hiddenWorkspaces, 1);
    assert.equal(r.regions[0].agents.length, 2);
    const sub = r.regions[0].agents.find((a: any) => a.title === "Sub");
    assert.equal(sub.parentId, mainA.id);
    assert.equal(sub.role, "sub");
    assert.equal(r.regions[0].agents.find((a: any) => a.title === "Main A").role, "main");
    assert.equal(r.control.workspaceId, controlId);
    assert.deepEqual(r.control.agents.map((a: any) => a.role), ["master"]);
    assert.equal(r.cards, undefined);
    assert.equal(typeof r.cardCount, "number");
    assert.ok(Array.isArray(r.log) && r.log.length <= 10);
    assert.ok(!JSON.stringify(r).includes(foreign.id), "foreign agents must not leak");
  });
  await test("canvas_read full adds clipped recent messages, capped", async () => {
    const r = ok(await call("canvas_read", { detail: "full" }));
    const msgs = r.recentMessages[mainA.id];
    assert.deepEqual(msgs.map((m: any) => m.type), ["user", "tools", "assistant"]);
    assert.equal(msgs[1].text, "shell, apply_patch");
    assert.ok(msgs[2].text.length <= 280);
    assert.ok(!(masterId in r.recentMessages));
    const refetch = fake.calls.filter((c) => c.op === "timeline");
    assert.ok(refetch.length <= 8);
  });
  await test("canvas_read rejects foreign / control workspace", async () => {
    err(await call("canvas_read", { workspaceId: otherWs.id }), /不在本项目/);
    err(await call("canvas_read", { workspaceId: controlId }), /控制区/);
  });

  let freeCard = "";
  await test("card create: free card default position, logged as agent", async () => {
    const r = ok(await call("canvas_card_create", { kind: "note", text: "第一张" }));
    freeCard = r.card.id;
    assert.equal(r.card.workspaceId, null);
    assert.deepEqual(r.card.pos, { x: 0, y: 316 });
    const r2 = ok(await call("canvas_card_create", { kind: "todo", text: "第二张" }));
    assert.deepEqual(r2.card.pos, { x: 0, y: 316 + estimateCardSize(r.card).h + CARD_GAP });
    const board = (await readStoredBoard(PROJECT.projectId))!.board;
    const entry = board.log.at(-1)!;
    assert.equal(entry.actor, `agent:${masterId}`);
    assert.match(entry.label, /新建待办/);
    assert.equal(board.cards.find((c) => c.id === r2.card.id)!.createdBy, `agent:${masterId}`);
  });
  await test("card create: region card, explicit pos, validation", async () => {
    const r = ok(await call("canvas_card_create", { kind: "link", text: "PR", url: "https://example.com", workspaceId: wsA.id, agentId: mainA.id, x: 5, y: 6 }));
    assert.deepEqual(r.card.pos, { x: 5, y: 6 });
    assert.equal(r.card.agentId, mainA.id);
    const r2 = ok(await call("canvas_card_create", { kind: "note", text: "region default", workspaceId: wsA.id }));
    assert.deepEqual(r2.card.pos, { x: 0, y: 6 + estimateCardSize(r.card).h + CARD_GAP }, "skips the slot taken by the card at (5,6)");
    err(await call("canvas_card_create", { kind: "link", text: "no url" }), /url/);
    err(await call("canvas_card_create", { kind: "note", text: "x", workspaceId: otherWs.id }), /不在本项目/);
    err(await call("canvas_card_create", { kind: "note", text: "x", workspaceId: wsOld.id }), /导入/);
    err(await call("canvas_card_create", { kind: "note", text: "x", agentId: foreign.id }), /不在本项目/);
    err(await call("canvas_card_create", { kind: "note", text: "x", x: 1 }), /x 和 y/);
  });
  await test("card update and remove; user cards need L3 to remove", async () => {
    const r = ok(await call("canvas_card_update", { id: freeCard, done: true, text: "改了" }));
    assert.equal(r.card.done, true);
    assert.equal(r.card.text, "改了");
    err(await call("canvas_card_update", { id: "nope", done: true }), /找不到/);
    err(await call("canvas_card_update", { id: freeCard }), /没有要修改/);
    ok(await call("canvas_card_remove", { id: freeCard }));
    // Simulate a user card saved by the client.
    const stored = (await readStoredBoard(PROJECT.projectId))!;
    const userCard = { ...stored.board.cards[0], id: "cuser", createdBy: "user" };
    await saveBoard(PROJECT.projectId, stored.revision, { ...stored.board, cards: [...stored.board.cards, userCard] }, null);
    err(await call("canvas_card_remove", { id: "cuser" }), /L3/);
    level = "L3";
    ok(await call("canvas_card_remove", { id: "cuser" }));
    level = "L2";
  });
  await test("region update: collapse, pin, pinned move needs L3, unpin", async () => {
    let r = ok(await call("canvas_region_update", { workspaceId: wsA.id, collapsed: true }));
    assert.deepEqual(r.region, { pos: null, collapsed: true });
    r = ok(await call("canvas_region_update", { workspaceId: wsA.id, x: 100, y: 200 }));
    assert.deepEqual(r.region, { pos: { x: 100, y: 200 }, collapsed: true });
    err(await call("canvas_region_update", { workspaceId: wsA.id, x: 1, y: 2 }), /L3/);
    err(await call("canvas_region_update", { workspaceId: wsA.id, x: null }), /L3/);
    level = "L3";
    r = ok(await call("canvas_region_update", { workspaceId: wsA.id, x: null, collapsed: false }));
    assert.deepEqual(r.region, { pos: null, collapsed: false });
    level = "L2";
    err(await call("canvas_region_update", { workspaceId: controlId, collapsed: true }), /控制区/);
    err(await call("canvas_region_update", { workspaceId: wsA.id }), /没有要修改/);
    err(await call("canvas_region_update", { workspaceId: wsA.id, x: 5 }), /同时/);
  });

  await test("section create, read, membership, pinned policy and removal", async () => {
    err(await call("canvas_section_create", { title: "Topic", workspaceIds: [otherWs.id] }), /不在本项目/);
    err(await call("canvas_section_create", { title: "Topic", workspaceIds: [wsOld.id] }), /导入/);
    const section = ok(await call("canvas_section_create", { title: "Topic", color: "blue", workspaceIds: [wsA.id, wsA.id] })).section;
    assert.deepEqual(section, { id: section.id, title: "Topic", color: "blue", workspaceIds: [wsA.id], collapsed: false, pinnedPos: null });
    assert.deepEqual(ok(await call("canvas_read", {})).sections, [section]);
    err(await call("canvas_section_create", { title: "Duplicate", workspaceIds: [wsA.id] }), /已属于分区/);
    const pinnedPos = { x: 10, y: 20 };
    const changed = ok(await call("canvas_section_update", { id: section.id, title: "Revised", color: "green", collapsed: true, pinnedPos })).section;
    assert.deepEqual(changed, { ...section, title: "Revised", color: "green", collapsed: true, pinnedPos });
    err(await call("canvas_section_update", { id: section.id, pinnedPos: null }), /L3/);
    err(await call("canvas_section_remove", { id: section.id }), /L3/);

    const policy = await injectCanvasTools(openRequest({ agentId: masterId, labels: masterLabels }), api, getLevel, async () => "L2");
    const customCall = (name: string, input: unknown) => {
      const tool = policy!.tools.find((entry) => entry.name === name)!;
      return tool.execute(tool.input.parse(input), ctx);
    };
    ok(await customCall("canvas_region_update", { workspaceId: wsA.id, x: 2, y: 3 }));
    ok(await customCall("canvas_region_update", { workspaceId: wsA.id, x: null }));
    ok(await customCall("canvas_section_update", { id: section.id, pinnedPos: null }));
    err(await call("canvas_section_remove", { id: section.id }), /非空.*L3/);
    ok(await call("canvas_section_update", { id: section.id, removeWorkspaceIds: [wsA.id] }));
    ok(await call("canvas_section_update", { id: section.id, addWorkspaceIds: [wsA.id] }));
    level = "L3";
    ok(await call("canvas_section_remove", { id: section.id }));
    assert.deepEqual(ok(await call("canvas_read", {})).sections, []);
    assert.ok(fake.workspaces.some((workspace) => workspace.id === wsA.id));
    level = "L0";
    err(await call("canvas_section_create", { title: "Denied" }), /L0.*L1/);
    level = "L2";
  });

  await test("workspace_create adds a region", async () => {
    const r = ok(await call("workspace_create", { title: "Beta" }));
    const board = (await readStoredBoard(PROJECT.projectId))!.board;
    assert.ok(r.workspaceId in board.regions);
    assert.equal(board.log.at(-1)!.actor, `agent:${masterId}`);
  });
  await test("dispatch_task into existing workspace uses Master model and labels, no parent", async () => {
    const r = ok(await call("dispatch_task", { task: "实现登录页面，完成后汇报", workspaceId: wsA.id, title: "登录页" }));
    const c = fake.calls.filter((x) => x.op === "agents.create").at(-1)!.args as any;
    assert.equal(c.workspaceId, wsA.id);
    assert.equal(c.config.provider, "claude/claude-opus-5-5");
    assert.equal(c.prompt, "实现登录页面，完成后汇报");
    assert.equal(c.title, "登录页");
    assert.deepEqual(c.labels, { [LABELS.dispatchedBy]: masterId, [LABELS.project]: PROJECT.projectId });
    assert.equal(c.parent, undefined);
    assert.equal(r.createdWorkspace, false);
    assert.ok(r.agentId);
  });
  await test("dispatch_task into a new workspace, bare model name, validation", async () => {
    const r = ok(await call("dispatch_task", { task: "跑基准", newWorkspaceTitle: "Bench", model: "claude-haiku-5-5" }));
    assert.equal(r.createdWorkspace, true);
    assert.equal(r.model, "claude/claude-haiku-5-5");
    assert.ok(r.workspaceId in (await readStoredBoard(PROJECT.projectId))!.board.regions);
    err(await call("dispatch_task", { task: "x", workspaceId: otherWs.id }), /不在本项目/);
    err(await call("dispatch_task", { task: "x", workspaceId: controlId }), /控制区/);
    err(await call("dispatch_task", { task: "x", workspaceId: wsA.id, newWorkspaceTitle: "y" }), /只能给一个/);
  });
  await test("send_to_agent and agent_archive", async () => {
    ok(await call("send_to_agent", { agentId: mainA.id, text: "进度？" }));
    assert.deepEqual(fake.calls.filter((c) => c.op === "send").at(-1)!.args, { id: mainA.id, text: "进度？" });
    err(await call("send_to_agent", { agentId: foreign.id, text: "hi" }), /不在本项目/);
    err(await call("send_to_agent", { agentId: masterId, text: "hi" }), /自己/);
    err(await call("agent_archive", { agentId: mainA.id }), /L3/);
    assert.equal(fake.calls.filter((c) => c.op === "archive").length, 0);
    level = "L3";
    ok(await call("agent_archive", { agentId: mainA.id }));
    err(await call("agent_archive", { agentId: masterId }), /自己/);
    err(await call("send_to_agent", { agentId: mainA.id, text: "hi" }), /不在本项目|已归档/);
    level = "L2";
  });
  await test("level lowered after injection is enforced at call time", async () => {
    level = "L0";
    err(await call("canvas_card_create", { kind: "note", text: "x" }), /L0.*L1/);
    ok(await call("canvas_read", {}));
    level = "L2";
  });
  await test("tools refuse callers other than the Master they were injected for", async () => {
    err(await call("canvas_read", {}, { ...ctx, agent: { ...ctx.agent, id: mainA.id } }), /Master/);
  });

  console.log(`\n${passed} passed`);
} finally {
  await rm(home, { recursive: true, force: true });
}
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
