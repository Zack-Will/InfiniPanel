/// <reference types="node" />
// Run: npx -y tsx@4.19.2 test/activity-and-master-prompt.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";

import { subscribeProjectEvents } from "../server/events";
import { startMaster } from "../server/master";
import { getOrCreateBoard } from "../server/store";
import { injectCanvasTools } from "../server/tools";
import {
  resolvePacketRoute,
  samplePacketTrajectory,
  samplePolyline,
  sampleQuadraticBezier,
} from "../shared/canvas-activity";
import type { BoardEvent, CanvasPacketEvent } from "../shared/contracts";
import { computeLayout, computeVisualLinks } from "../shared/layout";
import { emptyBoard, type AgentView, type Board, type Snapshot, type WorkspaceView } from "../shared/model";
import {
  DEFAULT_MASTER_PROMPT,
  effectiveProjectOrchestration,
  LABELS,
  OrchestrationSettingsSchema,
} from "../shared/orchestration";
import { makeFake, PROJECT } from "./orchestration-fake";

function makeWs(id: string, name: string, status: WorkspaceView["status"] = "running"): WorkspaceView {
  return {
    id,
    name,
    status,
    kind: "local_checkout",
    directory: `/repo/${id}`,
    archived: false,
    createdAt: "2026-12-01T00:00:00Z",
    lastActivityAt: "2026-12-09T12:00:00Z",
    diffStat: null,
  };
}

function makeAg(over: Partial<AgentView> & { id: string; workspaceId: string }): AgentView {
  return {
    parentId: null,
    title: over.id,
    provider: "claude",
    model: "claude-opus-5-5",
    thinking: "medium",
    modeId: null,
    status: "running",
    requiresAttention: false,
    attentionReason: null,
    pendingPermissions: 0,
    archivedAt: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-09T12:00:00Z",
    lastUserMessageAt: null,
    turnStartedAt: null,
    contextUsed: null,
    contextMax: null,
    role: null,
    dispatchedBy: null,
    ...over,
  };
}

async function main() {
  // 1. Topology wires: dispatchedBy + direct parentId=master + collapsed workspace + collapsed section
  {
    const snapshot: Snapshot = {
      project: { id: "prj_topo", name: "Topo", rootPath: "/repo", kind: "git" },
      workspaces: [
        makeWs("ws_ctrl", "InfiniPanel 控制区", "running"),
        makeWs("ws_exp", "Expanded Main", "running"),
        makeWs("ws_parent", "Direct Child of Master", "done"),
        makeWs("ws_col", "Collapsed Workspace", "running"),
        makeWs("ws_sec_member", "In Collapsed Section", "running"),
      ],
      agents: [
        makeAg({ id: "m_ctrl", workspaceId: "ws_ctrl", role: "master", status: "idle" }),
        makeAg({ id: "ag_main", workspaceId: "ws_exp", dispatchedBy: "m_ctrl", status: "running" }),
        makeAg({ id: "ag_sub", workspaceId: "ws_exp", parentId: "ag_main", status: "idle" }),
        makeAg({ id: "ag_direct", workspaceId: "ws_parent", parentId: "m_ctrl", status: "idle" }),
        makeAg({ id: "ag_col", workspaceId: "ws_col", dispatchedBy: "m_ctrl", status: "running" }),
        makeAg({ id: "ag_sec", workspaceId: "ws_sec_member", dispatchedBy: "m_ctrl", status: "running" }),
      ],
      boardRevision: 5,
      fetchedAt: "2026-12-09T12:00:00Z",
    };

    const board: Board = {
      ...emptyBoard("prj_topo", []),
      controlWorkspaceId: "ws_ctrl",
      masterAgentId: "m_ctrl",
      regions: {
        ws_col: { pos: null, collapsed: true },
      },
      sections: [
        { id: "sec_hidden", title: "Collapsed Topic", color: "blue", workspaceIds: ["ws_sec_member"], collapsed: true, pos: null },
      ],
    };

    const layout = computeLayout(board, snapshot);
    const links = computeVisualLinks(layout, null, true);

    const expLink = links.find((l) => l.workspaceId === "ws_exp");
    assert.ok(expLink && expLink.active === true && (expLink.points?.length ?? 0) >= 3, "running dispatched Main workspace gets active routed bus trunk");

    const directLink = links.find((l) => l.workspaceId === "ws_parent");
    assert.ok(directLink && directLink.active === false && (directLink.points?.length ?? 0) >= 3, "workspace with agent directly parented by Master also gets routed bus trunk");

    const colLink = links.find((l) => l.workspaceId === "ws_col");
    assert.ok(colLink && colLink.active === true, "collapsed workspace with running Master agent gets active capsule wire");

    const secLink = links.find((l) => l.sectionId === "sec_hidden");
    assert.ok(secLink && secLink.active === true, "collapsed section with running Master agent gets active pill wire");

    // 2. Packet trajectory routing & sampling
    const vp = { x: -40, y: -40, w: 1600, h: 900 };
    const mkPkt = (over: Partial<CanvasPacketEvent>): CanvasPacketEvent => ({
      id: "p1",
      kind: "dispatch",
      from: { type: "control" },
      to: { type: "agent", id: "ag_main", workspaceId: "ws_exp" },
      at: "2026-12-09T12:00:00Z",
      ...over,
    });

    // Control -> Expanded Main rides exact orthogonal polyline
    const rDispatch = resolvePacketRoute(mkPkt({}), layout, vp);
    assert.ok(rDispatch && rDispatch.mode === "polyline" && !rDispatch.isFeixin);
    assert.ok(rDispatch.arrivalPoint);
    const p0 = samplePacketTrajectory(rDispatch, 0);
    const p1 = samplePacketTrajectory(rDispatch, 1);
    assert.ok(Math.hypot(p0.x - rDispatch.start.x, p0.y - rDispatch.start.y) < 1e-6);
    assert.ok(Math.hypot(p1.x - rDispatch.end.x, p1.y - rDispatch.end.y) < 1e-6);

    // Sub -> Main rides L-shaped tree wire inside workspace
    const rSubDone = resolvePacketRoute(
      mkPkt({
        kind: "sub_done",
        from: { type: "agent", id: "ag_sub", workspaceId: "ws_exp" },
        to: { type: "agent", id: "ag_main", workspaceId: "ws_exp" },
      }),
      layout,
      vp,
    );
    assert.ok(rSubDone && rSubDone.mode === "polyline" && !rSubDone.isFeixin && rSubDone.points.length === 3);

    // Collapsed section fallback anchors cleanly to collapsed section pill
    const rColSec = resolvePacketRoute(
      mkPkt({
        kind: "sub_done",
        from: { type: "agent", id: "ag_sec", workspaceId: "ws_sec_member" },
        to: { type: "control" },
      }),
      layout,
      vp,
    );
    assert.ok(rColSec && rColSec.mode === "polyline" && !rColSec.isFeixin);

    // Inbound Feixin (external -> agent) sweeps in along lifted quadratic Bezier arc
    const rFeixinIn = resolvePacketRoute(
      mkPkt({
        kind: "external_in",
        from: { type: "external" },
        to: { type: "agent", id: "ag_main", workspaceId: "ws_exp" },
      }),
      layout,
      vp,
    );
    assert.ok(rFeixinIn && rFeixinIn.mode === "arc" && rFeixinIn.isFeixin && rFeixinIn.arrivalPoint);
    assert.ok(rFeixinIn.ctrl.y < Math.min(rFeixinIn.p0.y, rFeixinIn.p2.y), "Feixin arc lifts gracefully above endpoints");

    // Outbound Feixin (agent -> external) leaves canvas with no on-canvas arrival ripple
    const rFeixinOut = resolvePacketRoute(
      mkPkt({
        kind: "external_out",
        from: { type: "agent", id: "ag_main", workspaceId: "ws_exp" },
        to: { type: "external" },
      }),
      layout,
      vp,
    );
    assert.ok(rFeixinOut && rFeixinOut.mode === "arc" && rFeixinOut.isFeixin && rFeixinOut.arrivalPoint === null);

    // Off-canvas unknown agent degrades cleanly to outbound Feixin
    const rOffCanvas = resolvePacketRoute(
      mkPkt({
        kind: "message",
        from: { type: "control" },
        to: { type: "agent", id: "ag_not_on_board", workspaceId: "ws_unimported" },
      }),
      layout,
      vp,
    );
    assert.ok(rOffCanvas && rOffCanvas.mode === "arc" && rOffCanvas.isFeixin);

    // Pure math edge checks
    const midPoly = samplePolyline([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 0.5);
    assert.ok(Math.abs(midPoly.x - 100) < 1e-6 && Math.abs(midPoly.y - 0) < 1e-6);
    const midArc = sampleQuadraticBezier({ x: 0, y: 100 }, { x: 100, y: 0 }, { x: 200, y: 100 }, 0.5);
    assert.ok(Math.abs(midArc.x - 100) < 1e-6 && Math.abs(midArc.y - 50) < 1e-6);
  }

  // 3. Master prompt settings defaults, project override, hot injection & live packet emission from tools
  {
    const baseSettings = OrchestrationSettingsSchema.parse({});
    assert.equal(baseSettings.masterPrompt, DEFAULT_MASTER_PROMPT);

    const customSettings = OrchestrationSettingsSchema.parse({
      masterPrompt: "Global custom master playbook",
      projectOverrides: {
        prj_special: { masterPrompt: "Project-specific research orchestration rules" },
      },
    });
    const effDefault = effectiveProjectOrchestration(customSettings, "prj_other");
    assert.equal(effDefault.masterPrompt, "Global custom master playbook");
    assert.equal(effDefault.masterPromptOverridden, false);

    const effSpecial = effectiveProjectOrchestration(customSettings, "prj_special");
    assert.equal(effSpecial.masterPrompt, "Project-specific research orchestration rules");
    assert.equal(effSpecial.masterPromptOverridden, true);
    assert.ok(effSpecial.overriddenFields.includes("masterPrompt"));

    // End-to-end tool injection + live packet emission on dispatch_task and send_to_agent
    const home = await mkdtemp(join(tmpdir(), "infinipanel-activity-test-"));
    process.env.PASEO_HOME = home;
    try {
      const fake = makeFake();
      const wsA = fake.addWorkspace("Alpha");
      await getOrCreateBoard(PROJECT.projectId, async () => []);
      const started = await startMaster(fake.api, PROJECT.projectId, "L2", "claude/claude-opus-5-5", "Custom init playbook");
      assert.ok(started.agentId);

      const opened = await injectCanvasTools(
        {
          agentId: started.agentId,
          workspaceId: started.controlWorkspaceId,
          provider: "claude",
          cwd: PROJECT.projectRootPath,
          reason: "resume",
          purpose: "interactive",
          title: "Master",
          background: false,
          labels: { [LABELS.role]: "master", [LABELS.project]: PROJECT.projectId },
          metadata: {},
          tools: [],
          env: {},
          mcpServers: {},
        } as PluginSessionOpenRequest,
        fake.api,
        async () => "L2",
        undefined,
        undefined,
        async () => "Hot-reloaded custom playbook v2",
      );
      assert.ok(opened?.appendSystemPrompt?.some((p) => p.includes("Hot-reloaded custom playbook v2")));

      const receivedPackets: CanvasPacketEvent[] = [];
      const unsub = subscribeProjectEvents(PROJECT.projectId, (ev: BoardEvent) => {
        if (ev.kind === "packet" && ev.packet) receivedPackets.push(ev.packet);
      });
      try {
        const dispatchTool = opened!.tools.find((t) => t.name === "dispatch_task")!;
        const sendTool = opened!.tools.find((t) => t.name === "send_to_agent")!;
        const ctx = {
          agent: { id: started.agentId, workspaceId: started.controlWorkspaceId, parentAgentId: null, provider: "claude", cwd: PROJECT.projectRootPath, title: "Master", background: false, metadata: {} },
          paseo: fake.api,
          signal: new AbortController().signal,
        };
        const dispRes = await dispatchTool.execute({ task: "Run experiment", title: "Exp 1", workspaceId: wsA.id }, ctx);
        assert.ok(!dispRes.isError);
        const createdAgentId = (dispRes.structuredContent as { agentId: string }).agentId;

        const sendRes = await sendTool.execute({ agentId: createdAgentId, text: "Status update?" }, ctx);
        assert.ok(!sendRes.isError);

        assert.equal(receivedPackets.length, 2);
        assert.equal(receivedPackets[0].kind, "dispatch");
        assert.equal(receivedPackets[0].from.type, "control");
        assert.equal(receivedPackets[0].to.id, createdAgentId);
        assert.equal(receivedPackets[1].kind, "message");
        assert.equal(receivedPackets[1].to.id, createdAgentId);
      } finally {
        unsub();
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }

  console.log("activity-and-master-prompt tests passed");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
