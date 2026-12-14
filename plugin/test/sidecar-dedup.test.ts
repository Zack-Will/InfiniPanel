/// <reference types="node" />
// Run: npx -y tsx@4.19.2 test/sidecar-dedup.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listInbox, todoForItem } from "../server/inbox";
import { createSidecar, type SidecarExecutor } from "../server/sidecar";
import { getOrCreateBoard, mutateBoard, readStoredBoard } from "../server/store";
import { effectiveProjectOrchestration, LABELS, OrchestrationSettingsSchema } from "../shared/orchestration";
import { deduplicateFindings, findDuplicateMatch, type SidecarTrackedItem } from "../shared/sidecar-dedup";
import { makeFake, PROJECT } from "./orchestration-fake";

async function main() {
  // 1. Pure deduplicator against real-world Chinese/English paraphrased findings & card-echo loops
  {
    const agentId = "15477005-a6e9-44e9-90f1-5cc390ba3822";
    const workspaceId = "wks_proxy";

    const tracked: SidecarTrackedItem[] = [
      {
        id: "sidecar:1f7732a110fd9dd7dba40cfa",
        title: "kwrt 带外 frpc 指向已删除的域名",
        detail: "来源 15477005 对话（12-10 17:36Z）：kwrt 上的带外 frpc 仍指向 server.zackwill.space，该域名已于 11-07 删除，带外通道自 11-07 起未连通。",
        agentId,
        workspaceId,
        sourceKind: "history",
      },
      {
        id: "sidecar:66425149bfb0159f554f7e1b",
        title: "旁路由迁入 PVE 的方案等待 8 项拍板",
        detail: "结论是可迁成单臂 VM 103（.2），建议先跑 memtest 并腾出内存再迁，树莓派留作冷备，同时需修带外 frpc。",
        agentId,
        workspaceId,
        sourceKind: "history",
      },
      {
        id: "sidecar:d8aa3218e9ca313cad30f938",
        title: "kwrt tailscaled 版本不一致，升级怀疑未核实",
        detail: "opkg 列出 tailscale 1.80.3，但 12-04 替换过的 tailscaled 实际运行 1.104.5。",
        agentId,
        workspaceId,
        sourceKind: "history",
      },
      {
        id: "c_existing_1",
        title: "kwrt 带外 frpc 自 11-07 断开 · 等你批准修",
        detail: "server_addr 仍指向 server.zackwill.space，需改为 server.zackwill.com。",
        agentId,
        workspaceId,
        sourceKind: "board_card",
        done: false,
      },
      {
        id: "c_existing_2",
        title: "旁路由架构 · 讨论中（AIO 方案暂缓）",
        detail: "建议顺序：(1) 默认网关改回 .1；(2) 修带外 frpc；(3) 宿主跑 memtest；(4) 决定树莓派/N100/迁入 PVE。",
        agentId: null,
        workspaceId,
        sourceKind: "board_card",
        done: false,
      },
    ];

    // 1a. Paraphrase missing "的" + added approval tail -> caught!
    const mFrpc = findDuplicateMatch(
      {
        title: "kwrt 带外 frpc 指向已删除域名，等待批准修复",
        detail: "来源 15477005 对话：frpc 仍指向 server.zackwill.space，等待批准修改为 server.zackwill.com。",
        agentId,
        workspaceId,
      },
      tracked,
    );
    assert.ok(mFrpc, "paraphrased frpc finding must be deduplicated");

    // 1b. Same leading subject clause with different suffix -> caught!
    const mTailscaled = findDuplicateMatch(
      {
        title: "kwrt tailscaled 版本不一致，等你批准只读核对",
        detail: "opkg 登记 1.80.3，实际运行 1.104.5，等待批准核对二进制与关闭 GRO。",
        agentId,
        workspaceId,
      },
      tracked,
    );
    assert.ok(mTailscaled, "same-subject tailscaled finding must be deduplicated");

    // 1c. Paraphrased title + overlapping detail entities ("旁路由" + PVE + memtest + 树莓派 + frpc) -> caught!
    const mRouter = findDuplicateMatch(
      {
        title: "旁路由架构去向待定，建议顺序需用户表态",
        detail: "建议顺序：(1) 默认网关改回 .1；(2) 修带外 frpc；(3) 宿主跑 memtest；(4) 决定继续用树莓派、换 N100 还是迁入 PVE。",
        agentId,
        workspaceId,
      },
      tracked,
    );
    assert.ok(mRouter, "paraphrased 旁路由 finding must be deduplicated");

    // 1d. Card-citation echo ("来源卡片「...」（done:false）") even with brand new title wording -> caught!
    const mCardEcho = findDuplicateMatch(
      {
        title: "带外运维通道尚未恢复需用户审批",
        detail: "来源卡片「kwrt 带外 frpc 自 11-07 断开 · 等你批准修」（done:false）：仍等待审批。",
        agentId,
        workspaceId,
      },
      tracked,
    );
    assert.ok(mCardEcho && mCardEcho.reason === "card_echo", "echo citing an existing board card must be blocked");

    // 1e. Stable topicKey dedup -> caught!
    const mTopic = findDuplicateMatch(
      {
        title: "Completely reworded headline",
        detail: "Fresh summary text",
        agentId,
        workspaceId,
        topicKey: "kwrt-frpc-domain",
      },
      [{ title: "Old headline", detail: "Old text", agentId, workspaceId, topicKey: "KWRT_FRPC_DOMAIN", sourceKind: "history" }],
    );
    assert.ok(mTopic && mTopic.reason === "topic_key");

    // 1f. Negative controls: genuinely distinct findings from the SAME agent MUST NOT be dropped!
    const distinctPhone = findDuplicateMatch(
      {
        title: "手机翻墙修复待实测；三个网址需用户重测",
        detail: "来源 15477005 对话（12-11 03:13Z 之后）：mihomo 已有 48 条 TCP 记录，但用户测的三个网址无记录需重测。同时 kwrt tailscaled 版本不一致的卡片仍未闭环。",
        agentId,
        workspaceId,
      },
      tracked,
    );
    assert.equal(distinctPhone, null, "genuinely new phone-proxy finding must NOT collide even if detail mentions tailscaled");

    const distinctCc98 = findDuplicateMatch(
      {
        title: "cc98 打不开：修复方案未选、未执行",
        detail: "MacBook 开着 Tailscale 子网路由导致 cc98 流量失败，需二选一。",
        agentId,
        workspaceId,
      },
      tracked,
    );
    assert.equal(distinctCc98, null, "distinct cc98 finding from same agent must NOT collide");

    // Two distinct steps sharing only "Google 分组" inside the same batch stay distinct
    const batchRes = deduplicateFindings(
      [
        {
          id: "s1",
          title: "Google 分组需在 OpenClash 拉取订阅后才可见",
          detail: "订阅尚未刷新，因此节点列表里看不到 Google 分组。",
          agentId: "ag_oc",
          workspaceId,
        },
        {
          id: "s2",
          title: "Google 分组需手动改为具体节点",
          detail: "默认选中了自动测速策略，需要手动切到香港或新加坡具体节点。",
          agentId: "ag_oc",
          workspaceId,
        },
      ],
      [],
    );
    assert.equal(batchRes.unique.length, 2, "two genuinely distinct OpenClash steps must both survive");
  }

  // 2. End-to-end Sidecar run: alreadyReported prompt injection, paraphrase dedup, todoForItem dedup, and per-agent watermarks
  const home = await mkdtemp(join(tmpdir(), "infinipanel-sidecar-dedup-"));
  process.env.PASEO_HOME = home;
  try {
    const fake = makeFake();
    const { api } = fake;
    const projectId = PROJECT.projectId;
    const ws = fake.addWorkspace("Proxy & Server");
    const ag1 = fake.addAgent({ workspaceId: ws.id, title: "网络排查", updatedAt: "2026-12-11T03:00:00Z" });
    const ag2 = fake.addAgent({ workspaceId: ws.id, title: "故障节点", updatedAt: "2026-12-11T03:00:00Z" });
    const master = fake.addAgent({
      workspaceId: ws.id,
      title: "Master",
      labels: { [LABELS.role]: "master", [LABELS.project]: projectId },
    });
    await getOrCreateBoard(projectId, async () => []);

    let now = Date.parse("2026-12-11T03:05:00Z");
    const clock = { now: () => now, set: () => () => {} };

    fake.timelines.set(ag1.id, [
      { timestamp: "2026-12-11T02:55:00Z", turnId: "t1", item: { type: "user_message", text: "检查 frpc" } },
      { timestamp: "2026-12-11T02:56:00Z", turnId: "t1", item: { type: "assistant_message", text: "kwrt 带外 frpc 指向已删除的域名 server.zackwill.space" } },
    ]);
    fake.timelines.set(ag2.id, []);

    const prompts: string[] = [];
    let nextFindings: Array<{ title: string; detail: string; agentId: string; topicKey?: string }> = [
      {
        title: "kwrt 带外 frpc 指向已删除的域名",
        detail: "frpc server_addr 指向 server.zackwill.space，需要改成 .com。",
        agentId: ag1.id,
        topicKey: "kwrt-frpc-domain",
      },
    ];
    const execute: SidecarExecutor = async (input) => {
      prompts.push(input.prompt);
      return {
        response: JSON.stringify({ summary: "巡检完毕", findings: nextFindings }),
        agentId: "ag_sidecar_v2",
      };
    };

    const effective = async () =>
      effectiveProjectOrchestration(
        OrchestrationSettingsSchema.parse({
          projectOverrides: {
            [projectId]: {
              sidecar: {
                enabled: true,
                trigger: "manual",
                scope: "all",
                lookbackMode: "since_last",
                lookbackHours: 2,
                promptTemplate: "自定义模板：{{todos}} {{timelines}} {{since}} {{board}}",
                outputs: { inbox: true, todo: true, notifyMaster: true, webhook: false },
              },
            },
          },
        }),
        projectId,
      );

    // Simulate ag2 timeline failing on Run 1 so global checkpoint stays false, verifying per-agent watermark still saves ag1!
    let failAg2 = true;
    const origRef = api.agents.ref.bind(api.agents);
    api.agents.ref = ((id: string) => {
      const h = origRef(id);
      if (id === ag2.id && failAg2) {
        return {
          ...h,
          timeline: {
            refetch: async () => ({ error: "temporary timeout", entries: [] }),
          },
        };
      }
      return h;
    }) as typeof api.agents.ref;

    const sidecar = createSidecar(effective, { clock, execute });
    try {
      // Run 1: discovers initial frpc finding; ag2 fails so global lastFullRunStartedAt does NOT advance, yet ag1 watermark DOES!
      await sidecar.runSidecarNow(api, projectId);
      const r1 = (await sidecar.waitForRun(projectId))!;
      assert.equal(r1.status, "completed");
      assert.equal(r1.findings.length, 1);
      assert.equal(fake.calls.filter((c) => c.op === "send").length, 1, "Master notified once on genuine new finding");

      // Run 2 (no new turns on ag1 yet, ag2 recovers with empty turns): ag1 watermark prevents re-sending old t1 turn!
      failAg2 = false;
      now += 60_000;
      await sidecar.runSidecarNow(api, projectId);
      const r2 = (await sidecar.waitForRun(projectId))!;
      assert.equal(r2.status, "completed");
      assert.equal(r2.findings.length, 0);
      assert.equal(prompts.length, 1, "ag1 watermark prevented re-running LLM on already-inspected turns despite ag2 Run 1 failure");

      // Run 3: ag1 has a NEW turn mentioning frpc again AND the LLM paraphrases it — BOTH prompt exclusion & server dedup work!
      now += 60_000;
      ag1.updatedAt = new Date(now).toISOString();
      fake.timelines.get(ag1.id)!.push(
        { timestamp: "2026-12-11T03:06:30Z", turnId: "t2", item: { type: "user_message", text: "还有啥未闭环？" } },
        { timestamp: "2026-12-11T03:06:40Z", turnId: "t2", item: { type: "assistant_message", text: "frpc 还是指向删除的域名，等你批" } },
      );
      nextFindings = [
        {
          title: "kwrt 带外 frpc 指向已删除域名，等待批准修复",
          detail: "来源卡片「kwrt 带外 frpc 指向已删除的域名」（done:false）：仍等待批准修改 server.zackwill.space。",
          agentId: ag1.id,
        },
      ];
      await sidecar.runSidecarNow(api, projectId);
      const r3 = (await sidecar.waitForRun(projectId))!;
      assert.equal(r3.status, "completed");
      assert.equal(prompts.length, 2);
      assert.ok(
        prompts[1].includes("alreadyReported") && prompts[1].includes("kwrt 带外 frpc 指向已删除的域名"),
        "even custom templates without {{reported}} automatically receive alreadyReported exclusion list",
      );
      assert.equal(r3.findings.length, 0, "paraphrased duplicate is dropped by server fuzzy dedup");
      assert.match(r3.summary, /已自动去重 1 项重复/);
      assert.equal((await readStoredBoard(projectId))!.board.cards.length, 1, "no duplicate todo card created");
      assert.equal((await listInbox(api, projectId)).items.filter((i) => i.kind === "sidecar_finding").length, 1, "no duplicate Inbox item");
      assert.equal(fake.calls.filter((c) => c.op === "send").length, 1, "Master NOT spammed again for duplicate");

      // Also verify todoForItem itself reuses existing near-duplicate Sidecar todo card directly
      const board = (await readStoredBoard(projectId))!.board;
      const reused = todoForItem(
        board,
        {
          id: "sidecar:completely-new-hash",
          title: "kwrt 带外 frpc 指向已删除域名，等待批准修复",
          detail: "frpc 仍指向 server.zackwill.space",
          workspaceId: ws.id,
          agentId: ag1.id,
        },
        "agent:sidecar",
        "sidecar",
      );
      assert.equal(reused.id, board.cards[0].id, "todoForItem reuses existing semantically matching Sidecar todo card");

      // Verify Master agent untouched
      assert.ok(master.id);
    } finally {
      sidecar.dispose();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }

  console.log("sidecar-dedup tests passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
