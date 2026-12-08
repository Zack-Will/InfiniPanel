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
import { emitProjectEvent, subscribeProjectEvents } from "./events";
import { listInbox, markInboxRead, publishInboxItems, runInboxAction } from "./inbox";
import { defaultMasterModel, findLiveMaster, masterStatus, startMaster } from "./master";
import { createSidecar, listSidecarReports } from "./sidecar";
import { listWorkspaces } from "./snapshot";
import { listBoardProjectIds, readStoredBoard, serialized } from "./store";
import { injectCanvasTools } from "./tools";
import { clip } from "./tools/scope";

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
  tidy_topics: "请先调用 canvas_read 查看全局状态，然后按主题整理画布：复用已有主题分区，使用 canvas_section_create 新建缺失的主题，用 canvas_section_update 调整成员和收起状态。仅在确认多余且权限允许时用 canvas_section_remove 解散分区。收起已完成的工作区并汇报整理清单。",
  collapse_done: "请调用 canvas_read 检查所有已完成且无遗漏待办的工作区框，用 canvas_region_update 将它们收起，保持画布清爽。",
  summarize: "请调用 canvas_read(detail='cards') 梳理当前项目的进展、阻塞点与下一步重点，在控制区下方创建或更新一张简短的全局汇总便签。",
};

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
  const cleanups: Array<() => void> = [sidecar.dispose];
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
        );
      } catch (error) {
        console.error("[infinipanel] tool injection failed", error);
        return undefined;
      }
    }),
    server.addHook("agent.create.after", async ({ agent }, { paseo }) => { await observeAgent(paseo, agent); }),
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => { await observeAgent(paseo, agent); }),
    server.addHook("agent.permission.before", async ({ agent }, { paseo }) => { await observeAgent(paseo, agent, true); }),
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
        if (role === "master") {
          if (outcome.kind === "completed" && result.agent.labels?.[LABELS.project] === projectId) {
            await collectMasterSummary(paseo, projectId, agent.id, turnId, () => stopped);
          }
          return;
        }
        const config = (await getEffective(projectId)).sidecar;
        if (!stopped) sidecar.activity(paseo, projectId, config, role);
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
    };
  });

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
  server.handle(masterStartRpc, async ({ projectId, model }, { paseo }) =>
    startMaster(paseo, projectId, await getLevel(projectId), model),
  );

  // Quick Master organize command.
  server.handle(masterOrganizeRpc, async ({ projectId, mode, instruction }, { paseo }) => {
    const level = await getLevel(projectId);
    const live = await startMaster(paseo, projectId, level);
    if (!live.agentId) {
      return { accepted: false, agentId: null, message: "未能启动 Master", implemented: true };
    }
    const prompt = instruction?.trim() ? `${ORGANIZE_PROMPTS[mode]}\n\n补充要求：${instruction.trim()}` : ORGANIZE_PROMPTS[mode];
    await paseo.agents.ref(live.agentId).send(prompt);
    return {
      accepted: true,
      agentId: live.agentId,
      message: "已通知 Master 开始整理画布，改动会实时同步并支持一键撤销。",
      implemented: true,
    };
  });

  // Quick dispatch from canvas UI: either delegate to Master or spawn a Main agent directly in a workspace.
  server.handle(masterDispatchRpc, async (input, { paseo }) => {
    const stored = await readStoredBoard(input.projectId);
    if (!stored) throw new Error("这个项目还没有画布，请先在 InfiniPanel 中打开它");

    if (input.viaMaster) {
      const live = await startMaster(paseo, input.projectId, await getLevel(input.projectId));
      if (!live.agentId) {
        return { accepted: false, agentId: null, workspaceId: input.workspaceId ?? null, delegatedToMaster: true, message: "未能启动 Master", implemented: true };
      }
      const targetHint = input.workspaceId
        ? `目标工作区 ID：${input.workspaceId}`
        : input.newWorkspaceTitle
          ? `请新建工作区「${input.newWorkspaceTitle}」`
          : "请按需选择已有工作区或新建工作区";
      const modelHint = input.model ? `\n期望模型：${input.model}` : "";
      const titleHint = input.title ? `\n任务标题：${input.title}` : "";
      await paseo.agents
        .ref(live.agentId)
        .send(`请使用 dispatch_task 派发以下任务：\n${targetHint}${titleHint}${modelHint}\n\n任务内容：\n${input.task}`);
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
    const liveMaster = await findLiveMaster(paseo, input.projectId, stored.board.masterAgentId);
    const handle = await paseo.workspaces.ref(workspaceId).agents.create({
      config: { provider },
      title,
      prompt: input.task,
      labels: {
        [LABELS.project]: input.projectId,
        ...(liveMaster ? { [LABELS.dispatchedBy]: liveMaster.id } : {}),
      },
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
