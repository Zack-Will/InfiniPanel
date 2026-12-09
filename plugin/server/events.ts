import { randomUUID } from "node:crypto";
import type { BoardEvent, CanvasPacketEvent } from "../shared/contracts";

type Listener = (event: BoardEvent) => void;
const listeners = new Map<string, Set<Listener>>();

export function hasProjectSubscribers(projectId: string): boolean {
  return (listeners.get(projectId)?.size ?? 0) > 0;
}

export function emitProjectEvent(
  projectId: string,
  kind: BoardEvent["kind"],
  revision?: number,
  extra?: { requestId?: string; packet?: CanvasPacketEvent },
): void {
  const subscribers = listeners.get(projectId);
  if (!subscribers?.size) return;
  const event: BoardEvent = {
    projectId,
    kind,
    at: new Date().toISOString(),
    ...(revision !== undefined ? { revision } : {}),
    ...(extra?.requestId ? { requestId: extra.requestId } : {}),
    ...(extra?.packet ? { packet: extra.packet } : {}),
  };
  for (const listener of [...subscribers]) {
    try {
      listener(event);
    } catch {
      // Observation failures must not change the result of a committed write.
    }
  }
}

export function emitPacketEvent(
  projectId: string,
  packet: Omit<CanvasPacketEvent, "id" | "at"> & { id?: string; at?: string },
): CanvasPacketEvent {
  const full: CanvasPacketEvent = {
    id: packet.id ?? `pkt_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`,
    at: packet.at ?? new Date().toISOString(),
    kind: packet.kind,
    from: packet.from,
    to: packet.to,
    ...(packet.label ? { label: packet.label } : {}),
  };
  emitProjectEvent(projectId, "packet", undefined, { packet: full });
  return full;
}

export function subscribeProjectEvents(projectId: string, listener: Listener): () => void {
  const subscribers = listeners.get(projectId) ?? new Set<Listener>();
  const subscription: Listener = (event) => listener(event);
  subscribers.add(subscription);
  listeners.set(projectId, subscribers);
  return () => {
    if (subscribers.delete(subscription) && !subscribers.size) listeners.delete(projectId);
  };
}

/**
 * Short-lived deduplication tracker so `agent.turn.before` does not emit a redundant
 * `external_in` Feixin right after an internal Master `dispatch_task` / `send_to_agent` packet.
 */
const recentInternalTriggers = new Map<string, number>();

export function markRecentInternalTrigger(agentId: string): void {
  const now = Date.now();
  recentInternalTriggers.set(agentId, now);
  if (recentInternalTriggers.size > 120) {
    for (const [id, at] of recentInternalTriggers) {
      if (now - at > 10_000) recentInternalTriggers.delete(id);
    }
  }
}

export function consumeRecentInternalTrigger(agentId: string, windowMs = 6000): boolean {
  const at = recentInternalTriggers.get(agentId);
  if (at === undefined) return false;
  recentInternalTriggers.delete(agentId);
  return Date.now() - at <= windowMs;
}
