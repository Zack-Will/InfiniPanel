/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listInbox, runInboxAction } from "../server/inbox";
import { registerOrchestration } from "../server/orchestration";
import { createSidecar, listSidecarReports, type SidecarExecutor } from "../server/sidecar";
import { getOrCreateBoard, mutateBoard, pluginDataDir, readStoredBoard } from "../server/store";
import { subscribeProjectEvents } from "../server/events";
import { effectiveProjectOrchestration, LABELS, OrchestrationSettingsSchema, type SidecarOverride } from "../shared/orchestration";
import { makeFake, PROJECT } from "./orchestration-fake";

function fakeClock() {
  let now = Date.parse("2026-11-08T00:00:00Z");
  const tasks = new Map<() => void, number>();
  return {
    tasks,
    now: () => now,
    set(callback: () => void, delay: number) {
      tasks.set(callback, now + delay);
      return () => { tasks.delete(callback); };
    },
    advance(minutes: number) {
      now += minutes * 60_000;
      for (const [run, at] of [...tasks]) if (at <= now && tasks.delete(run)) run();
    },
  };
}

async function until<T>(fn: () => T | undefined) {
  for (let i = 0; i < 100; i++) {
    const result = fn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("Expected Sidecar work did not start");
}

async function main() {
  const home = await mkdtemp(join(tmpdir(), "infinipanel-sidecar-"));
  process.env.PASEO_HOME = home;
  const fake = makeFake();
  const { api } = fake;
  const projectId = PROJECT.projectId;
  const clock = fakeClock();
  let override: SidecarOverride = {
    enabled: true, trigger: "manual", scope: "selected_sections", sectionIds: ["topic"], lookbackMode: "hours",
    lookbackHours: 2, maxAgentsPerRun: 1, maxTurnsPerAgent: 1,
    promptTemplate: "TODOS={{todos}}\nTIMELINES={{timelines}}\nSINCE={{since}}\nBOARD={{board}}",
    outputs: { inbox: true, todo: true, notifyMaster: true, webhook: true, webhookUrl: "https://example.invalid/hook" },
  };
  let canWrite = true;
  const effective = async () => effectiveProjectOrchestration(OrchestrationSettingsSchema.parse({
    roles: { sidecarCanWriteTodoAndInbox: canWrite }, projectOverrides: { [projectId]: { sidecar: override } },
  }), projectId);
  let modelCalls = 0;
  let webhookCalls = 0;
  let webhookFault = true;
  let prompt = "";
  let release: (() => void) | undefined;
  let hold = false;
  let invalid = false;
  let findingTitle = "Follow-up";
  const workspace = fake.addWorkspace("In scope");
  const excluded = fake.addWorkspace("Other topic");
  const agent = fake.addAgent({ workspaceId: workspace.id, updatedAt: "2026-11-07T23:59:00Z" });
  const second = fake.addAgent({ workspaceId: workspace.id, updatedAt: "2026-11-07T23:58:00Z" });
  const outside = fake.addAgent({ workspaceId: excluded.id, updatedAt: "2026-11-08T00:00:00Z" });
  const master = fake.addAgent({ workspaceId: excluded.id, labels: { [LABELS.role]: "master", [LABELS.project]: projectId } });
  fake.timelines.set(agent.id, [
    { timestamp: "2026-11-07T20:00:00Z", item: { type: "user_message", text: "outside-lookback" } },
    { timestamp: "2026-11-07T23:00:00Z", turnId: "previous", item: { type: "user_message", text: "outside-turn-cap" } },
    { timestamp: "2026-11-07T23:58:00Z", turnId: "latest", item: { type: "user_message", text: "find pending work" } },
    { timestamp: "2026-11-07T23:59:00Z", turnId: "latest", item: { type: "assistant_message", text: "pending_" + "x".repeat(600) } },
  ]);
  const execute: SidecarExecutor = async (input) => {
    modelCalls++;
    prompt = input.prompt;
    if (hold) await new Promise<void>((resolve) => { release = resolve; });
    const finding = { title: findingTitle, detail: `Run the remaining check: ${findingTitle}`, agentId: agent.id };
    return { response: invalid ? "not json" : `\`\`\`json\n${JSON.stringify({ summary: "Done", findings: [
      finding, { ...finding, title: ` ${finding.title.toUpperCase()} ` }, { ...finding, agentId: outside.id }, { title: "invalid" },
    ] })}\n\`\`\``, agentId: "ag_sidecar" };
  };
  const post = (async (_url: string, options: { body: string }) => {
    webhookCalls++;
    assert.equal(JSON.parse(options.body).projectId, projectId);
    if (webhookFault) throw new Error("Network failure");
    return { ok: true, body: null };
  }) as typeof fetch;
  const sidecar = createSidecar(effective, { clock, execute, post });
  let sidecarEvents = 0;
  const unsubscribe = subscribeProjectEvents(projectId, ({ kind }) => { if (kind === "sidecar") sidecarEvents++; });
  try {
    await getOrCreateBoard(projectId, async () => []);
    await mutateBoard(projectId, "user", "Topic", (board) => ({
      ...board, sections: [{ id: "topic", title: "Topic", workspaceIds: [workspace.id], collapsed: false }],
    }));
    sidecar.activity(api, projectId, (await effective()).sidecar, undefined);
    assert.equal(clock.tasks.size, 0, "manual mode never schedules");
    assert.equal((await sidecar.runSidecarNow(api, projectId)).accepted, true);
    assert.equal(sidecarEvents, 1, "run start is pushed");
    const duplicate = await sidecar.runSidecarNow(api, projectId);
    assert.equal(duplicate.accepted, false);
    const first = (await sidecar.waitForRun(projectId))!;
    assert.equal(first.id, duplicate.runId);
    assert.equal(first.status, "completed");
    assert.equal(sidecarEvents, 2, "run completion is pushed after persistence");
    assert.equal(first.inspectedAgents, 1);
    assert.equal(first.findings.length, 1);
    assert.match(prompt, /TODOS=\[\].*TIMELINES=.*find pending work.*SINCE=2026-11-07T22:00:00.000Z.*BOARD=/s);
    assert.doesNotMatch(prompt, /outside-lookback|outside-turn-cap|\{\{(?:todos|timelines|since|board)\}\}/);
    assert.deepEqual(fake.calls.filter((c) => c.op === "timeline").map((c) => (c.args as { id: string }).id), [agent.id]);
    assert.equal(webhookCalls, 1);
    assert.equal(fake.calls.filter((c) => c.op === "send").length, 1);
    assert.equal((fake.calls.find((c) => c.op === "send")!.args as { id: string }).id, master.id);
    const finding = first.findings[0];
    const cards = (await readStoredBoard(projectId))!.board.cards;
    assert.deepEqual(cards.map((card) => [card.id, card.source, card.color, card.workspaceId, card.agentId]),
      [[finding.createdCardId, "sidecar", "amber", workspace.id, agent.id]]);
    const item = (await listInbox(api, projectId)).items.find((entry) => entry.kind === "sidecar_finding")!;
    assert.equal(item.id, finding.id);
    assert.deepEqual(item.actions, ["open_agent", "locate", "convert_to_todo", "send_to_master", "dismiss"]);
    assert.equal((await runInboxAction(api, projectId, item.id, "convert_to_todo")).createdCardId, finding.createdCardId);
    assert.equal((await readStoredBoard(projectId))!.board.cards.length, 1);
    const history = JSON.parse(await readFile(join(pluginDataDir(), "sidecar", `${projectId}.json`), "utf8"));
    assert.equal(history.lastFindingCount, 1);
    assert.equal(history.lastError, null);
    assert.equal(history.lastRunAt, first.finishedAt);
    assert.deepEqual(await readdir(join(pluginDataDir(), "sidecar")), [`${projectId}.json`]);

    webhookFault = false;
    await sidecar.runSidecarNow(api, projectId);
    assert.equal((await sidecar.waitForRun(projectId))!.findings.length, 0);
    assert.equal((await listInbox(api, projectId)).items.filter((entry) => entry.kind === "sidecar_finding").length, 1);
    assert.equal((await readStoredBoard(projectId))!.board.cards.length, 1);

    override = { ...override, trigger: "activity_debounce", debounceMinutes: 2, outputs: { webhook: false } };
    const config = (await effective()).sidecar;
    sidecar.activity(api, projectId, config, "master");
    sidecar.activity(api, projectId, config, "sidecar");
    assert.equal(clock.tasks.size, 0);
    sidecar.activity(api, projectId, config, undefined);
    clock.advance(1);
    sidecar.activity(api, projectId, config, undefined);
    clock.advance(1);
    assert.equal(modelCalls, 2);
    clock.advance(1);
    const debounced = await until(() => sidecar.waitForRun(projectId));
    assert.equal(debounced.trigger, "activity_debounce");
    assert.equal(modelCalls, 3);

    canWrite = false;
    findingTitle = "Another oversight";
    override = { ...override, trigger: "interval", intervalMinutes: 5, outputs: { notifyMaster: false } };
    sidecar.configure(api, projectId, (await effective()).sidecar);
    const next = (await sidecar.getSidecarStatus(projectId, await effective())).nextRunAt;
    assert.equal(Date.parse(next!) - clock.now(), 300_000);
    clock.advance(5);
    assert.equal((await until(() => sidecar.waitForRun(projectId))).trigger, "interval");
    assert.equal(clock.tasks.size, 1);
    assert.equal((await readStoredBoard(projectId))!.board.cards.length, 1);
    assert.equal((await listInbox(api, projectId)).items.filter((entry) => entry.kind === "sidecar_finding").length, 1);

    invalid = true;
    const beforeFailure = sidecarEvents;
    await sidecar.runSidecarNow(api, projectId);
    assert.equal((await sidecar.waitForRun(projectId))!.status, "failed");
    assert.equal(sidecarEvents, beforeFailure + 2, "failed runs push start and terminal state");
    const status = await sidecar.getSidecarStatus(projectId, await effective());
    assert.equal(status.state, "error");
    assert.match(status.lastError!, /JSON/);

    // Explicit manual scope overrides selected topic and is still confined to live project workspaces.
    invalid = false;
    fake.calls.length = 0;
    await sidecar.runSidecarNow(api, projectId, [excluded.id]);
    await sidecar.waitForRun(projectId);
    assert.deepEqual(fake.calls.filter((c) => c.op === "timeline").map((c) => (c.args as { id: string }).id), [outside.id]);
    assert.ok(!fake.calls.some((c) => (c.args as { id?: string }).id === second.id));

    override = { ...override, trigger: "manual", lookbackMode: "since_last", scope: "active_and_recent" };
    const beforeSinceLast = modelCalls;
    await sidecar.runSidecarNow(api, projectId);
    assert.equal((await sidecar.waitForRun(projectId))!.inspectedAgents, 0);
    assert.equal(modelCalls, beforeSinceLast);

    override = { ...override, lookbackMode: "hours", scope: "all", maxAgentsPerRun: 10 };
    fake.calls.length = 0;
    await sidecar.runSidecarNow(api, projectId);
    assert.equal((await sidecar.waitForRun(projectId))!.inspectedAgents, 3);
    assert.ok(!fake.calls.some((c) => c.op === "timeline" && (c.args as { id: string }).id === master.id));
    override = { ...override, scope: "selected_sections", maxAgentsPerRun: 1 };
    for (let i = 0; i < 30; i++) {
      await sidecar.runSidecarNow(api, projectId, []);
      await sidecar.waitForRun(projectId);
    }
    assert.equal((await listSidecarReports(projectId, 50)).reports.length, 30);

    hold = true;
    override = { ...override, trigger: "interval" };
    await sidecar.runSidecarNow(api, projectId);
    const interrupted = sidecar.waitForRun(projectId)!;
    const finish = await until(() => release);
    const before = (await listSidecarReports(projectId)).reports;
    sidecar.dispose();
    assert.equal(clock.tasks.size, 0);
    assert.equal(sidecar.waitForRun(projectId), undefined);
    finish();
    await interrupted;
    assert.deepEqual((await listSidecarReports(projectId)).reports, before);
    const count = modelCalls;
    clock.advance(60);
    assert.equal(modelCalls, count);

    // Exercise the default executor against the real SDK-shaped fake.
    const live = createSidecar(effective, { clock });
    try {
      for (let i = 0; i < 2; i++) {
        await live.runSidecarNow(api, projectId);
        assert.equal((await live.waitForRun(projectId))!.status, "completed");
      }
      const workers = fake.agents.filter((row) => row.labels[LABELS.role] === "sidecar");
      assert.equal(workers.length, 1);
      assert.equal(workers[0].labels[LABELS.project], projectId);
      assert.equal(workers[0].workspaceId, (await readStoredBoard(projectId))!.board.controlWorkspaceId);
      assert.equal(fake.calls.filter((call) => call.op === "run").length, 2);
    } finally {
      live.dispose();
    }

    // Verify registered capability, hook, settings and unload handlers together.
    type Handler = (data: any, context: { paseo: typeof api }) => Promise<any>;
    const hooks = new Map<string, Handler>();
    const handlers = new Map<string, Handler>();
    let onSettings: (() => Promise<void>) | undefined;
    let pinnedLevel: "L1" | "L4" = "L4";
    override = { ...override, trigger: "activity_debounce", debounceMinutes: 1 };
    const server = {
      registerSettings: () => ({
        read: async () => ({ status: "ready", values: OrchestrationSettingsSchema.parse({
          sidecar: override, projectOverrides: { [projectId]: { roles: { pinnedMoveMinLevel: pinnedLevel } } },
        }) }),
        subscribe(fn: () => Promise<void>) { onSettings = fn; return () => { onSettings = undefined; }; },
      }),
      handle(contract: { name: string }, handler: Handler) { handlers.set(contract.name, handler); },
      addHook(name: string, handler: Handler) { hooks.set(name, handler); return () => { hooks.delete(name); }; },
    } as unknown as PluginServerContext;
    const cleanup = registerOrchestration(server, { clock, execute });
    try {
      const caps = await handlers.get("infinipanel.capabilities")!({}, { paseo: api });
      assert.ok(caps.sidecar && caps.inboxPersistence && caps.sectionsTools);
      const ctx = { paseo: api, signal: new AbortController().signal, agent: master };
      const injected = await hooks.get("agent.open.before")!({ request: {
        agentId: master.id, labels: master.labels, cwd: master.cwd, purpose: "interactive", tools: [],
      } }, ctx);
      const region = injected.tools.find((tool: { name: string }) => tool.name === "canvas_region_update");
      const setRegion = (x: number) => region.execute(region.input.parse({ workspaceId: workspace.id, x, y: 1 }), ctx);
      assert.ok(!(await setRegion(1)).isError);
      assert.match((await setRegion(2)).text, /L4/);
      pinnedLevel = "L1";
      assert.ok(!(await setRegion(2)).isError);
      const summary = await handlers.get("infinipanel.master.organize")!({ projectId, mode: "summarize" }, { paseo: api });
      assert.ok(summary.accepted);
      const sent = fake.calls.filter((call) => call.op === "send").at(-1)!.args as { id: string; text: string };
      fake.timelines.set(sent.id, [
        { item: { type: "user_message", text: sent.text }, turnId: "summary", timestamp: "2026-11-08T01:00:00Z" },
        { item: { type: "assistant_message", text: "本周已完成核对" }, turnId: "summary", timestamp: "2026-11-08T01:01:00Z" },
      ]);
      for (let i = 0; i < 2; i++) await hooks.get("agent.turn.after")!({
        agent: { id: sent.id }, turnId: "summary", outcome: { kind: "completed" },
      }, { paseo: api });
      assert.deepEqual((await listInbox(api, projectId)).items.filter((item) => item.kind === "master_summary").map((item) => item.detail),
        ["本周已完成核对"]);
      for (const row of [master, fake.agents.find((a) => a.labels[LABELS.role] === "sidecar")!]) {
        await hooks.get("agent.turn.after")!({ agent: row, outcome: { kind: "failed" } }, { paseo: api });
      }
      assert.equal(clock.tasks.size, 0);
      await hooks.get("agent.turn.after")!({ agent, outcome: { kind: "completed" } }, { paseo: api });
      assert.equal(clock.tasks.size, 1);
      override = { ...override, enabled: false };
      await onSettings!();
      assert.equal(clock.tasks.size, 0);
      override = { ...override, enabled: true, trigger: "interval", intervalMinutes: 7 };
      await onSettings!();
      assert.equal(clock.tasks.size, 1);
    } finally {
      cleanup();
    }
    assert.equal(clock.tasks.size, 0);
    assert.equal(hooks.size, 0);
    assert.equal(onSettings, undefined);
  } finally {
    unsubscribe();
    sidecar.dispose();
    await rm(home, { recursive: true, force: true });
  }
  console.log("sidecar tests passed");
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
