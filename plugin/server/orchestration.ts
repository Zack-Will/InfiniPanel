/// <reference types="node" />
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import {
  boardEventsSub,
  capabilitiesRpc,
  inboxActionRpc,
  inboxListRpc,
  inboxMarkReadRpc,
  masterDispatchRpc,
  masterOrganizeRpc,
  permissionRespondRpc,
  sidecarReportsRpc,
  sidecarRunNowRpc,
  sidecarStatusRpc,
  snapshotJobGetRpc,
  snapshotJobSubmitRpc,
} from "../shared/contracts";
import {
  effectiveMasterLevel,
  effectiveProjectOrchestration,
  LABELS,
  masterStartRpc,
  masterStatusRpc,
  orchestrationSettings,
  OrchestrationSettingsSchema,
  type EffectiveProjectOrchestration,
  type Level,
} from "../shared/orchestration";
import { createWorkspaceRegion } from "./actions";
import { disposeSnapshotJobs, getSnapshotJob, submitSnapshotJob } from "./canvas-snapshot";
import { consumeRecentInternalTrigger, emitPacketEvent, emitProjectEvent, markRecentInternalTrigger, subscribeProjectEvents } from "./events";
import { listInbox, markInboxRead, publishInboxItems, runInboxAction } from "./inbox";
import { defaultMasterModel, findLiveMaster, masterStatus, startMaster } from "./master";
import { defaultMasterCallbackRelay, resolveDispatchNotify } from "./master-callback";
import { createSidecar, listSidecarReports } from "./sidecar";
import { buildSnapshot, listWorkspaces } from "./snapshot";
import { listBoardProjectIds, readStoredBoard, serialized } from "./store";
import { injectCanvasTools } from "./tools";
import { clip, isOnCanvas } from "./tools/scope";

export { orchestrationSettings };

/** Invalid settings fall back to read-only rather than the default, so a broken file never widens access. */
export function levelReader(settings: PluginSettings<typeof OrchestrationSettingsSchema> | null) {
  return async (projectId: string): Promise<Level> => {
    if (!settings) return effectiveMasterLevel(null, projectId);
    const state = await settings.read();
    if (state.status !== "ready") return "L0";
    return effectiveMasterLevel(state.values, projectId);
  };
}

function projectOrchestrationReader(settings: PluginSettings<typeof OrchestrationSettingsSchema> | null) {
  return async (projectId: string): Promise<EffectiveProjectOrchestration> => {
    if (!settings) return effectiveProjectOrchestration(null, projectId);
    const state = await settings.read();
    if (state.status !== "ready") {
      const defaults = effectiveProjectOrchestration(null, projectId);
      return {
        ...defaults, masterLevel: "L0",
        roles: { ...defaults.roles, mainCanEditRegionCards: false, subCanEditRegionCards: false },
      };
    }
    return effectiveProjectOrchestration(state.values, projectId);
  };
}

const ORGANIZE_PROMPTS: Record<"tidy_topics" | "collapse_done" | "summarize", string> = {
  tidy_topics: "请先调用 canvas_read 与 canvas_snapshot(scope='overview') 查看全局状态与实际排版画面，然后按主题整理画布：复用已有主题分区，使用 canvas_section_create 新建缺失的主题，用 canvas_section_update 调整成员和收起状态，消除任何重叠或离群元素。仅在确认多余且权限允许时用 canvas_section_remove 解散分区。收起已完成的工作区，整理后再次用 canvas_snapshot 复检并汇报整理清单。",
  collapse_done: "请调用 canvas_read 检查所有已完成且无遗漏待办的工作区框，用 canvas_region_update 将它们收起，保持画布清爽。",
  summarize: "请调用 canvas_read(detail='cards') 梳理当前项目的进展、阻塞点与下一步重点，在控制区下方创建或更新一张简短的全局汇总便签。",
};

export interface RealignPromptInput {
  masterPrompt: string;
  activeWorkspaces: Array<{ id: string; name: string; status: string; agentCount: number; sectioned: boolean }>;
  maxActiveWorkspaces: number;
  runningDispatchedAgents: number;
  maxConcurrentDispatchedAgents: number;
  masterCallbackMode: string;
  defaultDispatchModeId: string;
  defaultDispatchThinking: string;
  instruction?: string;
}

/** Build a live architecture-realignment & playbook-sync prompt for an already-running Master session. */
export function buildRealignPrompt(input: RealignPromptInput): string {
  const wsCount = input.activeWorkspaces.length;
  const wsCapText = input.maxActiveWorkspaces > 0 ? `${wsCount} / ${input.maxActiveWorkspaces}` : `${wsCount}（不限）`;
  const overCap = input.maxActiveWorkspaces > 0 && wsCount > input.maxActiveWorkspaces;
  const singleAgentWs = input.activeWorkspaces.filter((w) => w.agentCount <= 1);
  const unsectionedWs = input.activeWorkspaces.filter((w) => !w.sectioned);
  const concCapText =
    input.maxConcurrentDispatchedAgents > 0
      ? `${input.runningDispatchedAgents} / ${input.maxConcurrentDispatchedAgents}`
      : `${input.runningDispatchedAgents}（不限）`;
  const modeHint = input.defaultDispatchModeId ? `modeId=${input.defaultDispatchModeId}` : "跟随提供方默认";
  const thinkingHint = input.defaultDispatchThinking ? `thinking=${input.defaultDispatchThinking}` : "跟随模型默认";

  const lines: string[] = [
    "[InfiniPanel 架构规范同步与画布纠偏指令]",
    "",
    "请立即采用以下最新项目 Master 规范，覆盖你早期系统提示词与历史对话中任何冲突的旧习惯（例如「每个 Main 单独新建工作区」的旧规则已作废）：",
    "",
    "--- 最新 Master 规范 ---",
    input.masterPrompt.trim(),
    "--- 规范结束 ---",
    "",
    "当前画布实时状态与配额诊断：",
    `- 活跃工作区：${wsCapText}${overCap ? "（已超上限！禁止继续新建碎片工作区，请优先复用已有工作区并推动收敛）" : ""}`,
    `- 并行派发代理：${concCapText} · 自动回传策略：${input.masterCallbackMode} · 默认派发配置：${modeHint} / ${thinkingHint}`,
  ];
  if (singleAgentWs.length > 0) {
    lines.push(
      `- 单会话/空工作区（${singleAgentWs.length}）：${singleAgentWs.map((w) => `「${w.name}」(${w.id}, ${w.status})`).join("、")}`,
    );
  }
  if (unsectionedWs.length > 0) {
    lines.push(
      `- 游离未入分区工作区（${unsectionedWs.length}）：${unsectionedWs.map((w) => `「${w.name}」(${w.id})`).join("、")}`,
    );
  }
  lines.push(
    "",
    "请立刻执行一次安全的画布纠偏与收敛（严禁擅自归档或删除任何工作区或会话）：",
    "1. 先调用 canvas_read 与 canvas_snapshot(scope='overview') 查看完整画布结构、limits 配额与画面。",
    "2. 盘点所有已完成的派发任务，确保关键结论、待办与文档路径已沉淀到卡片中，避免丢失上下文。",
    "3. 从现有工作区中规划并选定 2–5 个长期复用的「主力领域工作区」，并为每个领域工作区明确 1 个常驻 Domain Lead（主力 Main 会话）；后续同类任务优先通过 send_to_agent 派活给对应 Lead（由它自行直干或派生 Subagent 并行统筹），仅在换模型或上下文快满时才在同一 workspaceId 下新起接力 Main。",
    "4. 使用 canvas_section_create / canvas_section_update 将游离工作区归入合适主题分区，并用 canvas_region_update 将已完成且无需展开查看的碎片工作区设为 collapsed: true。",
    "5. 若存在建议归档清理的历史/一次性工作区，仅列出清单与理由交由用户确认，不要自行归档。",
    "6. 整理完成后再调用一次 canvas_snapshot 复检，并向用户给出简明收敛报告。",
  );
  if (input.instruction?.trim()) {
    lines.push("", `用户补充要求：${input.instruction.trim()}`);
  }
  return lines.join("\n");
}

/** Register orchestration RPCs, session tools, and project activity observers. */
export function registerOrchestration(server: PluginServerContext, sidecarOptions?: Parameters<typeof createSidecar>[1]) {
  let settings: PluginSettings<typeof OrchestrationSettingsSchema> | null = null;
  try {
    settings = server.registerSettings(orchestrationSettings);
  } catch (error) {
    console.error("[infinipanel] settings unavailable, using defaults", error);
  }
  const getLevel = levelReader(settings);
  const getEffective = projectOrchestrationReader(settings);

  const sidecar = createSidecar(getEffective, sidecarOptions);
  let paseoApi: PaseoApi | null = null;
  let stopped = false;
  let refreshGeneration = 0;
  const cleanups: Array<() => void> = [sidecar.dispose, disposeSnapshotJobs, defaultMasterCallbackRelay.clearAllTimers];
  const subscriptions = new Set<() => void>();

  async function refreshSchedules(paseo: PaseoApi): Promise<void> {
    const generation = ++refreshGeneration;
    const projectIds = await listBoardProjectIds();
    const ids = new Set([...projectIds, ...sidecar.scheduledProjects()]);
    const configs = await Promise.all([...ids].map(async (id) => [id, (await getEffective(id)).sidecar] as const));
    if (stopped || generation !== refreshGeneration) return;
    const boards = new Set(projectIds);
    for (const [id, config] of configs) sidecar.configure(paseo, id, boards.has(id) ? config : { ...config, enabled: false });
  }
  function refresh(paseo: PaseoApi) {
    return refreshSchedules(paseo).catch((error) => {
      if (!stopped) console.error("[infinipanel] Sidecar schedule setup failed", error);
    });
  }
  // The plugin entry has no SDK handle. Hooks and RPCs share the runtime-owned handle
  // after the first call, so timers can continue with the UI closed.
  function attach(paseo: PaseoApi) {
    if (stopped || paseoApi) return;
    paseoApi = paseo;
    void refresh(paseo);
  }

  async function trackProject(paseo: PaseoApi, projectId: string) {
    attach(paseo);
    const effective = await getEffective(projectId);
    sidecar.configure(paseo, projectId, effective.sidecar);
  }

  if (settings) cleanups.push(settings.subscribe(async () => { if (paseoApi) await refresh(paseoApi); }));

  async function notifyProject(projectId: string | null | undefined, permission = false): Promise<boolean> {
    if (stopped || !projectId || !(await readStoredBoard(projectId)) || stopped) return false;
    emitProjectEvent(projectId, "snapshot");
    if (permission) emitProjectEvent(projectId, "inbox");
    return true;
  }

  async function observeAgent(paseo: PaseoApi, agent: { id: string; workspaceId?: string | null }, permission = false) {
    attach(paseo);
    try {
      if (stopped) return;
      const result = await paseo.agents.ref(agent.id).refresh().catch(() => null);
      const projectId = result?.project?.projectKey ??
        await projectOfWorkspace(paseo, result?.agent.workspaceId ?? agent.workspaceId);
      if (projectId && await notifyProject(projectId, permission)) return { projectId, result };
    } catch {
      // Lifecycle notifications are best-effort if a record disappears during the refresh.
    }
  }

  async function observeWorkspace(paseo: PaseoApi, projectId: string) {
    attach(paseo);
    await notifyProject(projectId).catch(() => undefined);
  }

  cleanups.push(
    server.addHook("agent.open.before", async ({ request }, ctx) => {
      attach(ctx.paseo);
      try {
        return await injectCanvasTools(request, ctx.paseo, getLevel,
          async (id) => (await getEffective(id)).roles.pinnedMoveMinLevel,
          async (id) => (await getEffective(id)).roles,
          async (id) => (await getEffective(id)).masterPrompt,
          async (id) => (await getEffective(id)).masterCallbackMode,
          async (id) => {
            const eff = await getEffective(id);
            return { modeId: eff.defaultDispatchModeId, thinking: eff.defaultDispatchThinking };
          },
        );
      } catch (error) {
        console.error("[infinipanel] tool injection failed", error);
        return undefined;
      }
    }),
    server.addHook("agent.create.after", async ({ agent }, { paseo }) => { await observeAgent(paseo, agent); }),
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
      const observed = await observeAgent(paseo, agent);
      if (stopped || !observed?.result || observed.result.agent.archivedAt) return;
      const { projectId, result } = observed;
      const role = result.agent.labels?.[LABELS.role];
      if (role === "sidecar") return;
      if (consumeRecentInternalTrigger(agent.id)) return;
      const stored = await readStoredBoard(projectId);
      const wsId = result.agent.workspaceId ?? agent.workspaceId ?? null;
      if (role === "master") {
        emitPacketEvent(projectId, { kind: "external_in", from: { type: "external" }, to: { type: "control" } });
        return;
      }
      if (agent.parentAgentId) {
        if (stored?.board.masterAgentId && agent.parentAgentId === stored.board.masterAgentId) {
          emitPacketEvent(projectId, {
            kind: "dispatch",
            from: { type: "control" },
            to: { type: "agent", id: agent.id, workspaceId: wsId },
          });
        } else {
          emitPacketEvent(projectId, {
            kind: "dispatch",
            from: { type: "agent", id: agent.parentAgentId, workspaceId: wsId },
            to: { type: "agent", id: agent.id, workspaceId: wsId },
          });
        }
        return;
      }
      // Woken up from outside the canvas (direct user chat in sidebar, schedule, or external agent/MCP) -> inbound Feixin!
      emitPacketEvent(projectId, {
        kind: "external_in",
        from: { type: "external" },
        to: { type: "agent", id: agent.id, workspaceId: wsId },
      });
    }),
    server.addHook("agent.permission.before", async ({ agent }, { paseo }) => {
      const observed = await observeAgent(paseo, agent, true);
      if (stopped || !observed?.result || observed.result.agent.archivedAt) return;
      if (observed.result.agent.labels?.[LABELS.role] === "sidecar") return;
      emitPacketEvent(observed.projectId, {
        kind: "permission",
        from: { type: "agent", id: agent.id, workspaceId: observed.result.agent.workspaceId ?? agent.workspaceId ?? null },
        to: { type: "control" },
      });
    }),
    server.addHook("agent.permission.after", async ({ agent }, { paseo }) => { await observeAgent(paseo, agent, true); }),
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => { await observeAgent(paseo, agent); }),
    server.addHook("workspace.create.after", async ({ workspace }, { paseo }) => observeWorkspace(paseo, workspace.projectId)),
    server.addHook("workspace.archive.after", async ({ workspace }, { paseo }) => observeWorkspace(paseo, workspace.projectId)),
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      const observed = await observeAgent(paseo, agent);
      if (stopped || !observed?.result || observed.result.agent.archivedAt) return;
      const { projectId, result } = observed;
      try {
        const role = result.agent.labels?.[LABELS.role];
        if (role === "sidecar") return;
        const wsId = result.agent.workspaceId ?? agent.workspaceId ?? null;
        const stored = await readStoredBoard(projectId);
        const returnKind = outcome.kind === "failed" ? "sub_error" : "sub_done";
        if (role === "master") {
          emitPacketEvent(projectId, {
            kind: "external_out",
            from: { type: "control" },
            to: { type: "external" },
            ...(outcome.kind === "failed" ? { label: "Master 出错" } : {}),
          });
          if (outcome.kind === "completed" && result.agent.labels?.[LABELS.project] === projectId) {
            await collectMasterSummary(paseo, projectId, agent.id, turnId, () => stopped);
          }
          return;
        }
        if (agent.parentAgentId) {
          if (stored?.board.masterAgentId && agent.parentAgentId === stored.board.masterAgentId) {
            emitPacketEvent(projectId, {
              kind: returnKind,
              from: { type: "agent", id: agent.id, workspaceId: wsId },
              to: { type: "control" },
            });
          } else {
            emitPacketEvent(projectId, {
              kind: returnKind,
              from: { type: "agent", id: agent.id, workspaceId: wsId },
              to: { type: "agent", id: agent.parentAgentId, workspaceId: wsId },
            });
          }
        } else if (result.agent.labels?.[LABELS.dispatchedBy]) {
          emitPacketEvent(projectId, {
            kind: returnKind,
            from: { type: "agent", id: agent.id, workspaceId: wsId },
            to: { type: "control" },
          });
        } else {
          // Standalone agent finished replying directly to user / external caller -> outbound Feixin!
          emitPacketEvent(projectId, {
            kind: "external_out",
            from: { type: "agent", id: agent.id, workspaceId: wsId },
            to: { type: "external" },
          });
        }
        const effective = await getEffective(projectId);
        // Auto-callback to Master for armed dispatched tasks (with coalescing / all_done barrier & sibling progress).
        if (!stopped && !agent.parentAgentId) {
          await defaultMasterCallbackRelay
            .onTurnAfter({
              paseo,
              projectId,
              agentId: agent.id,
              agentTitle: result.agent.title ?? agent.title,
              workspaceId: wsId,
              turnId,
              outcome,
              callbackMode: effective.masterCallbackMode,
            })
            .catch((err) => {
              if (!stopped) console.error("[infinipanel] Master auto-callback failed", err);
            });
        }
        if (!stopped) sidecar.activity(paseo, projectId, effective.sidecar, role);
      } catch (error) {
        if (!stopped) console.error("[infinipanel] agent turn follow-up failed", error);
      }
    }),
  );

  server.handle(capabilitiesRpc, async (_input, { paseo }) => {
    attach(paseo);
    return {
      master: true, masterOrganize: true, masterDispatch: true, sidecar: true, inbox: true,
      inboxPersistence: true, sectionsTools: true, workspaceDiffStats: true,
      realtimeSubscription: true, permissionQuickApprove: true, workerCardTools: true, batchUndo: true,
      canvasSnapshot: true,
    };
  });

  server.handle(snapshotJobGetRpc, ({ requestId }) => getSnapshotJob(requestId));
  server.handle(snapshotJobSubmitRpc, ({ requestId, pngBase64, mode }) => ({ ok: submitSnapshotJob(requestId, pngBase64, mode) }));

  server.handle(boardEventsSub, ({ projectId }, { paseo, push, signal }) => {
    attach(paseo);
    if (stopped || signal.aborted) return;
    const unsubscribe = subscribeProjectEvents(projectId, (event) => { void push(event).catch(() => {}); });
    const close = () => {
      unsubscribe();
      signal.removeEventListener("abort", close);
      subscriptions.delete(close);
    };
    subscriptions.add(close);
    signal.addEventListener("abort", close, { once: true });
  });

  server.handle(permissionRespondRpc, ({ projectId, agentId, requestId, behavior, selectedActionId, message }, { paseo }) =>
    serialized(`permission:${agentId}`, async () => {
      attach(paseo);
      const handle = paseo.agents.ref(agentId);
      const live = await handle.refresh();
      const placedProject = live?.project?.projectKey ?? await projectOfWorkspace(paseo, live?.agent.workspaceId);
      if (!live || live.agent.archivedAt || placedProject !== projectId) {
        return { ok: false, message: "该 agent 不属于此项目或已归档" };
      }
      if (!live.agent.pendingPermissions?.some((request) => request.id === requestId)) {
        return { ok: false, message: "该权限请求已不存在或已处理" };
      }
      await handle.respondToPermission({
        requestId,
        response: behavior === "allow"
          ? { behavior: "allow", ...(selectedActionId ? { selectedActionId } : {}) }
          : { behavior: "deny", ...(selectedActionId ? { selectedActionId } : {}), ...(message ? { message } : {}) },
      });
      emitProjectEvent(projectId, "snapshot");
      emitProjectEvent(projectId, "inbox");
      return { ok: true, message: behavior === "allow" ? "已批准权限请求" : "已拒绝权限请求" };
    }),
  );

  server.handle(masterStatusRpc, async ({ projectId }, { paseo }) => masterStatus(paseo, projectId, await getLevel(projectId)));
  server.handle(masterStartRpc, async ({ projectId, model }, { paseo }) => {
    const eff = await getEffective(projectId);
    return startMaster(paseo, projectId, eff.masterLevel, model, eff.masterPrompt);
  });

  // Quick Master organize / architecture-realign command.
  server.handle(masterOrganizeRpc, async ({ projectId, mode, instruction }, { paseo }) => {
    const eff = await getEffective(projectId);
    const live = await startMaster(paseo, projectId, eff.masterLevel, undefined, eff.masterPrompt);
    if (!live.agentId) {
      return { accepted: false, agentId: null, message: "未能启动 Master", implemented: true };
    }
    let prompt: string;
    if (mode === "realign") {
      const [stored, snapshot] = await Promise.all([
        readStoredBoard(projectId),
        buildSnapshot(paseo, projectId, false).catch(() => null),
      ]);
      const sectionedIds = new Set<string>();
      for (const s of stored?.board.sections ?? []) {
        for (const wid of s.workspaceIds) sectionedIds.add(wid);
      }
      const agentCounts = new Map<string, number>();
      let runningDispatched = 0;
      for (const a of snapshot?.agents ?? []) {
        if (a.archivedAt) continue;
        if (a.workspaceId) agentCounts.set(a.workspaceId, (agentCounts.get(a.workspaceId) ?? 0) + 1);
        if (a.dispatchedBy && (a.status === "running" || a.status === "initializing")) runningDispatched++;
      }
      const activeWorkspaces = (snapshot?.workspaces ?? [])
        .filter((w) => !w.archived && stored && isOnCanvas(stored.board, w.id))
        .map((w) => ({
          id: w.id,
          name: w.name,
          status: w.status,
          agentCount: agentCounts.get(w.id) ?? 0,
          sectioned: sectionedIds.has(w.id),
        }));
      prompt = buildRealignPrompt({
        masterPrompt: eff.masterPrompt,
        activeWorkspaces,
        maxActiveWorkspaces: eff.roles.maxActiveWorkspaces,
        runningDispatchedAgents: runningDispatched,
        maxConcurrentDispatchedAgents: eff.roles.maxConcurrentDispatchedAgents,
        masterCallbackMode: eff.masterCallbackMode,
        defaultDispatchModeId: eff.defaultDispatchModeId,
        defaultDispatchThinking: eff.defaultDispatchThinking,
        instruction,
      });
    } else {
      prompt = instruction?.trim() ? `${ORGANIZE_PROMPTS[mode]}\n\n补充要求：${instruction.trim()}` : ORGANIZE_PROMPTS[mode];
    }
    markRecentInternalTrigger(live.agentId);
    await paseo.agents.ref(live.agentId).send(prompt, { activeTurnBehavior: "queue" });
    emitPacketEvent(projectId, {
      kind: "external_in",
      from: { type: "external" },
      to: { type: "control" },
      label: mode === "realign" ? "架构纠偏" : "整理指令",
    });
    return {
      accepted: true,
      agentId: live.agentId,
      message:
        mode === "realign"
          ? "已向在线 Master 推送最新架构规范与纠偏指令，正在收敛整理画布。"
          : "已通知 Master 开始整理画布，改动会实时同步并支持一键撤销。",
      implemented: true,
    };
  });

  // Quick dispatch from canvas UI: either delegate to Master or spawn a Main agent directly in a workspace.
  server.handle(masterDispatchRpc, async (input, { paseo }) => {
    const stored = await readStoredBoard(input.projectId);
    if (!stored) throw new Error("这个项目还没有画布，请先在 InfiniPanel 中打开它");

    if (input.viaMaster) {
      const eff = await getEffective(input.projectId);
      const live = await startMaster(paseo, input.projectId, eff.masterLevel, undefined, eff.masterPrompt);
      if (!live.agentId) {
        return { accepted: false, agentId: null, workspaceId: input.workspaceId ?? null, delegatedToMaster: true, message: "未能启动 Master", implemented: true };
      }
      const targetHint = input.workspaceId
        ? `目标工作区 ID：${input.workspaceId}`
        : input.newWorkspaceTitle
          ? `请新建工作区「${input.newWorkspaceTitle}」`
          : "请按需选择已有工作区或新建工作区";
      const modelHint = input.model ? `\n期望模型：${input.model}` : "";
      const modeHint = input.modeId ? `\n期望权限模式（modeId）：${input.modeId}` : "";
      const thinkingHint = input.thinking ? `\n期望思考档位（thinking）：${input.thinking}` : "";
      const titleHint = input.title ? `\n任务标题：${input.title}` : "";
      markRecentInternalTrigger(live.agentId);
      await paseo.agents
        .ref(live.agentId)
        .send(`请使用 dispatch_task 派发以下任务：\n${targetHint}${titleHint}${modelHint}${modeHint}${thinkingHint}\n\n任务内容：\n${input.task}`);
      emitPacketEvent(input.projectId, { kind: "external_in", from: { type: "external" }, to: { type: "control" }, label: "派发指令" });
      return {
        accepted: true,
        agentId: live.agentId,
        workspaceId: input.workspaceId ?? null,
        delegatedToMaster: true,
        message: "已交给 Master 派发任务",
        implemented: true,
      };
    }

    let workspaceId = input.workspaceId ?? null;
    if (!workspaceId) {
      const wsTitle = input.newWorkspaceTitle?.trim() || input.title?.trim() || input.task.slice(0, 24).trim() || "新任务";
      const created = await createWorkspaceRegion(paseo, { projectId: input.projectId, title: wsTitle, pos: null, actor: "user" });
      workspaceId = created.workspaceId;
    }
    const provider = input.model?.trim() || (await defaultMasterModel(paseo, input.projectId));
    const title = input.title?.trim() || input.task.slice(0, 40).trim();
    const eff = await getEffective(input.projectId);
    const liveMaster = await findLiveMaster(paseo, input.projectId, stored.board.masterAgentId);
    const modeId = input.modeId?.trim() || eff.defaultDispatchModeId || undefined;
    const thinkingOptionId = input.thinking?.trim() || eff.defaultDispatchThinking || undefined;
    const handle = await paseo.workspaces.ref(workspaceId).agents.create({
      config: {
        provider,
        ...(modeId ? { modeId } : {}),
        ...(thinkingOptionId ? { thinkingOptionId } : {}),
      },
      title,
      prompt: input.task,
      labels: {
        [LABELS.project]: input.projectId,
        ...(liveMaster ? { [LABELS.dispatchedBy]: liveMaster.id } : {}),
      },
    });
    if (liveMaster) {
      await defaultMasterCallbackRelay.arm({
        projectId: input.projectId,
        agentId: handle.id,
        workspaceId,
        title,
        masterId: liveMaster.id,
        notify: resolveDispatchNotify(undefined, eff.masterCallbackMode),
      });
    }
    markRecentInternalTrigger(handle.id);
    emitPacketEvent(input.projectId, {
      kind: "dispatch",
      from: { type: "control" },
      to: { type: "agent", id: handle.id, workspaceId },
      label: clip(title, 18),
    });
    return {
      accepted: true,
      agentId: handle.id,
      workspaceId,
      delegatedToMaster: false,
      message: "已在工作区启动新 Main agent",
      implemented: true,
    };
  });

  server.handle(sidecarStatusRpc, async ({ projectId }, { paseo }) => {
    attach(paseo);
    const effective = await getEffective(projectId);
    if (await readStoredBoard(projectId)) sidecar.configure(paseo, projectId, effective.sidecar);
    return sidecar.getSidecarStatus(projectId, effective);
  });
  server.handle(sidecarRunNowRpc, async ({ projectId, workspaceIds }, { paseo }) => {
    attach(paseo);
    return sidecar.runSidecarNow(paseo, projectId, workspaceIds);
  });
  server.handle(sidecarReportsRpc, async ({ projectId, limit }) => listSidecarReports(projectId, limit));

  // Unified Inbox RPCs.
  server.handle(inboxListRpc, async ({ projectId, includeRead }, { paseo }) => listInbox(paseo, projectId, includeRead ?? true));
  server.handle(inboxMarkReadRpc, async ({ projectId, itemIds }, { paseo }) => markInboxRead(paseo, projectId, itemIds));
  server.handle(inboxActionRpc, async ({ projectId, itemId, action }, { paseo }) => runInboxAction(paseo, projectId, itemId, action));

  return Object.assign(() => {
    stopped = true;
    paseoApi = null;
    for (const close of subscriptions) close();
    for (const cleanup of cleanups.splice(0)) cleanup();
  }, { attach, trackProject });
}

async function projectOfWorkspace(paseo: PaseoApi, workspaceId?: string | null): Promise<string | undefined> {
  if (!workspaceId) return undefined;
  return (await listWorkspaces(paseo)).find((workspace) => workspace.id === workspaceId)?.projectId;
}

async function collectMasterSummary(paseo: PaseoApi, projectId: string, agentId: string, turnId: string | null, isStopped: () => boolean) {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 24 });
  if (page.error || isStopped()) return;
  const entries = page.entries;
  const hasTurn = turnId !== null && entries.some((entry) => entry.turnId === turnId && entry.item.type === "assistant_message");
  const assistantIndex = entries.findLastIndex((entry) => entry.item.type === "assistant_message" && (!hasTurn || entry.turnId === turnId));
  const assistant = entries[assistantIndex];
  if (!assistant || assistant.item.type !== "assistant_message") return;
  const user = entries.slice(0, assistantIndex).findLast((entry) => entry.item.type === "user_message");
  if (user?.item.type !== "user_message" || !user.item.text.startsWith(ORGANIZE_PROMPTS.summarize)) return;
  if (!hasTurn && entries.slice(assistantIndex + 1).some((entry) => entry.item.type === "user_message")) return;
  const text = clip(assistant.item.text, 2000);
  if (!text) return;
  await publishInboxItems(projectId, [{
    id: `master-summary:${agentId}:${turnId ?? assistant.seqEnd}`, kind: "master_summary", title: "Master 项目汇总",
    detail: text, createdAt: assistant.timestamp, read: false, workspaceId: null, agentId, cardId: null, logId: null,
    actions: ["open_agent", "dismiss"],
  }]);
}
