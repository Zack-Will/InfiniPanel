/// <reference types="node" />
// Run: npx -y tsx@4.19.2 test/master-callback.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";

import { subscribeProjectEvents } from "../server/events";
import { startMaster } from "../server/master";
import { createMasterCallbackRelay, defaultMasterCallbackRelay } from "../server/master-callback";
import { getOrCreateBoard } from "../server/store";
import { injectCanvasTools } from "../server/tools";
import type { BoardEvent, CanvasPacketEvent } from "../shared/contracts";
import { LABELS, effectiveProjectOrchestration, OrchestrationSettingsSchema } from "../shared/orchestration";
import { makeFake, PROJECT } from "./orchestration-fake";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // 0. Settings schema defaults & per-project override for masterCallbackMode
  {
    const def = OrchestrationSettingsSchema.parse({});
    assert.equal(def.masterCallbackMode, "coalesce");
    const custom = OrchestrationSettingsSchema.parse({
      masterCallbackMode: "all_done",
      projectOverrides: { prj_fast: { masterCallbackMode: "immediate" } },
    });
    assert.equal(effectiveProjectOrchestration(custom, "prj_other").masterCallbackMode, "all_done");
    const effFast = effectiveProjectOrchestration(custom, "prj_fast");
    assert.equal(effFast.masterCallbackMode, "immediate");
    assert.equal(effFast.masterCallbackModeOverridden, true);
    assert.ok(effFast.overriddenFields.includes("masterCallbackMode"));
  }

  const home = await mkdtemp(join(tmpdir(), "infinipanel-callback-test-"));
  process.env.PASEO_HOME = home;
  try {
    const fake = makeFake();
    const ws1 = fake.addWorkspace("开销盘点");
    const ws2 = fake.addWorkspace("新颖性核验");
    const ws3 = fake.addWorkspace("架构设计");
    const ws4 = fake.addWorkspace("在线收益");
    await getOrCreateBoard(PROJECT.projectId, async () => []);

    const master = await startMaster(fake.api, PROJECT.projectId, "L2", "claude/claude-opus-5-5");
    assert.ok(master.agentId);
    const masterId = master.agentId;

    // Helper to record calls to Master's `send(text, opts)`
    const masterInbox: Array<{ text: string; opts?: unknown }> = [];
    const origRef = fake.api.agents.ref.bind(fake.api.agents);
    fake.api.agents.ref = ((id: string) => {
      const h = origRef(id);
      if (id === masterId) {
        return {
          ...h,
          send: async (text: string, opts?: unknown) => {
            masterInbox.push({ text, opts });
          },
        };
      }
      return h;
    }) as typeof fake.api.agents.ref;

    const relay = createMasterCallbackRelay({ coalesceMs: 60, soloFlushMs: 15 });
    try {
      // 1. Coalesce burst of 2 finishing workers while 2 siblings remain running, then disarm so manual turns stay silent
      const a1 = fake.addAgent({ workspaceId: ws1.id, title: "开销盘点 Main", status: "running", labels: { [LABELS.dispatchedBy]: masterId } });
      const a2 = fake.addAgent({ workspaceId: ws2.id, title: "新颖性核验 Main", status: "running", labels: { [LABELS.dispatchedBy]: masterId } });
      const a3 = fake.addAgent({ workspaceId: ws3.id, title: "架构设计 Main", status: "running", labels: { [LABELS.dispatchedBy]: masterId } });
      const a4 = fake.addAgent({ workspaceId: ws4.id, title: "在线收益 Main", status: "running", labels: { [LABELS.dispatchedBy]: masterId } });

      fake.timelines.set(a1.id, [{ item: { type: "assistant_message", text: "开销盘点完成：P99 延迟增加 3.2ms。" } }]);
      fake.timelines.set(a2.id, [{ item: { type: "assistant_message", text: "新颖性核验完成：已排除 2 篇近似工作。" } }]);

      for (const [ag, ws] of [[a1, ws1], [a2, ws2], [a3, ws3], [a4, ws4]] as const) {
        await relay.arm({ projectId: PROJECT.projectId, agentId: ag.id, workspaceId: ws.id, title: ag.title!, masterId, notify: "each" });
      }

      a1.status = "idle";
      a2.status = "idle";
      await relay.onTurnAfter({
        paseo: fake.api, projectId: PROJECT.projectId, agentId: a1.id, agentTitle: a1.title, workspaceId: ws1.id,
        turnId: null, outcome: { kind: "completed" }, callbackMode: "coalesce",
      });
      await relay.onTurnAfter({
        paseo: fake.api, projectId: PROJECT.projectId, agentId: a2.id, agentTitle: a2.title, workspaceId: ws2.id,
        turnId: null, outcome: { kind: "completed" }, callbackMode: "coalesce",
      });
      assert.equal(masterInbox.length, 0, "should coalesce during 60ms burst window");
      await sleep(110);
      assert.equal(masterInbox.length, 1, "two simultaneous finishes merge into ONE queued callback to Master");
      assert.ok(masterInbox[0].text.includes("开销盘点完成：P99 延迟增加 3.2ms"));
      assert.ok(masterInbox[0].text.includes("新颖性核验完成：已排除 2 篇近似工作"));
      assert.ok(masterInbox[0].text.includes("仍在运行的同批派发任务（2）"), "includes remaining sibling progress");
      assert.deepEqual(masterInbox[0].opts, { sourceAgentId: a2.id, activeTurnBehavior: "queue" });

      // Subsequent manual chat on already-disarmed a1 must NOT wake Master!
      const secondTurn = await relay.onTurnAfter({
        paseo: fake.api, projectId: PROJECT.projectId, agentId: a1.id, agentTitle: a1.title, workspaceId: ws1.id,
        turnId: null, outcome: { kind: "completed" }, callbackMode: "coalesce",
      });
      assert.equal(secondTurn.handled, false);
      await sleep(90);
      assert.equal(masterInbox.length, 1, "manual user chat after disarm must never wake Master");

      // Canceled turn on a3 disarms quietly without waking Master
      await relay.onTurnAfter({
        paseo: fake.api, projectId: PROJECT.projectId, agentId: a3.id, agentTitle: a3.title, workspaceId: ws3.id,
        turnId: null, outcome: { kind: "canceled", reason: "user_stop" }, callbackMode: "coalesce",
      });
      await relay.disarm(PROJECT.projectId, a4.id);
      assert.equal(masterInbox.length, 1);

      // 2. Barrier mode (`all_done`): holds until every sibling completes, EXCEPT failures flush immediately!
      masterInbox.length = 0;
      const b1 = fake.addAgent({ workspaceId: ws1.id, title: "Batch 1", status: "running" });
      const b2 = fake.addAgent({ workspaceId: ws2.id, title: "Batch 2", status: "running" });
      fake.timelines.set(b1.id, [{ item: { type: "assistant_message", text: "Batch 1 done" } }]);
      fake.timelines.set(b2.id, [{ item: { type: "assistant_message", text: "Batch 2 done" } }]);
      await relay.arm({ projectId: PROJECT.projectId, agentId: b1.id, workspaceId: ws1.id, title: "Batch 1", masterId, notify: "all_done" });
      await relay.arm({ projectId: PROJECT.projectId, agentId: b2.id, workspaceId: ws2.id, title: "Batch 2", masterId, notify: "all_done" });

      b1.status = "idle";
      await relay.onTurnAfter({
        paseo: fake.api, projectId: PROJECT.projectId, agentId: b1.id, agentTitle: "Batch 1", workspaceId: ws1.id,
        turnId: null, outcome: { kind: "completed" }, callbackMode: "all_done",
      });
      await sleep(100);
      assert.equal(masterInbox.length, 0, "all_done barrier holds while Batch 2 is still running");

      b2.status = "idle";
      await relay.onTurnAfter({
        paseo: fake.api, projectId: PROJECT.projectId, agentId: b2.id, agentTitle: "Batch 2", workspaceId: ws2.id,
        turnId: null, outcome: { kind: "completed" }, callbackMode: "all_done",
      });
      await sleep(80);
      assert.equal(masterInbox.length, 1, "flushes combined report once final sibling completes");
      assert.ok(masterInbox[0].text.includes("Batch 1 done") && masterInbox[0].text.includes("Batch 2 done"));
      assert.ok(masterInbox[0].text.includes("全部结束"));

      // Failure flushes immediately even while a barrier sibling is still running
      masterInbox.length = 0;
      const f1 = fake.addAgent({ workspaceId: ws1.id, title: "Fail 1", status: "running" });
      const f2 = fake.addAgent({ workspaceId: ws2.id, title: "Still Running", status: "running" });
      await relay.arm({ projectId: PROJECT.projectId, agentId: f1.id, workspaceId: ws1.id, title: "Fail 1", masterId, notify: "all_done" });
      await relay.arm({ projectId: PROJECT.projectId, agentId: f2.id, workspaceId: ws2.id, title: "Still Running", masterId, notify: "all_done" });
      const failRes = await relay.onTurnAfter({
        paseo: fake.api, projectId: PROJECT.projectId, agentId: f1.id, agentTitle: "Fail 1", workspaceId: ws1.id,
        turnId: null, outcome: { kind: "failed", error: { message: "CUDA OOM" } }, callbackMode: "all_done",
      });
      assert.equal(failRes.flushedImmediately, true);
      assert.equal(masterInbox.length, 1);
      assert.ok(masterInbox[0].text.includes("CUDA OOM"));
      assert.ok(masterInbox[0].text.includes("Still Running"));
      await relay.disarm(PROJECT.projectId, f2.id);

      // 3. `report_to_master` tool injection & execution + anti-double-report disarm
      masterInbox.length = 0;
      const makeOpen = (agentId: string, labels: Record<string, string>): PluginSessionOpenRequest => ({
        agentId, workspaceId: ws1.id, provider: "claude", cwd: PROJECT.projectRootPath,
        reason: "create", purpose: "interactive", title: "Worker", background: false,
        labels, metadata: {}, tools: [], env: {}, mcpServers: {},
      });

      // Standalone Main (not dispatched by Master) does NOT get report_to_master
      const standaloneOpen = await injectCanvasTools(makeOpen("ag_plain", {}), fake.api, async () => "L2", undefined, async () => OrchestrationSettingsSchema.parse({}).roles);
      assert.ok(!standaloneOpen?.tools.some((t) => t.name === "report_to_master"));

      // Subagent does NOT get report_to_master even if label present
      const subOpen = await injectCanvasTools(
        makeOpen("ag_sub_x", { [LABELS.dispatchedBy]: masterId, "paseo.parent-agent-id": a1.id }),
        fake.api, async () => "L2", undefined, async () => OrchestrationSettingsSchema.parse({}).roles,
      );
      assert.ok(!subOpen?.tools.some((t) => t.name === "report_to_master"));

      // Master-dispatched Main DOES get report_to_master
      const dispatchedOpen = await injectCanvasTools(
        makeOpen(a1.id, { [LABELS.dispatchedBy]: masterId }),
        fake.api, async () => "L2", undefined, async () => OrchestrationSettingsSchema.parse({}).roles,
      );
      const reportTool = dispatchedOpen?.tools.find((t) => t.name === "report_to_master");
      assert.ok(reportTool, "Master-dispatched Main receives report_to_master");
      assert.ok(
        dispatchedOpen?.appendSystemPrompt?.some((p) => p.includes("Domain Lead Main") && p.includes("Subagent")),
        "Master-dispatched Main receives Domain Lead charter instructing direct execution or Subagent delegation",
      );

      // Arm default relay, call report_to_master(kind: "blocked") -> keeps armed; then kind: "completed" -> disarms!
      await defaultMasterCallbackRelay.arm({ projectId: PROJECT.projectId, agentId: a1.id, workspaceId: ws1.id, title: a1.title!, masterId, notify: "each" });
      const packets: CanvasPacketEvent[] = [];
      const unsubPkt = subscribeProjectEvents(PROJECT.projectId, (ev: BoardEvent) => {
        if (ev.kind === "packet" && ev.packet) packets.push(ev.packet);
      });
      try {
        const ctx = {
          agent: { id: a1.id, workspaceId: ws1.id, parentAgentId: null, provider: "claude", cwd: PROJECT.projectRootPath, title: a1.title, background: false, metadata: {} },
          paseo: fake.api,
          signal: new AbortController().signal,
        };
        const r1 = await reportTool.execute({ kind: "blocked", summary: "需要确认是否覆盖生产配置", needsReply: true }, ctx);
        assert.ok(!r1.isError);
        assert.equal(masterInbox.length, 1);
        assert.ok(masterInbox[0].text.includes("卡点求助") && masterInbox[0].text.includes("needsReply=true"));
        assert.equal(packets.at(-1)?.kind, "permission");

        const r2 = await reportTool.execute({ kind: "completed", summary: "全部实验已完成并写入结论卡片", needsReply: false }, ctx);
        assert.ok(!r2.isError);
        assert.equal(masterInbox.length, 2);
        assert.equal(packets.at(-1)?.kind, "sub_done");

        // Turn-end auto-callback should now be disarmed (no duplicate delivery!)
        const afterTurn = await defaultMasterCallbackRelay.onTurnAfter({
          paseo: fake.api, projectId: PROJECT.projectId, agentId: a1.id, agentTitle: a1.title, workspaceId: ws1.id,
          turnId: null, outcome: { kind: "completed" }, callbackMode: "immediate",
        });
        assert.equal(afterTurn.handled, false, "completed report_to_master disarms turn-end callback to prevent double delivery");
      } finally {
        unsubPkt();
      }
    } finally {
      relay.dispose();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }

  console.log("master-callback tests passed");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
