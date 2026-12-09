/// <reference types="node" />
// Run: npx -y tsx@4.19.2 test/guardrails-and-bus-routing.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startMaster } from "../server/master";
import { buildRealignPrompt } from "../server/orchestration";
import { getOrCreateBoard } from "../server/store";
import { allTools } from "../server/tools";
import { buildRoundedSvgPath, resolvePacketRoute } from "../shared/canvas-activity";
import { masterOrganizeRpc, type CanvasPacketEvent } from "../shared/contracts";
import { computeLayout, computeVisualLinks, type Rect } from "../shared/layout";
import { emptyBoard, type AgentView, type Board, type Point, type Snapshot, type WorkspaceView } from "../shared/model";
import { DEFAULT_ROLE_POLICIES, effectiveProjectOrchestration, OrchestrationSettingsSchema } from "../shared/orchestration";
import { makeFake, PROJECT } from "./orchestration-fake";

function makeWs(id: string, name: string, status: WorkspaceView["status"]): WorkspaceView {
  return {
    id,
    name,
    kind: "directory",
    directory: "/repo/theseus",
    archived: false,
    status,
    createdAt: "2026-12-09T10:00:00Z",
    lastActivityAt: "2026-12-09T12:00:00Z",
  };
}

function makeAg(over: Partial<AgentView> & { id: string; workspaceId: string }): AgentView {
  return {
    parentId: null,
    title: over.id,
    provider: "claude",
    model: "claude-opus-5-5",
    thinking: null,
    modeId: null,
    status: "idle",
    requiresAttention: false,
    attentionReason: null,
    pendingPermissions: 0,
    lastUserMessageAt: null,
    turnStartedAt: null,
    contextUsed: null,
    contextMax: null,
    role: null,
    dispatchedBy: null,
    createdAt: "2026-12-09T10:00:00Z",
    updatedAt: "2026-12-09T12:00:00Z",
    archivedAt: null,
    ...over,
  };
}

/** True when an orthogonal segment `(a -> b)` strictly penetrates the interior of `rect` (touching the boundary port at an endpoint is allowed). */
function segmentCrossesRectInterior(a: Point, b: Point, rect: Rect, eps = 1.5): boolean {
  const horiz = Math.abs(a.y - b.y) < 0.5;
  const vert = Math.abs(a.x - b.x) < 0.5;
  if (horiz) {
    const y = (a.y + b.y) / 2;
    const lo = Math.min(a.x, b.x);
    const hi = Math.max(a.x, b.x);
    return y > rect.y + eps && y < rect.y + rect.h - eps && hi > rect.x + eps && lo < rect.x + rect.w - eps;
  }
  if (vert) {
    const x = (a.x + b.x) / 2;
    const lo = Math.min(a.y, b.y);
    const hi = Math.max(a.y, b.y);
    return x > rect.x + eps && x < rect.x + rect.w - eps && hi > rect.y + eps && lo < rect.y + rect.h - eps;
  }
  return false;
}

async function main() {
  // 1. Settings defaults & per-project overrides for guardrails + dispatch modeId/thinking
  {
    const def = OrchestrationSettingsSchema.parse({});
    assert.equal(def.roles.maxActiveWorkspaces, 5);
    assert.equal(def.roles.maxConcurrentDispatchedAgents, 4);
    assert.equal(def.defaultDispatchModeId, "");
    assert.equal(def.defaultDispatchThinking, "");

    const custom = OrchestrationSettingsSchema.parse({
      defaultDispatchModeId: "auto",
      defaultDispatchThinking: "medium",
      roles: { maxActiveWorkspaces: 6, maxConcurrentDispatchedAgents: 3 },
      projectOverrides: {
        prj_x: {
          defaultDispatchModeId: "acceptEdits",
          defaultDispatchThinking: "high",
          roles: { maxActiveWorkspaces: 8, maxConcurrentDispatchedAgents: 5 },
        },
      },
    });
    const effX = effectiveProjectOrchestration(custom, "prj_x");
    assert.equal(effX.defaultDispatchModeId, "acceptEdits");
    assert.equal(effX.defaultDispatchThinking, "high");
    assert.equal(effX.roles.maxActiveWorkspaces, 8);
    assert.equal(effX.roles.maxConcurrentDispatchedAgents, 5);
    assert.ok(effX.overriddenFields.includes("defaultDispatchModeId"));
    assert.ok(effX.overriddenFields.includes("defaultDispatchThinking"));
    assert.ok(effX.overriddenFields.includes("roles.maxActiveWorkspaces"));
    assert.ok(effX.overriddenFields.includes("roles.maxConcurrentDispatchedAgents"));
  }

  // 2. Server guardrails: reuse-first dispatch, workspace cap, concurrency cap, modeId/thinking pass-through, canvas_read limits
  const home = await mkdtemp(join(tmpdir(), "infinipanel-guardrails-test-"));
  process.env.PASEO_HOME = home;
  try {
    const fake = makeFake();
    await getOrCreateBoard(PROJECT.projectId, async () => []);
    const master = await startMaster(fake.api, PROJECT.projectId, "L2", "claude/claude-opus-5-5");
    assert.ok(master.agentId);
    const masterId = master.agentId;
    const controlId = master.controlWorkspaceId!;

    let roles = { ...DEFAULT_ROLE_POLICIES, maxActiveWorkspaces: 2, maxConcurrentDispatchedAgents: 2 };
    let defaults = { modeId: "auto", thinking: "medium" };
    const session = {
      projectId: PROJECT.projectId,
      masterId,
      getLevel: async () => "L2" as const,
      getRoles: async () => roles,
      getDispatchDefaults: async () => defaults,
    };
    const tools = new Map(allTools(session).map((t) => [t.definition.name, t.definition]));
    const ctx = {
      agent: {
        id: masterId,
        workspaceId: controlId,
        parentAgentId: null,
        provider: "claude",
        cwd: PROJECT.projectRootPath,
        title: "Master",
        background: false,
        metadata: {},
      },
      paseo: fake.api,
      signal: new AbortController().signal,
    };
    const call = async (name: string, input: unknown) => {
      const def = tools.get(name)!;
      return def.execute(def.input.parse(input), ctx);
    };

    // 2a. Empty canvas allows first dispatch without explicit workspaceId/newWorkspaceTitle
    const first = await call("dispatch_task", { task: "搭建架构设计工作区", title: "架构设计" });
    assert.ok(!first.isError, `first dispatch on empty canvas should succeed: ${first.text}`);
    const firstData = first.structuredContent as { agentId: string; workspaceId: string; modeId?: string; thinking?: string };
    assert.equal(firstData.modeId, "auto", "inherits defaultDispatchModeId");
    assert.equal(firstData.thinking, "medium", "inherits defaultDispatchThinking");
    const firstCall = fake.calls.filter((c) => c.op === "agents.create").at(-1)!.args as { config: Record<string, unknown> };
    assert.equal(firstCall.config.modeId, "auto");
    assert.equal(firstCall.config.thinkingOptionId, "medium");

    // 2b. With an existing active workspace, omitting BOTH workspaceId and newWorkspaceTitle is rejected (reuse-first!)
    const missingTarget = await call("dispatch_task", { task: "顺手做个调研" });
    assert.equal(missingTarget.isError, true);
    assert.match(missingTarget.text!, /workspaceId.*复用/);

    // 2c. Explicit modeId & thinking override project defaults when reusing workspaceId
    const second = await call("dispatch_task", {
      task: "补充状态面细节",
      workspaceId: firstData.workspaceId,
      title: "状态面",
      modeId: "acceptEdits",
      thinking: "high",
    });
    assert.ok(!second.isError, `reusing existing workspace should succeed: ${second.text}`);
    const secondCall = fake.calls.filter((c) => c.op === "agents.create").at(-1)!.args as { config: Record<string, unknown> };
    assert.equal(secondCall.config.modeId, "acceptEdits");
    assert.equal(secondCall.config.thinkingOptionId, "high");

    // 2d. Concurrency cap (2/2 running/initializing dispatched agents) blocks a 3rd simultaneous dispatch
    const thirdBlocked = await call("dispatch_task", {
      task: "再来一个并行任务",
      workspaceId: firstData.workspaceId,
    });
    assert.equal(thirdBlocked.isError, true);
    assert.match(thirdBlocked.text!, /并发派发代理已达上限（2\/2）/);

    // Verify canvas_read exposes live limits cleanly
    const readRes = await call("canvas_read", {});
    assert.ok(!readRes.isError);
    const limits = (readRes.structuredContent as { limits: Record<string, unknown> }).limits;
    assert.equal(limits.activeWorkspaces, 1);
    assert.equal(limits.maxActiveWorkspaces, 2);
    assert.equal(limits.runningDispatchedAgents, 2);
    assert.equal(limits.maxConcurrentDispatchedAgents, 2);
    assert.equal(limits.defaultDispatchModeId, "auto");
    assert.equal(limits.defaultDispatchThinking, "medium");

    // Finish both running agents so concurrency frees up; now test maxActiveWorkspaces cap (2)
    for (const a of fake.agents) {
      if (a.id !== masterId) a.status = "idle";
    }
    const ws2Res = await call("workspace_create", { title: "文献与评测" });
    assert.ok(!ws2Res.isError, `2nd workspace under cap=2 should succeed: ${ws2Res.text}`);

    // 3rd workspace must be rejected by both workspace_create and dispatch_task(newWorkspaceTitle)
    const ws3Blocked = await call("workspace_create", { title: "碎片工作区 3" });
    assert.equal(ws3Blocked.isError, true);
    assert.match(ws3Blocked.text!, /活跃工作区已达上限（2\/2）/);

    const dispatchWs3Blocked = await call("dispatch_task", { task: "新任务", newWorkspaceTitle: "碎片工作区 3" });
    assert.equal(dispatchWs3Blocked.isError, true);
    assert.match(dispatchWs3Blocked.text!, /活跃工作区已达上限（2\/2）/);

    // Reusing an existing workspace STILL works even when activeWorkspaces === maxActiveWorkspaces!
    const reuseAtCap = await call("dispatch_task", { task: "继续复用旧工作区", workspaceId: firstData.workspaceId });
    assert.ok(!reuseAtCap.isError, `dispatching into existing workspace at cap must succeed: ${reuseAtCap.text}`);
  } finally {
    await rm(home, { recursive: true, force: true });
  }

  // 3. Gutter-Bus Rounded-Corner Routing: 0 box crossings across complex multi-row + left-quadrant + below-control layouts
  {
    const snapshot: Snapshot = {
      project: { id: "prj_bus", name: "TheseusAgent", rootPath: "/repo/theseus", kind: "git" },
      workspaces: [
        makeWs("ws_ctrl", "InfiniPanel 控制区", "running"),
        makeWs("ws_s1", "架构设计", "attention"),
        makeWs("ws_s2", "新颖性核验", "attention"),
        makeWs("ws_s3", "开销盘点", "attention"),
        makeWs("ws_s4", "在线实验设计", "attention"),
        makeWs("ws_r1", "CPU 数据补测", "running"),
        makeWs("ws_r2", "相关工作深读", "running"),
        makeWs("ws_left", "左侧拖放工作区", "running"),
        makeWs("ws_below", "控制区下方工作区", "done"),
        makeWs("ws_col", "收起工作区", "running"),
      ],
      agents: [
        makeAg({ id: "m_ctrl", workspaceId: "ws_ctrl", role: "master", status: "idle" }),
        makeAg({ id: "a_s1a", workspaceId: "ws_s1", dispatchedBy: "m_ctrl", status: "idle", requiresAttention: true }),
        makeAg({ id: "a_s1b", workspaceId: "ws_s1", dispatchedBy: "m_ctrl", status: "idle" }),
        makeAg({ id: "a_s2", workspaceId: "ws_s2", dispatchedBy: "m_ctrl", status: "idle", requiresAttention: true }),
        makeAg({ id: "a_s3", workspaceId: "ws_s3", dispatchedBy: "m_ctrl", status: "idle", requiresAttention: true }),
        makeAg({ id: "a_s4", workspaceId: "ws_s4", dispatchedBy: "m_ctrl", status: "idle", requiresAttention: true }),
        makeAg({ id: "a_r1", workspaceId: "ws_r1", dispatchedBy: "m_ctrl", status: "running" }),
        makeAg({ id: "a_r2", workspaceId: "ws_r2", dispatchedBy: "m_ctrl", status: "running", pendingPermissions: 1 }),
        makeAg({ id: "a_left", workspaceId: "ws_left", dispatchedBy: "m_ctrl", status: "running" }),
        makeAg({ id: "a_below", workspaceId: "ws_below", dispatchedBy: "m_ctrl", status: "idle" }),
        makeAg({ id: "a_col", workspaceId: "ws_col", dispatchedBy: "m_ctrl", status: "running" }),
      ],
      boardRevision: 10,
      fetchedAt: "2026-12-09T12:00:00Z",
    };

    const board: Board = {
      ...emptyBoard("prj_bus", []),
      controlWorkspaceId: "ws_ctrl",
      masterAgentId: "m_ctrl",
      regions: {
        ws_left: { pos: { x: -480, y: 40 }, collapsed: false },
        ws_below: { pos: { x: 10, y: 520 }, collapsed: false },
        ws_col: { pos: null, collapsed: true },
      },
      cards: [
        {
          id: "c_free_1",
          kind: "note",
          title: "控制区下方便签",
          text: "说明文字",
          url: null,
          done: false,
          workspaceId: null,
          agentId: null,
          pos: { x: 0, y: 316 },
          createdBy: "agent:m_ctrl",
          createdAt: "2026-12-09T10:00:00Z",
          updatedAt: "2026-12-09T10:00:00Z",
        },
      ],
      sections: [
        {
          id: "sec_main",
          title: "系统侧转向 (ATC'27)",
          color: "blue",
          workspaceIds: ["ws_s1", "ws_s2", "ws_s3", "ws_s4"],
          collapsed: false,
          pos: null,
        },
      ],
    };

    const layout = computeLayout(board, snapshot);
    const links = computeVisualLinks(layout, null, true);
    const dispatchLinks = links.filter((l) => l.kind === "dispatch");

    // 1 trunk per workspace (ws_s1 has 2 dispatched agents -> STILL 1 trunk with dispatchedCount === 2!)
    assert.equal(dispatchLinks.length, 9, "one clean trunk per Master-linked workspace");
    const ws1Link = dispatchLinks.find((l) => l.workspaceId === "ws_s1")!;
    assert.equal(ws1Link.dispatchedCount, 2);
    assert.equal(ws1Link.active, false);

    // ws_r2 has running + pendingPermissions -> tone prioritizes "need" while active stays true!
    const wsR2Link = dispatchLinks.find((l) => l.workspaceId === "ws_r2")!;
    assert.equal(wsR2Link.active, true);
    assert.equal(wsR2Link.tone, "need");

    // Same-row section workspaces share one unified horizontal corridorY!
    const rowCorridors = ["ws_s1", "ws_s2", "ws_s3", "ws_s4"].map((id) => {
      const pts = dispatchLinks.find((l) => l.workspaceId === id)!.points!;
      assert.ok(pts.length >= 4);
      return pts[pts.length - 2].y;
    });
    assert.equal(new Set(rowCorridors).size, 1, "same-row workspaces share a single horizontal bus corridor");

    // Left-quadrant workspace exits Control Zone's LEFT edge cleanly!
    const leftLink = dispatchLinks.find((l) => l.workspaceId === "ws_left")!;
    assert.equal(leftLink.from.x, layout.ctrl.x, "left-side workspace exits Control Zone left port");

    // ZERO crossings invariant: no segment of ANY dispatch wire penetrates ANY box obstacle!
    const allBoxObstacles: Rect[] = [
      layout.ctrl,
      ...layout.regions.map((r) => r.rect),
      ...layout.cards.filter((c) => !c.card.workspaceId).map((c) => c.rect),
    ];
    for (const link of dispatchLinks) {
      const pts = link.points!;
      assert.ok(pts.length >= 3, `link ${link.id} has routed points`);
      const svgPath = buildRoundedSvgPath(pts, 10);
      assert.ok(svgPath.startsWith("M ") && svgPath.includes(" Q "), `link ${link.id} produces smooth rounded SVG path`);
      for (let i = 0; i < pts.length - 1; i++) {
        for (const box of allBoxObstacles) {
          assert.equal(
            segmentCrossesRectInterior(pts[i], pts[i + 1], box),
            false,
            `segment ${i} of ${link.id} (${JSON.stringify(pts[i])} -> ${JSON.stringify(pts[i + 1])}) must not cross box ${JSON.stringify(box)}`,
          );
        }
      }
    }

    // Packet routing rides the EXACT routed bus points (forward on dispatch, reversed on sub_done)!
    const pktDispatch: CanvasPacketEvent = {
      id: "pkt_1",
      kind: "dispatch",
      from: { type: "control" },
      to: { type: "agent", id: "a_r1", workspaceId: "ws_r1" },
      at: "2026-12-09T12:00:00Z",
    };
    const r1Link = dispatchLinks.find((l) => l.workspaceId === "ws_r1")!;
    const routeOut = resolvePacketRoute(pktDispatch, layout, null, links);
    assert.ok(routeOut && routeOut.mode === "polyline");
    assert.equal(routeOut.linkId, r1Link.id);
    assert.deepEqual(routeOut.points, r1Link.points);

    const routeBack = resolvePacketRoute(
      { ...pktDispatch, id: "pkt_2", kind: "sub_done", from: pktDispatch.to, to: pktDispatch.from },
      layout,
      null,
      links,
    );
    assert.ok(routeBack && routeBack.mode === "polyline");
    assert.equal(routeBack.linkId, r1Link.id);
    assert.deepEqual(routeBack.points, [...r1Link.points!].reverse());
  }

  // 4. Realign prompt builder & RPC contract validation
  {
    const parsed = masterOrganizeRpc.input.parse({ projectId: "prj_theseus", mode: "realign", instruction: "优先保留架构与实验两区" });
    assert.equal(parsed.mode, "realign");
    const prompt = buildRealignPrompt({
      masterPrompt: "核心规范：工作区保持 2–5 个长期领域容器",
      activeWorkspaces: [
        { id: "ws_1", name: "架构设计", status: "attention", agentCount: 1, sectioned: true },
        { id: "ws_2", name: "新颖性核验", status: "attention", agentCount: 1, sectioned: true },
        { id: "ws_3", name: "开销盘点", status: "attention", agentCount: 1, sectioned: true },
        { id: "ws_4", name: "在线实验", status: "attention", agentCount: 1, sectioned: true },
        { id: "ws_5", name: "相关工作深读", status: "idle", agentCount: 1, sectioned: false },
        { id: "ws_6", name: "CPU 数据补测", status: "idle", agentCount: 1, sectioned: false },
      ],
      maxActiveWorkspaces: 5,
      runningDispatchedAgents: 0,
      maxConcurrentDispatchedAgents: 4,
      masterCallbackMode: "coalesce",
      defaultDispatchModeId: "auto",
      defaultDispatchThinking: "medium",
      instruction: "优先保留架构与实验两区",
    });
    assert.ok(prompt.includes("核心规范：工作区保持 2–5 个长期领域容器"));
    assert.ok(prompt.includes("6 / 5（已超上限"));
    assert.ok(prompt.includes("单会话/空工作区（6）"));
    assert.ok(prompt.includes("游离未入分区工作区（2）"));
    assert.ok(prompt.includes("modeId=auto"));
    assert.ok(prompt.includes("优先保留架构与实验两区"));
    assert.ok(prompt.includes("严禁擅自归档或删除"));
  }

  console.log("ok   guardrails, reuse-first dispatch, modeId/thinking, realign prompt, and 0-crossing PCB bus routing");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
