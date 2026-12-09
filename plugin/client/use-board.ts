import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { boardEventsSub, snapshotJobGetRpc, snapshotJobSubmitRpc, type BoardEvent } from "../shared/contracts";
import type { RenderPalette } from "../shared/canvas-render";
import { useLang } from "./i18n";
import { captureLiveCanvasDomWeb, rasterizeSvgToPngWeb } from "./web";
import {
  boardGetRpc,
  boardRevertBatchRpc,
  boardRevertRpc,
  boardSaveRpc,
  snapshotRpc,
  type Board,
  type LogEntry,
  type Snapshot,
  type StoredBoard,
} from "../shared/model";

const POLL_FALLBACK_MS = 4000;
const POLL_LIVE_SAFETY_MS = 15000;

export interface BoardState {
  board: Board | null;
  snapshot: Snapshot | null;
  error: string | null;
  saving: boolean;
  /** `"live"` when server push subscription is connected; `"polling"` on fallback. */
  connectionState: "live" | "polling";
  /** Apply a change locally and save it. A `label` logs it on the server so it can be undone. */
  update(change: (board: Board) => Board, label?: string): void;
  /** Undo this client's most recent labelled change. */
  undo(): void;
  undoLabel: string | null;
  /** Revert any single logged change. */
  revert(logId: string): void;
  /** Revert an entire grouped batch of agent edits. */
  revertBatch(batchId: string): void;
  /** Agent edits that arrived since the board was opened, newest last. */
  agentChanges: LogEntry[];
  dismissAgentChange(logId: string): void;
  refresh(): void;
}

export interface LiveDomCaptureContext {
  worldNode: unknown;
  backgroundColor: string;
  dotColor?: string;
  palette: RenderPalette;
}

export function useBoard(
  projectId: string,
  onRealtimeEvent?: (event: BoardEvent) => void,
  getLiveCaptureContext?: () => LiveDomCaptureContext | null,
): BoardState {
  const { L } = useLang();
  const conflictMsgRef = useRef("");
  conflictMsgRef.current = L("Canvas updated elsewhere — loaded the latest version.", "画布已在别处更新，已载入最新版本");
  const getBoard = useRpc(boardGetRpc);
  const saveBoard = useRpc(boardSaveRpc);
  const revertBoard = useRpc(boardRevertRpc);
  const revertBatchRpc = useRpc(boardRevertBatchRpc);
  const getSnapshot = useRpc(snapshotRpc);
  const getSnapshotJob = useRpc(snapshotJobGetRpc);
  const submitSnapshotJob = useRpc(snapshotJobSubmitRpc);

  const [stored, setStored] = useState<StoredBoard | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [undoStack, setUndoStack] = useState<LogEntry[]>([]);
  const [agentChanges, setAgentChanges] = useState<LogEntry[]>([]);

  const storedRef = useRef<StoredBoard | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const pendingSaves = useRef(0);
  const localVersion = useRef(0);
  const dropped = useRef(0);
  const seenLog = useRef<Set<string>>(new Set());
  const onEventRef = useRef(onRealtimeEvent);
  onEventRef.current = onRealtimeEvent;
  const captureCtxRef = useRef(getLiveCaptureContext);
  captureCtxRef.current = getLiveCaptureContext;

  const fail = (e: unknown) => setError(String(e instanceof Error ? e.message : e));

  /** Adopt a server copy; surface agent log entries (deduped per batchId) this client has not seen. */
  const adopt = useCallback((next: StoredBoard) => {
    const fresh = next.board.log.filter((l) => !seenLog.current.has(l.id));
    for (const l of next.board.log) seenLog.current.add(l.id);
    const fromAgents = fresh.filter((l) => l.actor.startsWith("agent:"));
    if (fromAgents.length && storedRef.current) {
      setAgentChanges((list) => {
        const merged = [...list];
        for (const entry of fromAgents) {
          if (entry.batchId) {
            const idx = merged.findIndex((x) => x.batchId === entry.batchId);
            if (idx >= 0) {
              merged[idx] = entry;
              continue;
            }
          }
          merged.push(entry);
        }
        return merged.slice(-5);
      });
    }
    storedRef.current = next;
    setStored(next);
  }, []);

  useEffect(() => {
    let alive = true;
    storedRef.current = null;
    seenLog.current = new Set();
    setStored(null);
    setSnapshot(null);
    setError(null);
    setUndoStack([]);
    setAgentChanges([]);
    if (!projectId) return undefined;
    getBoard({ projectId })
      .then((s) => alive && adopt(s))
      .catch((e: unknown) => alive && fail(e));
    return () => {
      alive = false;
    };
  }, [projectId, getBoard, adopt]);

  const pull = useCallback(async () => {
    if (!projectId) return;
    try {
      const s = await getSnapshot({ projectId, includeArchived: true });
      setSnapshot(s);
      setError(null);
      const current = storedRef.current;
      if (current && s.boardRevision > current.revision && pendingSaves.current === 0) {
        adopt(await getBoard({ projectId }));
      }
    } catch (e) {
      fail(e);
    }
  }, [projectId, getSnapshot, getBoard, adopt]);

  // Coalesce bursts of server push events into one swift refresh.
  const eventTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (eventTimer.current) clearTimeout(eventTimer.current);
    };
  }, []);

  const handleServerEvent = useCallback(
    (event: BoardEvent) => {
      if (!projectId || event.projectId !== projectId) return;
      if (event.kind === "snapshot_request" && event.requestId && Platform.OS === "web") {
        const requestId = event.requestId;
        void getSnapshotJob({ requestId })
          .then(async (job) => {
            if (!job.found || !job.width || !job.height) return;
            // Prefer true WYSIWYG live UI DOM capture when canvas viewport is mounted and theme matches.
            const liveCtx = captureCtxRef.current?.() ?? null;
            if (liveCtx?.worldNode && job.dom) {
              const reqTheme = job.dom.theme ?? "auto";
              const themeMatches =
                reqTheme === "auto" ||
                (reqTheme === "light" && liveCtx.palette.isLight) ||
                (reqTheme === "dark" && !liveCtx.palette.isLight);
              if (themeMatches) {
                const livePng = await captureLiveCanvasDomWeb(liveCtx.worldNode, {
                  worldBounds: job.dom.worldBounds,
                  width: job.width,
                  height: job.height,
                  scale: job.dom.scale,
                  backgroundColor: liveCtx.backgroundColor,
                  dotColor: liveCtx.dotColor,
                  showGrid: job.dom.showGrid,
                  hideControl: job.dom.hideControl,
                  hideSections: job.dom.scope === "workspace",
                  redact: job.dom.redact,
                  rulerLeft: job.dom.rulerLeft,
                  rulerTop: job.dom.rulerTop,
                  annotate: job.dom.annotate,
                  legend: job.dom.legend,
                  overlaps: job.dom.overlaps,
                  palette: liveCtx.palette,
                });
                if (livePng) {
                  await submitSnapshotJob({ requestId, pngBase64: livePng.base64, mode: "client_dom" });
                  return;
                }
              }
            }
            if (!job.svg) return;
            const png = await rasterizeSvgToPngWeb(job.svg, job.width, job.height);
            if (!png) return;
            await submitSnapshotJob({ requestId, pngBase64: png.base64, mode: "client_svg" });
          })
          .catch(() => undefined);
        return;
      }
      onEventRef.current?.(event);
      if (event.kind === "board" && pendingSaves.current === 0) {
        const current = storedRef.current;
        if (!current || (event.revision ?? Infinity) > current.revision) {
          void getBoard({ projectId })
            .then((s) => {
              if (pendingSaves.current === 0) adopt(s);
            })
            .catch(() => undefined);
        }
      }
      if (event.kind === "board" || event.kind === "snapshot") {
        if (eventTimer.current) clearTimeout(eventTimer.current);
        eventTimer.current = setTimeout(() => {
          eventTimer.current = null;
          void pull();
        }, 120);
      }
    },
    [projectId, getBoard, adopt, pull, getSnapshotJob, submitSnapshotJob],
  );

  const subState = useSubscription(boardEventsSub, { projectId }, handleServerEvent);
  const connectionState: "live" | "polling" = subState.status === "live" ? "live" : "polling";

  useEffect(() => {
    if (!projectId) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let active = AppState.currentState === "active";
    let stopped = false;
    const interval = connectionState === "live" ? POLL_LIVE_SAFETY_MS : POLL_FALLBACK_MS;
    const loop = async () => {
      if (stopped) return;
      if (active) await pull();
      if (!stopped) timer = setTimeout(loop, interval);
    };
    void loop();
    const sub = AppState.addEventListener("change", (state) => {
      active = state === "active";
      if (active) void pull();
    });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      sub.remove();
    };
  }, [projectId, pull, connectionState]);

  const persist = useCallback(
    (next: Board, label: string | null) => {
      const version = ++localVersion.current;
      pendingSaves.current++;
      setIsSaving(true);
      saving.current = saving.current.then(async () => {
        try {
          const base = storedRef.current;
          if (!base || version <= dropped.current) return;
          const result = await saveBoard({ projectId, baseRevision: base.revision, board: next, label });
          const latest = storedRef.current;
          if (result.status === "conflict") {
            dropped.current = localVersion.current;
            adopt(result.stored);
            setError(conflictMsgRef.current);
            return;
          }
          setError(null);
          if (label) {
            const entry = result.stored.board.log.at(-1);
            if (entry) setUndoStack((stack) => [...stack.slice(-29), entry]);
          }
          if (version === localVersion.current || !latest) adopt(result.stored);
          else adopt({ revision: result.stored.revision, board: { ...latest.board, log: result.stored.board.log } });
        } catch (e) {
          fail(e);
        } finally {
          pendingSaves.current--;
          if (pendingSaves.current <= 0) {
            pendingSaves.current = 0;
            setIsSaving(false);
          }
        }
      });
    },
    [projectId, saveBoard, adopt],
  );

  const update = useCallback(
    (change: (board: Board) => Board, label?: string) => {
      const current = storedRef.current;
      if (!current) return;
      const next = change(current.board);
      if (next === current.board) return;
      const optimistic = { revision: current.revision, board: next };
      storedRef.current = optimistic;
      setStored(optimistic);
      persist(next, label ?? null);
    },
    [persist],
  );

  const revert = useCallback(
    (logId: string) => {
      pendingSaves.current++;
      setIsSaving(true);
      saving.current = saving.current.then(async () => {
        try {
          adopt(await revertBoard({ projectId, logId }));
          setError(null);
        } catch (e) {
          fail(e);
        } finally {
          pendingSaves.current--;
          if (pendingSaves.current <= 0) {
            pendingSaves.current = 0;
            setIsSaving(false);
          }
        }
      });
      setAgentChanges((list) => list.filter((l) => l.id !== logId));
    },
    [projectId, revertBoard, adopt],
  );

  const revertBatch = useCallback(
    (batchId: string) => {
      pendingSaves.current++;
      setIsSaving(true);
      saving.current = saving.current.then(async () => {
        try {
          adopt(await revertBatchRpc({ projectId, batchId }));
          setError(null);
        } catch (e) {
          fail(e);
        } finally {
          pendingSaves.current--;
          if (pendingSaves.current <= 0) {
            pendingSaves.current = 0;
            setIsSaving(false);
          }
        }
      });
      setAgentChanges((list) => list.filter((l) => l.batchId !== batchId));
    },
    [projectId, revertBatchRpc, adopt],
  );

  const undoRef = useRef<LogEntry[]>([]);
  undoRef.current = undoStack;
  const undo = useCallback(() => {
    const last = undoRef.current.at(-1);
    if (!last) return;
    setUndoStack((stack) => stack.filter((l) => l.id !== last.id));
    revert(last.id);
  }, [revert]);

  return {
    board: stored?.board ?? null,
    snapshot,
    error,
    saving: isSaving,
    connectionState,
    update,
    undo,
    undoLabel: undoStack.at(-1)?.label ?? null,
    revert,
    revertBatch,
    agentChanges,
    dismissAgentChange: (logId) => setAgentChanges((list) => list.filter((l) => l.id !== logId)),
    refresh: () => void pull(),
  };
}
