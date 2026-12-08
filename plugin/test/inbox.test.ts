/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listInbox, markInboxRead, publishInboxItems, runInboxAction } from "../server/inbox";
import { getOrCreateBoard, mutateBoard, pluginDataDir, readStoredBoard } from "../server/store";
import { InboxItemSchema } from "../shared/contracts";
import { LABELS } from "../shared/orchestration";
import { makeFake, PROJECT } from "./orchestration-fake";

async function main() {
  const projectId = PROJECT.projectId;
  const fake = makeFake();
  const { api } = fake;
  const home = await mkdtemp(join(tmpdir(), "infinipanel-inbox-"));
  process.env.PASEO_HOME = home;
  try {
    const workspace = fake.addWorkspace("Inbox");
    const waiting = fake.addAgent({ workspaceId: workspace.id, pendingPermissions: [{ id: "permission-a" }] });
    fake.addAgent({ workspaceId: workspace.id, status: "error", requiresAttention: true, attentionReason: "error" });
    const source = fake.addAgent({ workspaceId: workspace.id, requiresAttention: true, attentionReason: "finished" });
    await getOrCreateBoard(projectId, async () => []);
    await mutateBoard(projectId, "agent:example", "折叠", (board) => ({ ...board, collapseDone: true }));
    const finding = InboxItemSchema.parse({
      id: "sidecar:f1", kind: "sidecar_finding", title: "待核对", detail: "检查结果", read: false,
      createdAt: "2026-11-08T00:00:00Z", workspaceId: workspace.id, agentId: source.id,
      actions: ["open_agent", "locate", "convert_to_todo", "send_to_master", "dismiss"],
    });
    const summary = InboxItemSchema.parse({
      ...finding, id: "summary", kind: "master_summary", title: "汇总", actions: ["dismiss"],
    });
    await Promise.all([publishInboxItems(projectId, [finding]), publishInboxItems(projectId, [summary])]);
    const inbox = await listInbox(api, projectId);
    assert.equal(inbox.unreadCount, 6);
    assert.deepEqual(new Set(inbox.items.map((item) => item.kind)), new Set([
      "permission_required", "agent_error", "agent_finished", "sidecar_finding", "board_change", "master_summary",
    ]));
    const permission = inbox.items.find((item) => item.kind === "permission_required")!;
    const boardChange = inbox.items.find((item) => item.kind === "board_change")!;
    assert.equal((await runInboxAction(api, projectId, finding.id, "send_to_master")).ok, false);
    assert.equal((await runInboxAction(api, projectId, permission.id, "convert_to_todo")).ok, false);
    assert.equal((await runInboxAction(api, projectId, boardChange.id, "revert")).ok, true);
    assert.equal((await runInboxAction(api, projectId, boardChange.id, "revert")).ok, false);
    assert.equal((await readStoredBoard(projectId))!.board.collapseDone, false);

    const master = fake.addAgent({ workspaceId: workspace.id, labels: { [LABELS.role]: "master", [LABELS.project]: projectId } });
    assert.equal((await runInboxAction(api, projectId, finding.id, "send_to_master")).ok, true);
    assert.match(JSON.stringify(fake.calls.find((call) => call.op === "send")), new RegExp(master.id));
    const [first, second] = await Promise.all([
      runInboxAction(api, projectId, finding.id, "convert_to_todo"),
      runInboxAction(api, projectId, finding.id, "convert_to_todo"),
    ]);
    assert.ok(first.createdCardId);
    assert.equal(first.createdCardId, second.createdCardId);
    assert.equal((await readStoredBoard(projectId))!.board.cards.length, 1);
    await Promise.all([
      markInboxRead(api, projectId, [permission.id]), runInboxAction(api, projectId, summary.id, "dismiss"),
    ]);
    await publishInboxItems(projectId, [finding, summary]);
    const final = await listInbox(api, projectId);
    assert.equal(final.items.find((i) => i.id === finding.id)?.cardId, first.createdCardId);
    assert.equal(final.items.find((i) => i.id === finding.id)?.read, true);
    assert.equal(final.items.find((i) => i.id === summary.id), undefined);
    assert.equal(final.items.find((i) => i.id === permission.id)?.read, true);
    assert.equal((await listInbox(api, projectId, false)).unreadCount, 2);
    assert.equal((await markInboxRead(api, projectId, "all")).unreadCount, 0);
    waiting.pendingPermissions = [{ id: "permission-b" }];
    const newPermission = (await listInbox(api, projectId, false)).items.find((item) => item.kind === "permission_required");
    assert.ok(newPermission && newPermission.id !== permission.id);
    assert.equal((await listInbox(api, "prj_other")).items.length, 0);

    // Load the persisted inbox in a fresh process with independent module state.
    const raw = execFileSync(process.execPath, [...process.execArgv, "-e", `
      const { listInbox } = require("./server/inbox.ts");
      const { makeFake } = require("./test/orchestration-fake.ts");
      listInbox(makeFake().api, ${JSON.stringify(projectId)}).then((value) => console.log(JSON.stringify(value)));
    `], { encoding: "utf8", cwd: process.cwd() });
    const restarted = JSON.parse(raw);
    assert.equal(restarted.items.find((i: { id: string }) => i.id === finding.id)?.read, true);
    assert.equal(restarted.items.some((i: { id: string }) => i.id === summary.id), false);
    assert.equal(restarted.unreadCount, 0);

    await publishInboxItems(projectId, Array.from({ length: 305 }, (_, i) => ({
      ...summary, id: `bounded-${i}`, createdAt: new Date(Date.UTC(2026, 11, 8, 0, 0, i)).toISOString(),
    })));
    const state = JSON.parse(await readFile(join(pluginDataDir(), "inbox", `${projectId}.json`), "utf8"));
    assert.equal(state.items.length, 300);
    assert.ok(state.read.includes(permission.id));
    assert.ok(state.dismissed.includes(summary.id));
    assert.deepEqual(await readdir(join(pluginDataDir(), "inbox")), [`${projectId}.json`]);
    await assert.rejects(async () => listInbox(api, "../invalid"), /Invalid project id/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  console.log("inbox tests passed");
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
