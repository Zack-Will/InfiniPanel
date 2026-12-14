import { createHash } from "node:crypto";
import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import { InboxItemSchema, type InboxItem } from "../shared/contracts";
import type { Board, Card, LogEntry } from "../shared/model";
import { findDuplicateMatch, type SidecarTrackedItem } from "../shared/sidecar-dedup";
import { emitProjectEvent } from "./events";
import { findLiveMaster } from "./master";
import { buildSnapshot } from "./snapshot";
import { mutateBoard, projectDocument, readStoredBoard, revertBatch, revertBoard } from "./store";
import { defaultCardPos } from "./tools/canvas";

const ITEM_LIMIT = 300;
const CURSOR_LIMIT = 2000;
const InboxStateSchema = z.object({
  items: z.array(InboxItemSchema),
  read: z.array(z.string()),
  dismissed: z.array(z.string()),
});
type InboxState = z.infer<typeof InboxStateSchema>;

function inboxDocument(projectId: string) {
  return projectDocument("inbox", projectId, InboxStateSchema.parse, () => ({ items: [], read: [], dismissed: [] }));
}

function appendIds(previous: string[], ids: string[]): string[] {
  return [...new Set([...previous, ...ids])].slice(-CURSOR_LIMIT);
}

/** Report and Master producers use stable IDs so retransmission preserves unread state. */
export async function publishInboxItems(projectId: string, items: InboxItem[]): Promise<void> {
  if (!items.length) return;
  const changed = await inboxDocument(projectId).update((state) => {
    const merged = new Map(state.items.map((item) => [item.id, item]));
    for (const item of items) {
      if (!merged.has(item.id)) merged.set(item.id, InboxItemSchema.parse(item));
    }
    if (merged.size === state.items.length) return false;
    const next = [...merged.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, ITEM_LIMIT);
    const changed = next.some((item, index) => item !== state.items[index]);
    state.items = next;
    return changed;
  });
  if (changed) emitProjectEvent(projectId, "inbox");
}

async function collectInbox(paseo: PaseoApi, projectId: string, state: InboxState): Promise<InboxItem[]> {
  const [snapshot, stored] = await Promise.all([buildSnapshot(paseo, projectId, false), readStoredBoard(projectId)]);
  const wsName = new Map(snapshot.workspaces.map((w) => [w.id, w.name]));
  const agentName = new Map(snapshot.agents.map((a) => [a.id, a.title ?? a.id]));
  const reads = new Set(state.read);
  const dismissed = new Set(state.dismissed);
  const items = state.items.filter((item) => !dismissed.has(item.id)).map((item) => ({
    ...item, read: item.read || reads.has(item.id),
  }));

  // 1. Live Paseo agent alerts
  for (const agent of snapshot.agents) {
    if (agent.archivedAt) continue;
    const workspaceLabel = agent.workspaceId ? (wsName.get(agent.workspaceId) ?? "工作区") : "未归属";
    const name = agent.title ?? "未命名 agent";

    if (agent.pendingPermissions > 0 || (agent.requiresAttention && agent.attentionReason === "permission")) {
      const requests = agent.pendingPermissionDetails?.length ? agent.pendingPermissionDetails : [null];
      for (const request of requests) {
        const ids = request ? [request.id] : agent.pendingPermissionIds;
        const key = ids?.length
          ? createHash("sha256").update(JSON.stringify([...ids].sort())).digest("hex").slice(0, 24)
          : agent.updatedAt;
        const id = `perm:${agent.id}:${key}`;
        if (dismissed.has(id)) continue;
        const detail = request
          ? `${name}：${request.title || request.name}${request.description ? ` · ${request.description}` : ""}`
          : `${name}${agent.pendingPermissions > 0 ? ` 有 ${agent.pendingPermissions} 项待审批` : ""}`;
        items.push({
          id,
          kind: "permission_required",
          title: `${workspaceLabel}：等待权限确认`,
          detail,
          createdAt: agent.updatedAt,
          read: reads.has(id),
          workspaceId: agent.workspaceId,
          agentId: agent.id,
          cardId: null,
          logId: null,
          ...(request ? { permissionRequestId: request.id, permissionActions: request.actions } : {}),
          actions: ["open_agent", "locate", "dismiss"],
        });
      }
    } else if (agent.status === "error" || agent.attentionReason === "error") {
      const id = `err:${agent.id}:${agent.updatedAt}`;
      if (!dismissed.has(id)) {
        items.push({
          id,
          kind: "agent_error",
          title: `${name} 执行出错`,
          detail: `位于工作区「${workspaceLabel}」`,
          createdAt: agent.updatedAt,
          read: reads.has(id),
          workspaceId: agent.workspaceId,
          agentId: agent.id,
          cardId: null,
          logId: null,
          actions: ["open_agent", "locate", "convert_to_todo", "dismiss"],
        });
      }
    } else if (agent.requiresAttention) {
      const id = `rev:${agent.id}:${agent.updatedAt}`;
      if (!dismissed.has(id)) {
        items.push({
          id,
          kind: "agent_finished",
          title: `${name} 等待查看`,
          detail: `位于工作区「${workspaceLabel}」`,
          createdAt: agent.updatedAt,
          read: reads.has(id),
          workspaceId: agent.workspaceId,
          agentId: agent.id,
          cardId: null,
          logId: null,
          actions: ["open_agent", "locate", "dismiss"],
        });
      }
    }
  }

  // 2. Recent agent-authored board changes
  if (stored) {
    const recentAgentLogs: LogEntry[] = [];
    const batches = new Set<string>();
    for (const entry of [...stored.board.log].reverse()) {
      if (!entry.actor.startsWith("agent:")) continue;
      if (entry.batchId) {
        if (batches.has(entry.batchId)) continue;
        batches.add(entry.batchId);
      }
      recentAgentLogs.push(entry);
      if (recentAgentLogs.length === 12) break;
    }
    for (const entry of recentAgentLogs) {
      const id = `log:${entry.id}`;
      if (dismissed.has(id)) continue;
      const actorId = entry.actor.slice("agent:".length);
      const actorLabel = actorId === stored.board.masterAgentId ? "Master" : (agentName.get(actorId) ?? "Agent");
      items.push({
        id,
        kind: "board_change",
        title: `${actorLabel} 修改了画布`,
        detail: (entry.batchCount ?? 0) > 1 ? `共 ${entry.batchCount} 处变更 · ${entry.label}` : entry.label,
        createdAt: entry.at,
        read: reads.has(id),
        workspaceId: null,
        agentId: actorId,
        cardId: null,
        logId: entry.id,
        ...(entry.batchId ? { batchId: entry.batchId, batchCount: entry.batchCount } : {}),
        actions: ["revert", "dismiss"],
      });
    }
  }

  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return items;
}

export async function listInbox(
  paseo: PaseoApi,
  projectId: string,
  includeRead = true,
): Promise<{ items: InboxItem[]; unreadCount: number; implemented: boolean }> {
  const items = await collectInbox(paseo, projectId, await inboxDocument(projectId).read());
  const unread = items.filter((i) => !i.read);
  return { items: includeRead ? items : unread, unreadCount: unread.length, implemented: true };
}

export async function markInboxRead(
  paseo: PaseoApi,
  projectId: string,
  itemIds: "all" | string[],
): Promise<{ unreadCount: number }> {
  const { unreadCount, changed } = await inboxDocument(projectId).update(async (state) => {
    const current = await collectInbox(paseo, projectId, state);
    const selected = itemIds === "all" ? null : new Set(itemIds);
    const marked = current.filter((i) => !selected || selected.has(i.id));
    state.read = appendIds(state.read, marked.map((i) => i.id));
    const reads = new Set(state.read);
    return {
      unreadCount: current.filter((i) => !i.read && !reads.has(i.id)).length,
      changed: marked.some((item) => !item.read && reads.has(item.id)),
    };
  });
  if (changed) emitProjectEvent(projectId, "inbox");
  return { unreadCount };
}

type TodoOrigin = Pick<InboxItem, "id" | "title" | "detail" | "workspaceId" | "agentId">;

export function todoForItem(board: Board, item: TodoOrigin, actor: string, source: "user" | "sidecar"): Card {
  const id = `c_inbox_${createHash("sha256").update(item.id).digest("hex").slice(0, 24)}`;
  const workspaceId = item.workspaceId === board.controlWorkspaceId ? null : item.workspaceId;
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
  const existing = board.cards.find((card) => card.id === id || (
    source === "sidecar" && card.kind === "todo" && card.workspaceId === workspaceId &&
    (normalize(card.title ?? "") === normalize(item.title) || normalize(card.text) === normalize(item.detail))
  ));
  if (existing) return existing;
  if (source === "sidecar") {
    const trackedTodos: SidecarTrackedItem[] = board.cards
      .filter((card) => card.kind === "todo" && (card.workspaceId === workspaceId || card.workspaceId === null))
      .map((card) => ({
        id: card.id,
        title: card.title?.trim() || card.text.slice(0, 80),
        detail: card.text,
        workspaceId: card.workspaceId,
        agentId: card.agentId,
        sourceKind: "board_card",
        done: card.done,
      }));
    const dup = findDuplicateMatch(
      { id: item.id, title: item.title, detail: item.detail, workspaceId, agentId: item.agentId },
      trackedTodos,
    );
    if (dup) {
      const matchedCard = board.cards.find(
        (card) => card.kind === "todo" && (card.title?.trim() || card.text.slice(0, 80)) === dup.matchedTitle,
      );
      if (matchedCard) return matchedCard;
    }
  }
  const now = new Date().toISOString();
  return {
    id, kind: "todo", title: item.title, text: item.detail, url: null, color: "amber", done: false,
    workspaceId, agentId: item.agentId,
    pos: defaultCardPos(board, workspaceId, { kind: "todo", title: item.title, text: item.detail }),
    createdBy: actor,
    source, createdAt: now, updatedAt: now,
  };
}

export async function runInboxAction(
  paseo: PaseoApi,
  projectId: string,
  itemId: string,
  action: "convert_to_todo" | "send_to_master" | "dismiss" | "revert",
): Promise<{ ok: boolean; message?: string | null; createdCardId?: string | null }> {
  const { changed, ...result } = await inboxDocument(projectId).update<{
    ok: boolean; changed?: boolean; message: string; createdCardId?: string;
  }>(async (state) => {
    if (action === "dismiss" && state.dismissed.includes(itemId)) return { ok: true, message: "已忽略通知" };
    const items = await collectInbox(paseo, projectId, state);
    const item = items.find((i) => i.id === itemId);
    if (!item) return { ok: false, message: "找不到该通知" };
    if (!item.actions.includes(action)) return { ok: false, message: "该通知不支持此操作" };

    let createdCardId: string | undefined;
    let message: string;
    switch (action) {
      case "dismiss":
        message = "已忽略通知";
        break;
      case "revert":
        if (!item.logId) return { ok: false, message: "该通知没有可撤销的画布记录" };
        if (item.batchId && (item.batchCount ?? 0) > 1) await revertBatch(projectId, item.batchId);
        else await revertBoard(projectId, item.logId);
        message = "已撤销该次画布变更";
        break;
      case "convert_to_todo":
        await mutateBoard(projectId, "user", `由通知创建待办「${item.title.slice(0, 16)}」`, (board) => {
          const card = todoForItem(board, item, "user", item.kind === "sidecar_finding" ? "sidecar" : "user");
          createdCardId = card.id;
          return board.cards.includes(card) ? board : { ...board, cards: [...board.cards, card] };
        });
        if (createdCardId && state.items.some((entry) => entry.id === itemId)) {
          state.items = state.items.map((entry) => entry.id === itemId ? { ...entry, cardId: createdCardId! } : entry);
        }
        message = "已生成待办卡片";
        break;
      case "send_to_master": {
        const stored = await readStoredBoard(projectId);
        const master = await findLiveMaster(paseo, projectId, stored?.board.masterAgentId ?? null);
        if (!master) return { ok: false, message: "当前项目尚未启动 Master，请先在控制区启动 Master" };
        await paseo.agents.ref(master.id).send(
          `【来自 Inbox】${item.title}\n${item.detail}\n请结合画布状态评估并跟进处理。`,
          { activeTurnBehavior: "steer" },
        );
        message = "已发送给 Master 跟进";
        break;
      }
    }
    state.read = appendIds(state.read, [itemId]);
    if (action === "dismiss" || action === "revert") state.dismissed = appendIds(state.dismissed, [itemId]);
    return { ok: true, changed: true, message, ...(createdCardId ? { createdCardId } : {}) };
  });
  if (changed) emitProjectEvent(projectId, "inbox");
  return result;
}
