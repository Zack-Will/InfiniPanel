/**
 * Hover-to-preview state machine for canvas session cards.
 * Pure TypeScript (zero React / DOM imports) so timer behavior is deterministically unit-testable.
 */

export const HOVER_OPEN_DELAY_MS = 950;
export const HOVER_SWITCH_DELAY_MS = 420;
export const HOVER_CLOSE_DELAY_MS = 450;

export type ChatDrawerMode = "preview" | "pinned";

export interface ChatDrawerState {
  agentId: string;
  mode: ChatDrawerMode;
}

export interface HoverPreviewTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HoverPreviewOptions {
  openDelayMs?: number;
  switchDelayMs?: number;
  closeDelayMs?: number;
  timers?: HoverPreviewTimers;
  onChange(state: ChatDrawerState | null): void;
}

export interface HoverPreviewController {
  onCardHover(agentId: string, hovered: boolean): void;
  onDrawerHover(hovered: boolean): void;
  openPinned(agentId: string): void;
  pinPreview(): void;
  close(): void;
  closePreview(): void;
  setBlocked(blocked: boolean): void;
  getState(): ChatDrawerState | null;
  dispose(): void;
}

const DEFAULT_TIMERS: HoverPreviewTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createHoverPreviewController(options: HoverPreviewOptions): HoverPreviewController {
  const openDelayMs = options.openDelayMs ?? HOVER_OPEN_DELAY_MS;
  const switchDelayMs = options.switchDelayMs ?? HOVER_SWITCH_DELAY_MS;
  const closeDelayMs = options.closeDelayMs ?? HOVER_CLOSE_DELAY_MS;
  const timers = options.timers ?? DEFAULT_TIMERS;

  let state: ChatDrawerState | null = null;
  let hoveredCardId: string | null = null;
  let drawerHovered = false;
  let blocked = false;
  let disposed = false;

  let openTimer: unknown = null;
  let pendingOpenAgentId: string | null = null;
  let closeTimer: unknown = null;

  const clearOpenTimer = () => {
    if (openTimer !== null) {
      timers.clearTimeout(openTimer);
      openTimer = null;
    }
    pendingOpenAgentId = null;
  };

  const clearCloseTimer = () => {
    if (closeTimer !== null) {
      timers.clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  const emit = (next: ChatDrawerState | null) => {
    if (state?.agentId === next?.agentId && state?.mode === next?.mode) return;
    state = next;
    if (!next) {
      drawerHovered = false;
    }
    options.onChange(next);
  };

  const scheduleClose = () => {
    if (disposed || state?.mode !== "preview") return;
    if (drawerHovered || hoveredCardId !== null) return;
    clearCloseTimer();
    closeTimer = timers.setTimeout(() => {
      closeTimer = null;
      if (disposed || state?.mode !== "preview") return;
      if (drawerHovered || hoveredCardId !== null) return;
      emit(null);
    }, closeDelayMs);
  };

  const scheduleOpen = (agentId: string) => {
    if (disposed || blocked) return;
    if (state?.mode === "pinned") return;
    if (state?.mode === "preview" && state.agentId === agentId) return;
    clearOpenTimer();
    pendingOpenAgentId = agentId;
    const delay = state?.mode === "preview" ? switchDelayMs : openDelayMs;
    openTimer = timers.setTimeout(() => {
      openTimer = null;
      const target = pendingOpenAgentId;
      pendingOpenAgentId = null;
      if (disposed || blocked || !target) return;
      if (state?.mode === "pinned") return;
      if (hoveredCardId !== target) return;
      emit({ agentId: target, mode: "preview" });
    }, delay);
  };

  return {
    onCardHover(agentId, hovered) {
      if (disposed) return;
      if (hovered) {
        hoveredCardId = agentId;
        clearCloseTimer();
        if (blocked || state?.mode === "pinned") return;
        if (state?.mode === "preview" && state.agentId === agentId) {
          clearOpenTimer();
          return;
        }
        scheduleOpen(agentId);
        return;
      }

      if (pendingOpenAgentId === agentId) {
        clearOpenTimer();
      }
      if (hoveredCardId === agentId) {
        hoveredCardId = null;
        if (state?.mode === "preview" && !drawerHovered) {
          scheduleClose();
        }
      }
    },

    onDrawerHover(hovered) {
      if (disposed) return;
      drawerHovered = hovered;
      if (hovered) {
        clearCloseTimer();
        return;
      }
      if (state?.mode === "preview" && hoveredCardId === null) {
        scheduleClose();
      }
    },

    openPinned(agentId) {
      if (disposed) return;
      clearOpenTimer();
      clearCloseTimer();
      emit({ agentId, mode: "pinned" });
    },

    pinPreview() {
      if (disposed) return;
      clearOpenTimer();
      clearCloseTimer();
      if (state?.mode === "preview") {
        emit({ agentId: state.agentId, mode: "pinned" });
      }
    },

    close() {
      if (disposed) return;
      clearOpenTimer();
      clearCloseTimer();
      emit(null);
    },

    closePreview() {
      if (disposed) return;
      clearOpenTimer();
      clearCloseTimer();
      if (state?.mode === "preview") {
        emit(null);
      }
    },

    setBlocked(next) {
      if (disposed) return;
      blocked = next;
      if (!blocked) return;
      clearOpenTimer();
      clearCloseTimer();
      if (state?.mode === "preview") {
        emit(null);
      }
    },

    getState() {
      return state;
    },

    dispose() {
      disposed = true;
      clearOpenTimer();
      clearCloseTimer();
    },
  };
}
