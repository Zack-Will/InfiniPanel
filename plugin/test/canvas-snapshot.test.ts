/// <reference types="node" />
// Run: npx -y tsx@4.19.2 test/canvas-snapshot.test.ts
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { captureCanvasSnapshot, getSnapshotJob, submitSnapshotJob } from "../server/canvas-snapshot";
import { subscribeProjectEvents } from "../server/events";
import { analyzeCanvasLayout, renderCanvasSvg } from "../shared/canvas-render";
import { computeLayout } from "../shared/layout";
import { emptyBoard, type AgentView, type Board, type Card, type Snapshot, type WorkspaceView } from "../shared/model";

const VALID_PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(96, 0x2a),
]);

function makeFixture(): { board: Board; snapshot: Snapshot } {
  const ws = (id: string, name: string, status: WorkspaceView["status"]): WorkspaceView => ({
    id,
    name,
    status,
    kind: "local_checkout",
    directory: `/repo/${id}`,
    archived: false,
    createdAt: "2026-12-01T00:00:00Z",
    lastActivityAt: "2026-12-08T10:00:00Z",
    diffStat: { additions: 42, deletions: 8 },
  });
  const ag = (id: string, workspaceId: string, title: string, parentId: string | null = null, status: AgentView["status"] = "running"): AgentView => ({
    id,
    workspaceId,
    parentId,
    title,
    provider: "claude",
    model: "claude-opus-5-5",
    thinking: "medium",
    modeId: null,
    status,
    requiresAttention: false,
    attentionReason: null,
    pendingPermissions: 0,
    archivedAt: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-08T10:00:00Z",
    lastUserMessageAt: null,
    turnStartedAt: null,
    contextUsed: null,
    contextMax: null,
    role: null,
    dispatchedBy: null,
  });

  const snapshot: Snapshot = {
    project: { id: "prj_snap", name: "InfiniPanel Demo", rootPath: "/repo", kind: "git" },
    workspaces: [ws("w1", "基础设施运维", "running"), ws("w2", "前端交互优化", "done")],
    agents: [
      ag("a1", "w1", "[监控] Komari 面板部署", null, "running"),
      ag("a2", "w1", "排查告警规则", "a1", "idle"),
      ag("a3", "w2", "支持画布截图与分享", null, "idle"),
    ],
    boardRevision: 12,
    fetchedAt: "2026-12-08T12:00:00Z",
  };

  const cards: Card[] = [
    {
      id: "c_note_1",
      kind: "note",
      title: "分组索引 · 基础设施",
      text: "# 重点\n- 确认 OpenClash 订阅更新\n- 秘密口令 SECRET_TOKEN_123",
      url: null,
      done: false,
      workspaceId: "w1",
      agentId: "a1",
      pos: { x: 0, y: 0 },
      color: "blue",
      createdBy: "agent:master",
      source: "master",
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    },
    {
      id: "c_todo_1",
      kind: "todo",
      title: "检查证书续期",
      text: "确认 acme.sh 自动续期日志",
      url: null,
      done: false,
      workspaceId: "w1",
      agentId: null,
      pos: { x: 0, y: 130 },
      color: "amber",
      createdBy: "agent:sidecar",
      source: "sidecar",
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    },
    // Deliberately overlapping free card with another free card to test overlap diagnostics
    {
      id: "c_free_a",
      kind: "note",
      title: "自由便签 A",
      text: "全局架构草稿",
      url: null,
      done: false,
      workspaceId: null,
      agentId: null,
      pos: { x: 20, y: 340 },
      color: "green",
      createdBy: "user",
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    },
    {
      id: "c_free_b",
      kind: "todo",
      title: "自由待办 B",
      text: "故意与 A 重叠用于测试检测",
      url: null,
      done: true,
      workspaceId: null,
      agentId: null,
      pos: { x: 80, y: 370 },
      color: "rose",
      createdBy: "user",
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    },
    // Outlier card sitting far away from main cluster
    {
      id: "c_outlier",
      kind: "note",
      title: "离群卡片",
      text: "距离主区域很远",
      url: null,
      done: false,
      workspaceId: null,
      agentId: null,
      pos: { x: 4200, y: 3600 },
      color: "purple",
      createdBy: "user",
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    },
  ];

  const board: Board = {
    ...emptyBoard("prj_snap", []),
    cards,
    regions: {
      w1: { pos: null, collapsed: false, locked: true },
    },
    sections: [
      { id: "sec_ops", title: "核心运维", color: "blue", workspaceIds: ["w1"], collapsed: false, locked: false, pos: null },
    ],
  };

  return { board, snapshot };
}

async function main() {
  const { board, snapshot } = makeFixture();
  const layout = computeLayout(board, snapshot);

  // 1. Spatial analysis: Set-of-Mark legend, overlaps, and outliers
  const analysis = analyzeCanvasLayout(layout, board, snapshot);
  assert.ok(analysis.legend.CTRL, "CTRL mark exists");
  assert.ok(analysis.legend.S1 && analysis.legend.S1.id === "sec_ops", "S1 maps to sec_ops");
  assert.ok(analysis.legend.W1 && analysis.legend.W2, "W1 and W2 assigned");
  assert.equal(analysis.diagnostics.sectionCount, 1);
  assert.equal(analysis.diagnostics.workspaceCount, 2);
  assert.equal(analysis.diagnostics.lockedCount, 1);
  assert.ok(
    analysis.diagnostics.overlaps.some(
      (ov) =>
        (ov.aId === "c_free_a" && ov.bId === "c_free_b") || (ov.aId === "c_free_b" && ov.bId === "c_free_a"),
    ),
    "overlapping free cards must be reported in diagnostics.overlaps",
  );
  assert.ok(
    analysis.diagnostics.outliers.some((o) => o.id === "c_outlier"),
    "far-away free card must be reported in diagnostics.outliers",
  );

  // 2. SVG rendering scopes, Set-of-Mark overlays, redaction, and error handling
  const overview = renderCanvasSvg(layout, board, snapshot, { scope: "overview", annotate: true, detail: "standard" });
  assert.ok(overview.svg.startsWith("<svg "));
  assert.ok(overview.svg.includes("W1"));
  assert.ok(overview.svg.includes("S1"));
  assert.ok(overview.svg.includes("OVERLAP"));
  assert.ok(overview.svg.includes("x/y"), "annotated SVG includes coordinate rulers");
  assert.ok(overview.width <= 1600 && overview.height <= 1600);

  const cleanShare = renderCanvasSvg(layout, board, snapshot, {
    scope: "workspace",
    workspaceId: "w1",
    annotate: false,
    theme: "light",
    redact: true,
    footerLabel: "InfiniPanel · Demo",
  });
  assert.ok(!cleanShare.svg.includes("SECRET_TOKEN_123"), "redact=true must strip sensitive note body from SVG");
  assert.ok(!cleanShare.svg.includes("OVERLAP"), "annotate=false must omit AI overlap markers");
  assert.ok(cleanShare.svg.includes("InfiniPanel · Demo"));

  const secView = renderCanvasSvg(layout, board, snapshot, { scope: "section", sectionId: "sec_ops", annotate: true });
  assert.equal(secView.scopeLabel, "核心运维");
  assert.ok(secView.legend.S1);

  assert.throws(
    () => renderCanvasSvg(layout, board, snapshot, { scope: "section", sectionId: "missing" }),
    /找不到分区/,
  );
  assert.throws(
    () => renderCanvasSvg(layout, board, snapshot, { scope: "workspace", workspaceId: "missing" }),
    /找不到工作区/,
  );

  // 3. Server captureCanvasSnapshot: diagnostics-only, Tier 1 client bridge, and Tier 2 headless fallback
  const snapDir = await mkdtemp(join(tmpdir(), "infinipanel-snap-test-"));
  const prevDir = process.env.INFINIPANEL_SNAPSHOT_DIR;
  process.env.INFINIPANEL_SNAPSHOT_DIR = snapDir;
  try {
    // 3a. Diagnostics-only mode (render: false)
    const diagOnly = await captureCanvasSnapshot({ projectId: "prj_snap", board, snapshot, revision: 12 }, { render: false });
    assert.equal(diagOnly.rasterizer, "skipped");
    assert.equal(diagOnly.imagePath, null);
    assert.equal(diagOnly.pngPath, null);
    assert.ok(diagOnly.diagnostics.overlaps.length >= 1);

    // 3b. Tier 1 Live Client WYSIWYG DOM Bridge
    const unsubDom = subscribeProjectEvents("prj_snap", (event) => {
      if (event.kind === "snapshot_request" && event.requestId) {
        const job = getSnapshotJob(event.requestId);
        assert.equal(job.found, true);
        assert.ok(job.dom && job.dom.scope === "workspace" && job.dom.annotate === true);
        assert.ok(job.svg && job.svg.includes("<svg"));
        assert.equal(submitSnapshotJob(event.requestId, VALID_PNG_BYTES.toString("base64"), "client_dom"), true);
      }
    });
    try {
      const viaClientDom = await captureCanvasSnapshot(
        { projectId: "prj_snap", board, snapshot, revision: 12 },
        { scope: "workspace", workspaceId: "w1", annotate: true },
      );
      assert.equal(viaClientDom.captureMode, "live_ui_dom");
      assert.equal(viaClientDom.rasterizer, "client-dom");
      assert.ok(viaClientDom.pngPath && viaClientDom.imagePath === viaClientDom.pngPath);
      const savedBytes = await readFile(viaClientDom.pngPath);
      assert.ok(savedBytes.equals(VALID_PNG_BYTES));
    } finally {
      unsubDom();
    }

    // 3b2. Tier 1b Client SVG fallback (e.g., when board is in Outline view)
    const unsubSvg = subscribeProjectEvents("prj_snap", (event) => {
      if (event.kind === "snapshot_request" && event.requestId) {
        assert.equal(submitSnapshotJob(event.requestId, VALID_PNG_BYTES.toString("base64"), "client_svg"), true);
      }
    });
    try {
      const viaClientSvg = await captureCanvasSnapshot(
        { projectId: "prj_snap", board, snapshot, revision: 12 },
        { scope: "overview", annotate: true },
      );
      assert.equal(viaClientSvg.captureMode, "client_vector");
      assert.equal(viaClientSvg.rasterizer, "client-svg");
    } finally {
      unsubSvg();
    }

    // 3c. Tier 2 Headless server fallback (no client subscribed)
    const headless = await captureCanvasSnapshot(
      { projectId: "prj_snap", board, snapshot, revision: 12 },
      { scope: "workspace", workspaceId: "w1", annotate: true, detail: "standard" },
    );
    assert.ok(headless.svgPath);
    assert.ok(headless.imagePath);
    if (headless.pngPath) {
      assert.equal(headless.captureMode, "headless_vector");
      assert.notEqual(headless.rasterizer, "client-dom");
      assert.notEqual(headless.rasterizer, "client-svg");
      assert.notEqual(headless.rasterizer, "svg_only");
      const pngBytes = await readFile(headless.pngPath);
      assert.ok(pngBytes.length > 1000, "headless PNG should contain rendered canvas pixels");
      assert.equal(pngBytes[0], 0x89);
      assert.equal(pngBytes[1], 0x50);
    }
    console.log(`canvas-snapshot tests passed (headless rasterizer: ${headless.rasterizer})`);
  } finally {
    if (prevDir === undefined) delete process.env.INFINIPANEL_SNAPSHOT_DIR;
    else process.env.INFINIPANEL_SNAPSHOT_DIR = prevDir;
    await rm(snapDir, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
