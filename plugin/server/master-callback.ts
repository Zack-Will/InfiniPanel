/// <reference types="node" />
/**
 * Server-side auto-callback relay for Master-dispatched Main agents.
 *
 * Bridges Paseo's cross-workspace isolation cleanly using official SDK primitives:
 * - Armed on `dispatch_task` / `send_to_agent` and disarmed once delivered (zero noise if user chats later)
 * - Persisted per project under `plugin-data/infinipanel/callbacks/` so armed tasks survive plugin reload
 * - Coalesces simultaneous completions (4s burst window) or holds for an `all_done` barrier (errors always flush immediately)
 * - Delivers structured receipts + live sibling progress to Master using `{ sourceAgentId, activeTurnBehavior: "queue" }`
 *   so Master is woken automatically when idle and never interrupted mid-turn.
 */

import type { PaseoApi } from "@getpaseo/client";
import type { PluginTurnOutcome } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { MasterCallbackMode } from "../shared/orchestration";
import { markRecentInternalTrigger } from "./events";
import { findLiveMaster, listProjectAgents } from "./master";
import { listWorkspaces } from "./snapshot";
import { projectDocument, readStoredBoard } from "./store";

export const DispatchNotifySchema = z.enum(["each", "all_done", "none"]);
export type DispatchNotify = z.infer<typeof DispatchNotifySchema>;

const ArmedCallbackSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  title: z.string(),
  masterId: z.string(),
  notify: DispatchNotifySchema,
  armedAt: z.string(),
});
export type ArmedCallback = z.infer<typeof ArmedCallbackSchema>;

const CompletedReceiptSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  title: z.string(),
  masterId: z.string(),
  outcome: z.enum(["completed", "failed"]),
  summary: z.string(),
  errorMessage: z.string().optional(),
  finishedAt: z.string(),
  notify: DispatchNotifySchema,
});
export type CompletedReceipt = z.infer<typeof CompletedReceiptSchema>;

const CallbackStoreSchema = z.object({
  armed: z.record(z.string(), ArmedCallbackSchema).default({}),
  pending: z.array(CompletedReceiptSchema).default([]),
});
type CallbackStore = z.infer<typeof CallbackStoreSchema>;

const DEFAULT_COALESCE_MS = 4000;
const DEFAULT_SOLO_FLUSH_MS = 350;
const MAX_SUMMARY_CHARS = 1400;

function emptyStore(): CallbackStore {
  return { armed: {}, pending: [] };
}

function callbackDoc(projectId: string) {
  return projectDocument<CallbackStore>("callbacks", projectId, (raw) => CallbackStoreSchema.parse(raw), emptyStore);
}

/** Resolves effective per-dispatch notify behavior from explicit tool override or project callback mode. */
export function resolveDispatchNotify(explicit: DispatchNotify | undefined, mode: MasterCallbackMode): DispatchNotify {
  if (explicit) return explicit;
  switch (mode) {
    case "all_done":
      return "all_done";
    case "off":
      return "none";
    case "coalesce":
    case "immediate":
      return "each";
  }
}

/** Preserves opening context and closing conclusion when clipping long assistant replies. */
export function clipReceiptSummary(raw: string, maxChars = MAX_SUMMARY_CHARS): string {
  const text = raw.trim();
  if (text.length <= maxChars) return text;
  const headLen = Math.floor(maxChars * 0.3);
  const tailLen = Math.max(200, maxChars - headLen - 28);
  return `${text.slice(0, headLen).trimEnd()}\n…（已省略中间细节）…\n${text.slice(-tailLen).trimStart()}`;
}

type TimelineRow = {
  turnId?: string | null;
  item?: { type?: string; text?: string; message?: string };
};

async function extractTurnSummary(
  paseo: PaseoApi,
  agentId: string,
  turnId: string | null,
  outcome: PluginTurnOutcome,
): Promise<{ summary: string; errorMessage?: string }> {
  const errorMessage = outcome.kind === "failed" ? outcome.error.message?.trim() || "任务执行失败" : undefined;
  try {
    let page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    let entries = ((page as { entries?: TimelineRow[] }).entries ?? []);
    if (!entries.length) {
      page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 12 });
      entries = ((page as { entries?: TimelineRow[] }).entries ?? []);
    }
    const matched = turnId ? entries.filter((e) => e.turnId === turnId) : entries;
    const pool = matched.length ? matched : entries;
    const assistantTexts = pool
      .map((e) => e.item)
      .filter((item): item is { type: string; text?: string; message?: string } => Boolean(item))
      .filter((item) => item.type === "assistant_message" && typeof item.text === "string" && item.text.trim().length > 0)
      .map((item) => item.text!.trim());

    if (assistantTexts.length > 0) {
      const combined = assistantTexts.length > 1 ? assistantTexts.slice(-2).join("\n\n") : assistantTexts[0];
      return { summary: clipReceiptSummary(combined), errorMessage };
    }

    const errRow = pool.map((e) => e.item).findLast((item) => item?.type === "error" && item.message);
    if (errRow?.message) {
      return { summary: clipReceiptSummary(errRow.message), errorMessage: errorMessage ?? errRow.message };
    }
  } catch {
    // Timeline read is best-effort; fall back to status summary below.
  }

  return {
    summary: errorMessage ? `任务失败：${errorMessage}` : "（该回合未产生纯文本回复，请按需查看对应工作区对话或卡片）",
    errorMessage,
  };
}

function formatReceiptReport(
  receipts: readonly CompletedReceipt[],
  remaining: ReadonlyArray<{ agentId: string; title: string; workspaceName: string | null; status: string }>,
): string {
  const lines: string[] = [];
  const totalDone = receipts.length;
  const totalLeft = remaining.length;

  lines.push("[InfiniPanel 派发任务自动回执]");
  if (totalLeft === 0) {
    lines.push(`本批已派发任务全部结束（本次回报 ${totalDone} 项）：`);
  } else {
    lines.push(`本次回报 ${totalDone} 项任务结果（同批仍有 ${totalLeft} 项正在执行）：`);
  }
  lines.push("");

  receipts.forEach((r, idx) => {
    const icon = r.outcome === "failed" ? "❌" : "✅";
    const statusLabel = r.outcome === "failed" ? "执行失败" : "已完成";
    const wsPart = r.workspaceName ? `工作区「${r.workspaceName}」 · ` : "";
    lines.push(`${idx + 1}. ${icon} ${wsPart}${r.title}（agent: \`${r.agentId}\` · ${statusLabel}）`);
    if (r.errorMessage && !r.summary.includes(r.errorMessage)) {
      lines.push(`   错误：${r.errorMessage}`);
    }
    const indented = r.summary
      .split("\n")
      .map((l) => `   > ${l}`)
      .join("\n");
    lines.push(indented);
    lines.push("");
  });

  if (remaining.length > 0) {
    lines.push(`仍在运行的同批派发任务（${remaining.length}）：`);
    for (const rem of remaining) {
      const wsPart = rem.workspaceName ? `工作区「${rem.workspaceName}」 · ` : "";
      lines.push(`- ${wsPart}${rem.title}（\`${rem.agentId}\` · ${rem.status}）`);
    }
    lines.push("");
    lines.push("提示：以上为自动回执摘要；如另有同批任务在跑，可简短记录阶段进展并等待其余回执自动到达，或直接针对失败项追问/重试。");
  } else {
    lines.push("提示：当前已无等待中的同批派发任务，请综合以上结果向用户汇报，并按需更新画布卡片或收起已完成工作区。");
  }

  return lines.join("\n");
}

export interface MasterCallbackRelayOptions {
  coalesceMs?: number;
  soloFlushMs?: number;
}

export function createMasterCallbackRelay(options?: MasterCallbackRelayOptions) {
  const coalesceMs = options?.coalesceMs ?? DEFAULT_COALESCE_MS;
  const soloFlushMs = options?.soloFlushMs ?? DEFAULT_SOLO_FLUSH_MS;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const apis = new Map<string, PaseoApi>();
  let disposed = false;

  function clearTimer(projectId: string) {
    const t = timers.get(projectId);
    if (t) {
      clearTimeout(t);
      timers.delete(projectId);
    }
  }

  async function arm(input: {
    projectId: string;
    agentId: string;
    workspaceId: string | null;
    title: string;
    masterId: string;
    notify: DispatchNotify;
  }): Promise<void> {
    if (disposed || input.notify === "none") return;
    const doc = callbackDoc(input.projectId);
    await doc.update((store) => {
      store.armed[input.agentId] = {
        agentId: input.agentId,
        workspaceId: input.workspaceId,
        title: input.title,
        masterId: input.masterId,
        notify: input.notify,
        armedAt: new Date().toISOString(),
      };
    });
  }

  async function disarm(projectId: string, agentId: string): Promise<boolean> {
    const doc = callbackDoc(projectId);
    return doc.update((store) => {
      if (!store.armed[agentId]) return false;
      delete store.armed[agentId];
      return true;
    });
  }

  async function flush(projectId: string, paseoArg?: PaseoApi): Promise<boolean> {
    if (disposed) return false;
    clearTimer(projectId);
    const paseo = paseoArg ?? apis.get(projectId);
    if (!paseo) return false;

    const doc = callbackDoc(projectId);
    const snapshotBefore = await doc.read();
    if (!snapshotBefore.pending.length) return false;

    // Inspect live project agents & workspaces to build accurate sibling progress and prune archived zombies.
    const [storedBoard, liveAgents, workspaces] = await Promise.all([
      readStoredBoard(projectId),
      listProjectAgents(paseo, projectId, false).catch(() => []),
      listWorkspaces(paseo, projectId).catch(() => []),
    ]);
    const liveAgentMap = new Map(liveAgents.map((a) => [a.id, a]));
    const wsNameMap = new Map(workspaces.map((w) => [w.id, w.name ?? w.id]));

    // Atomically drain current pending receipts and prune dead armed entries.
    const drained = await doc.update((store) => {
      const receipts = store.pending.splice(0, store.pending.length);
      for (const id of Object.keys(store.armed)) {
        const live = liveAgentMap.get(id);
        if (!live || live.archivedAt) {
          delete store.armed[id];
        }
      }
      const remaining = Object.values(store.armed).map((entry) => {
        const live = liveAgentMap.get(entry.agentId);
        return {
          agentId: entry.agentId,
          title: live?.title?.trim() || entry.title,
          workspaceName: entry.workspaceId ? (wsNameMap.get(entry.workspaceId) ?? null) : null,
          status: live?.status ?? "running",
        };
      });
      return { receipts, remaining };
    });

    if (!drained.receipts.length) return false;

    const preferredMasterId = storedBoard?.board.masterAgentId ?? drained.receipts.at(-1)?.masterId ?? null;
    const master = await findLiveMaster(paseo, projectId, preferredMasterId);
    if (!master) return false;

    const reportText = formatReceiptReport(drained.receipts, drained.remaining);
    const sourceAgentId = drained.receipts.at(-1)!.agentId;
    markRecentInternalTrigger(master.id);
    await paseo.agents.ref(master.id).send(reportText, {
      sourceAgentId,
      activeTurnBehavior: "queue",
    });
    return true;
  }

  function scheduleFlush(projectId: string, paseo: PaseoApi, delayMs: number) {
    if (disposed) return;
    apis.set(projectId, paseo);
    if (delayMs <= 0) {
      clearTimer(projectId);
      void flush(projectId, paseo).catch((err) => {
        if (!disposed) console.error("[infinipanel] Master callback flush failed", projectId, err);
      });
      return;
    }
    if (timers.has(projectId)) return;
    const timer = setTimeout(() => {
      timers.delete(projectId);
      void flush(projectId, paseo).catch((err) => {
        if (!disposed) console.error("[infinipanel] Master callback flush failed", projectId, err);
      });
    }, delayMs);
    timers.set(projectId, timer);
  }

  async function onTurnAfter(input: {
    paseo: PaseoApi;
    projectId: string;
    agentId: string;
    agentTitle: string | null;
    workspaceId: string | null;
    turnId: string | null;
    outcome: PluginTurnOutcome;
    callbackMode: MasterCallbackMode;
  }): Promise<{ handled: boolean; flushedImmediately: boolean }> {
    if (disposed) return { handled: false, flushedImmediately: false };
    const { paseo, projectId, agentId, turnId, outcome, callbackMode } = input;
    apis.set(projectId, paseo);

    const doc = callbackDoc(projectId);
    const existing = (await doc.read()).armed[agentId];
    if (!existing) return { handled: false, flushedImmediately: false };

    // User-canceled stops disarm cleanly without waking Master with a false completion.
    if (outcome.kind === "canceled") {
      await disarm(projectId, agentId);
      return { handled: true, flushedImmediately: false };
    }

    const [{ summary, errorMessage }, workspaces, liveAgents] = await Promise.all([
      extractTurnSummary(paseo, agentId, turnId, outcome),
      listWorkspaces(paseo, projectId).catch(() => []),
      listProjectAgents(paseo, projectId, false).catch(() => []),
    ]);
    const wsId = input.workspaceId ?? existing.workspaceId;
    const workspaceName = wsId ? (workspaces.find((w) => w.id === wsId)?.name ?? null) : null;
    const liveIds = new Set(liveAgents.filter((a) => !a.archivedAt).map((a) => a.id));

    const receipt: CompletedReceipt = {
      agentId,
      workspaceId: wsId,
      workspaceName,
      title: input.agentTitle?.trim() || existing.title,
      masterId: existing.masterId,
      outcome: outcome.kind === "failed" ? "failed" : "completed",
      summary,
      ...(errorMessage ? { errorMessage } : {}),
      finishedAt: new Date().toISOString(),
      notify: existing.notify,
    };

    const stateAfter = await doc.update((store) => {
      delete store.armed[agentId];
      // Prune any archived/removed zombie siblings so an all_done barrier never deadlocks.
      for (const id of Object.keys(store.armed)) {
        if (liveIds.size > 0 && !liveIds.has(id)) delete store.armed[id];
      }
      store.pending.push(receipt);
      const remainingCount = Object.keys(store.armed).length;
      const allPendingAreBarrier = store.pending.every((r) => r.notify === "all_done");
      return { remainingCount, allPendingAreBarrier };
    });

    // Rule 1: Failures ALWAYS flush immediately so Master can react/retry without delay.
    if (outcome.kind === "failed") {
      await flush(projectId, paseo);
      return { handled: true, flushedImmediately: true };
    }

    // Rule 2: Barrier mode (`all_done`) holds until every remaining armed sibling finishes.
    if (stateAfter.allPendingAreBarrier && stateAfter.remainingCount > 0) {
      return { handled: true, flushedImmediately: false };
    }

    // Rule 3: Immediate mode flushes right away; coalesce mode batches simultaneous bursts (4s)
    // and flushes quickly when no siblings remain.
    if (callbackMode === "immediate") {
      await flush(projectId, paseo);
      return { handled: true, flushedImmediately: true };
    }

    const delay = stateAfter.remainingCount === 0 ? soloFlushMs : coalesceMs;
    scheduleFlush(projectId, paseo, delay);
    return { handled: true, flushedImmediately: false };
  }

  function clearAllTimers() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  function dispose() {
    disposed = true;
    clearAllTimers();
    apis.clear();
  }

  return {
    arm,
    disarm,
    flush,
    onTurnAfter,
    clearAllTimers,
    dispose,
  };
}

export const defaultMasterCallbackRelay = createMasterCallbackRelay();
