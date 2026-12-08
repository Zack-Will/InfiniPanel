import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "infinipanel-store-"));
process.env.PASEO_HOME = home;

async function main() {
  const store = await import("../server/store");
  // v1 → v2 migration keeps pins as region positions and the control zone pin.
  mkdirSync(join(home, "plugin-data", "infinipanel", "boards"), { recursive: true });
  writeFileSync(join(home, "plugin-data", "infinipanel", "boards", "prj_v1.json"), JSON.stringify({ revision: 3, board: {
    version: 1, projectId: "prj_v1", createdAt: "2026-11-06T00:00:00Z", baseline: ["a"], imported: ["a"], sections: [{ id: "s", title: "t", collapsed: false, members: ["a"] }],
    pins: { "ws:a": { x: 10, y: 20 }, ctrl: { x: 1, y: 2 } }, collapseDone: true, showArchived: false, importOffered: true } }));
  const migrated = (await store.readStoredBoard("prj_v1"))!;
  assert.equal(migrated.board.version, 2);
  assert.deepEqual(migrated.board.regions.a, { pos: { x: 10, y: 20 }, collapsed: false });
  assert.deepEqual(migrated.board.ctrlPos, { x: 1, y: 2 });
  assert.equal(migrated.revision, 3);

  // Saves bump revision, log labelled changes, detect conflicts; revert restores content.
  const created = await store.getOrCreateBoard("prj_x", async () => ["w1"]);
  assert.equal(created.revision, 1);
  const s1 = await store.saveBoard("prj_x", 1, { ...created.board, showArchived: true }, "显示归档");
  assert.equal(s1.status, "saved");
  assert.equal(s1.stored.revision, 2);
  assert.equal(s1.stored.board.log.at(-1)!.label, "显示归档");
  const conflict = await store.saveBoard("prj_x", 1, created.board, null);
  assert.equal(conflict.status, "conflict");
  const s2 = await store.mutateBoard("prj_x", "agent:m1", "添加便签", (b) => ({ ...b, collapseDone: true }));
  assert.equal(s2.revision, 3);
  assert.equal(s2.board.log.at(-1)!.actor, "agent:m1");
  const reverted = await store.revertBoard("prj_x", s2.board.log.at(-1)!.id);
  assert.equal(reverted.board.collapseDone, false);
  assert.equal(reverted.board.showArchived, true, "revert only undoes that change");
  assert.ok(reverted.board.log.at(-1)!.label.startsWith("撤销"));
  // concurrent writers are serialized
  await Promise.all([1, 2, 3].map((i) => store.mutateBoard("prj_x", "agent:m1", `m${i}`, (b) => ({ ...b, imported: [...b.imported, `w${i}`] }))));
  const final = (await store.readStoredBoard("prj_x"))!;
  assert.deepEqual(final.board.imported.sort(), ["w1", "w2", "w3"]);
  // prefs
  await store.updatePrefs({ lastProjectId: "prj_x" });
  const prefs = await store.updatePrefs({ view: { projectId: "prj_x", view: { x: 1, y: 2, scale: 0.8 } } });
  assert.equal(prefs.lastProjectId, "prj_x");
  assert.equal(prefs.views.prj_x.scale, 0.8);

  // Path-based directory project IDs (e.g. `/home/zack`) store safely under hashed flat keys
  const pathId = "/home/zack";
  assert.equal(await store.hasStoredBoard(pathId), false);
  const pathBoard = await store.getOrCreateBoard(pathId, async () => ["w_home"]);
  assert.equal(pathBoard.board.projectId, pathId);
  assert.equal(await store.hasStoredBoard(pathId), true);
  assert.match(store.projectStorageKey(pathId), /^p_[0-9a-f]{32}$/);
  const pathMutated = await store.mutateBoard(pathId, "user", "编辑目录项目", (b) => ({ ...b, showArchived: true }));
  const pathReverted = await store.revertBoard(pathId, pathMutated.board.log.at(-1)!.id);
  assert.equal(pathReverted.board.showArchived, false);
  const allIds = await store.listBoardProjectIds();
  assert.ok(allIds.includes(pathId), "listBoardProjectIds returns real projectId for hashed board files");
  assert.ok(allIds.includes("prj_x"));
  await assert.rejects(() => store.getOrCreateBoard("", async () => []), /Invalid project id/);
  console.log("store tests passed");
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
