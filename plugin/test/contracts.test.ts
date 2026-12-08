/// <reference types="node" />
// Run: npx -y tsx@4.19.2 test/contracts.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { computeLayout, computeVisualLinks } from "../client/layout";
import { listInbox, markInboxRead, runInboxAction } from "../server/inbox";
import { createSidecar, listSidecarReports } from "../server/sidecar";
import { getOrCreateBoard, mutateBoard, readStoredBoard } from "../server/store";
import { emptyBoard, type AgentView, type Board, type Card, type Snapshot, type WorkspaceView } from "../shared/model";
import { effectiveProjectOrchestration, OrchestrationSettingsSchema } from "../shared/orchestration";
import { makeFake, PROJECT } from "./orchestration-fake";

async function main() {
  // 1. Layout: thematic sections (expanded + collapsed), file card, todo counts, visual links
  const ws = (id: string, status: WorkspaceView["status"]): WorkspaceView => ({
    id,
    name: id,
    status,
    kind: "local_checkout",
    directory: "/p",
    archived: false,
    createdAt: null,
    lastActivityAt: "2026-11-05T00:00:00Z",
    diffStat: { additions: 12, deletions: 4 },
  });
  const ag = (id: string, workspaceId: string, dispatchedBy: string | null = null): AgentView => ({
    id,
    workspaceId,
    parentId: null,
    title: id,
    provider: "claude",
    model: "claude-opus-5-5",
    thinking: "max",
    modeId: null,
    status: "running",
    requiresAttention: false,
    attentionReason: null,
    pendingPermissions: 0,
    archivedAt: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    lastUserMessageAt: null,
    turnStartedAt: null,
    contextUsed: null,
    contextMax: null,
    role: null,
    dispatchedBy,
  });

  const snapshot: Snapshot = {
    project: { id: "prj", name: "P", rootPath: "/p", kind: "git" },
    workspaces: [ws("w1", "running"), ws("w2", "needs_input")],
    agents: [ag("m1", "w1", "master_1"), ag("m2", "w2", null)],
    boardRevision: 1,
    fetchedAt: "",
  };
  const cards: Card[] = [
    {
      id: "c1",
      kind: "todo",
      text: "Check NUMA",
      url: null,
      done: true,
      workspaceId: "w1",
      agentId: "m1",
      pos: { x: 0, y: 0 },
      createdBy: "agent:master_1",
      source: "sidecar",
      color: "amber",
      createdAt: "",
      updatedAt: "",
    },
    {
      id: "c2",
      kind: "file",
      title: "Results CSV",
      text: "hash v2 benchmark",
      filePath: "results/gnr_hash_v2.csv",
      url: null,
      done: false,
      workspaceId: null,
      agentId: "m1",
      pos: { x: 20, y: 340 },
      createdBy: "user",
      createdAt: "",
      updatedAt: "",
    },
  ];
  const board: Board = {
    ...emptyBoard("prj", []),
    cards,
    sections: [{ id: "s1", title: "ASPLOS", color: "blue", workspaceIds: ["w1", "w2"], collapsed: false, pos: null }],
  };

  const expanded = computeLayout(board, snapshot);
  assert.equal(expanded.sections.length, 1);
  assert.equal(expanded.sections[0].memberCount, 2);
  assert.equal(expanded.sections[0].todoDone, 1);
  assert.equal(expanded.sections[0].todoTotal, 1);
  assert.equal(expanded.regions.length, 2);
  const links = computeVisualLinks(expanded, "c2", true);
  assert.equal(links.filter((l) => l.kind === "dispatch").length, 1);
  assert.equal(links.filter((l) => l.kind === "reference").length, 1);

  const collapsed = computeLayout(
    { ...board, sections: [{ ...board.sections![0], collapsed: true }] },
    snapshot,
  );
  assert.equal(collapsed.sections[0].collapsed, true);
  assert.equal(collapsed.regions.length, 0, "collapsed section hides its member regions");

  // 2. Effective project orchestration settings merge & override detection
  const settings = OrchestrationSettingsSchema.parse({
    masterLevel: "L2",
    roles: { sidecarCanWriteTodoAndInbox: false, pinnedMoveMinLevel: "L2" },
    sidecar: { outputs: { todo: false, webhook: true } },
    projectOverrides: {
      prj_a: {
        masterLevel: "L3",
        roles: { pinnedMoveMinLevel: "L4" },
        sidecar: { enabled: true, outputs: { notifyMaster: false } },
      },
    },
  });
  const effA = effectiveProjectOrchestration(settings, "prj_a");
  assert.equal(effA.masterLevel, "L3");
  assert.equal(effA.masterLevelOverridden, true);
  assert.equal(effA.sidecar.enabled, true);
  assert.equal(effA.sidecar.outputs.inbox, true);
  assert.equal(effA.sidecar.outputs.todo, false);
  assert.equal(effA.sidecar.outputs.webhook, true);
  assert.equal(effA.roles.sidecarCanWriteTodoAndInbox, false);
  assert.equal(effA.roles.pinnedMoveMinLevel, "L4");
  assert.equal(effectiveProjectOrchestration(settings, "prj_b").roles.pinnedMoveMinLevel, "L2");
  assert.ok(!effA.overriddenFields.includes("roles.sidecarCanWriteTodoAndInbox"));
  assert.equal(effA.sidecar.outputs.notifyMaster, false);
  assert.ok(effA.overriddenFields.includes("masterLevel"));
  assert.ok(effA.overriddenFields.includes("sidecar.enabled"));
  assert.ok(effA.overriddenFields.includes("sidecar.outputs.notifyMaster"));

  // 2b. Display language & wheel mode settings defaults and validation
  assert.equal(OrchestrationSettingsSchema.parse({}).language, "auto");
  assert.equal(OrchestrationSettingsSchema.parse({ language: "zh-CN" }).language, "zh-CN");
  assert.equal(OrchestrationSettingsSchema.parse({ language: "en" }).language, "en");
  assert.throws(() => OrchestrationSettingsSchema.parse({ language: "fr" }));

  assert.equal(OrchestrationSettingsSchema.parse({}).wheelMode, "pan");
  assert.equal(OrchestrationSettingsSchema.parse({ wheelMode: "pan" }).wheelMode, "pan");
  assert.equal(OrchestrationSettingsSchema.parse({ wheelMode: "zoom" }).wheelMode, "zoom");
  assert.throws(() => OrchestrationSettingsSchema.parse({ wheelMode: "rotate" }));

  // 3. Server Inbox + Sidecar contract
  const home = await mkdtemp(join(tmpdir(), "infinipanel-contracts-"));
  process.env.PASEO_HOME = home;
  try {
    const fake = makeFake();
    const ws1 = fake.addWorkspace("SNC Test");
    await getOrCreateBoard(PROJECT.projectId, async () => []);
    fake.addAgent({ workspaceId: ws1.id, title: "SNC Runner", status: "error", requiresAttention: true, attentionReason: "error" });
    await mutateBoard(PROJECT.projectId, "agent:m_test", "新建便签「总结」", (b) => ({ ...b, collapseDone: true }));

    const inbox = await listInbox(fake.api, PROJECT.projectId);
    assert.equal(inbox.implemented, true);
    assert.equal(inbox.items.length, 2);
    assert.equal(inbox.unreadCount, 2);
    const errItem = inbox.items.find((i) => i.kind === "agent_error")!;
    const logItem = inbox.items.find((i) => i.kind === "board_change")!;
    assert.ok(errItem && logItem);

    const todoRes = await runInboxAction(fake.api, PROJECT.projectId, errItem.id, "convert_to_todo");
    assert.equal(todoRes.ok, true);
    assert.ok(todoRes.createdCardId);
    const afterTodo = (await readStoredBoard(PROJECT.projectId))!.board;
    assert.ok(afterTodo.cards.some((c) => c.id === todoRes.createdCardId && c.kind === "todo"));

    const revRes = await runInboxAction(fake.api, PROJECT.projectId, logItem.id, "revert");
    assert.equal(revRes.ok, true);

    const readRes = await markInboxRead(fake.api, PROJECT.projectId, "all");
    assert.equal(readRes.unreadCount, 0);

    const sidecar = createSidecar(async () => effA);
    try {
      const scStatus = await sidecar.getSidecarStatus(PROJECT.projectId, effA);
      assert.equal(scStatus.implemented, true);
      assert.equal(scStatus.enabled, true);
      const scRep = await listSidecarReports(PROJECT.projectId);
      assert.equal(scRep.implemented, true);
      assert.deepEqual(scRep.reports, []);
    } finally {
      sidecar.dispose();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }

  console.log("contracts tests passed");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
