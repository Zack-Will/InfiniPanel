import type { BoardEvent } from "../shared/contracts";

type Listener = (event: BoardEvent) => void;
const listeners = new Map<string, Set<Listener>>();

export function emitProjectEvent(projectId: string, kind: BoardEvent["kind"], revision?: number): void {
  const subscribers = listeners.get(projectId);
  if (!subscribers?.size) return;
  const event: BoardEvent = {
    projectId, kind, at: new Date().toISOString(), ...(revision !== undefined ? { revision } : {}),
  };
  for (const listener of [...subscribers]) {
    try {
      listener(event);
    } catch {
      // Observation failures must not change the result of a committed write.
    }
  }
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
