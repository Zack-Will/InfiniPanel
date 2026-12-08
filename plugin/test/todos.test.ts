import assert from "node:assert/strict";
import { emptyBoard, type Board, type Card, type Snapshot, type WorkspaceView } from "../shared/model";
import { collectTodos, filterTodoGroups } from "../shared/todos";

const ws = (id: string, name: string, status: WorkspaceView["status"], archived = false): WorkspaceView => ({
  id,
  name,
  status,
  kind: archived ? "archived" : "local_checkout",
  directory: "/p",
  archived,
  createdAt: null,
  lastActivityAt: "2026-12-08T10:00:00Z",
});

const card = (id: string, kind: Card["kind"], extra: Partial<Card>): Card => ({
  id,
  kind,
  title: null,
  text: "",
  url: null,
  filePath: null,
  color: null,
  done: false,
  workspaceId: null,
  agentId: null,
  pos: { x: 0, y: 0 },
  createdBy: "user",
  createdAt: "2026-12-08T09:00:00Z",
  updatedAt: "2026-12-08T10:00:00Z",
  ...extra,
});

const snapshot: Snapshot = {
  project: { id: "prj", name: "Demo", rootPath: "/p", kind: "git" },
  workspaces: [
    ws("ws_api", "Backend API", "running"),
    ws("ws_ui", "Frontend UI", "attention"),
    ws("ws_old", "Archived Exp", "done", true),
  ],
  agents: [],
  boardRevision: 1,
  fetchedAt: "",
};

const board: Board = {
  ...emptyBoard("prj", []),
  cards: [
    card("t1", "todo", { workspaceId: "ws_api", text: "补充 RPC 鉴权单测", done: false, createdBy: "agent:master" }),
    card("t2", "todo", { workspaceId: "ws_api", text: "整理迁移脚本", done: true }),
    card("n1", "note", {
      workspaceId: "ws_api",
      title: "发布清单",
      text: "## 检查项\n- [ ] 跑通全量测试\n  - [x] 验证 typecheck\n- 普通说明（不是待办）",
    }),
    card("n_plain", "note", { workspaceId: "ws_ui", title: "纯笔记", text: "没有任务列表的普通便签" }),
    card("t_free", "todo", { workspaceId: null, title: "全局事项", text: "写 CHANGELOG", done: false }),
    card("n_free", "note", {
      workspaceId: null,
      text: "# 架构备忘\n- [ ] 画流程图\n- [x] 确认协议",
    }),
    card("t_arch", "todo", { workspaceId: "ws_old", text: "历史遗留", done: false }),
  ],
};

const summary = collectTodos(board, snapshot);
assert.equal(summary.cardTotal, 4);
assert.equal(summary.cardPending, 3);
assert.equal(summary.noteTaskTotal, 4);
assert.equal(summary.noteTaskPending, 2);
assert.equal(summary.total, 8);
assert.equal(summary.done, 3);
assert.equal(summary.pending, 5);

// Groups: live workspace first, free canvas next, archived last; plain note without tasks excluded
assert.deepEqual(
  summary.groups.map((g) => g.key),
  ["ws_api", "__free", "ws_old"],
);

const apiGroup = summary.groups[0];
assert.equal(apiGroup.label, "Backend API");
assert.equal(apiGroup.todoCards.length, 2);
assert.equal(apiGroup.todoCards[0].cardId, "t1", "pending card sorted before done card");
assert.equal(apiGroup.todoCards[0].sourceLabel, "Master");
assert.equal(apiGroup.noteGroups.length, 1);
assert.equal(apiGroup.noteGroups[0].noteTitle, "发布清单");
assert.equal(apiGroup.noteGroups[0].doneCount, 1);
assert.equal(apiGroup.noteGroups[0].totalCount, 2);
assert.deepEqual(
  apiGroup.noteGroups[0].tasks.map((t) => ({ lineIndex: t.lineIndex, done: t.done, indent: t.indent, text: t.text })),
  [
    { lineIndex: 1, done: false, indent: 0, text: "跑通全量测试" },
    { lineIndex: 2, done: true, indent: 1, text: "验证 typecheck" },
  ],
);

const freeGroup = summary.groups[1];
assert.equal(freeGroup.label, "自由画布");
assert.equal(freeGroup.noteGroups[0].noteTitle, "架构备忘", "derives title from Markdown heading");

// Filtering: pending only
const pendingOnly = filterTodoGroups(summary.groups, "pending", "all");
assert.equal(pendingOnly.reduce((s, g) => s + g.totalCount, 0), 5);
assert.equal(pendingOnly[0].todoCards.length, 1);
assert.equal(pendingOnly[0].noteGroups[0].tasks.length, 1);

// Filtering: note tasks only
const notesOnly = filterTodoGroups(summary.groups, "all", "note");
assert.deepEqual(
  notesOnly.map((g) => g.key),
  ["ws_api", "__free"],
);
assert.equal(notesOnly.every((g) => g.todoCards.length === 0), true);

// Filtering: done standalone cards only
const doneCardsOnly = filterTodoGroups(summary.groups, "done", "card");
assert.deepEqual(
  doneCardsOnly.map((g) => g.key),
  ["ws_api"],
);
assert.equal(doneCardsOnly[0].todoCards[0].cardId, "t2");

console.log("todos tests passed");
