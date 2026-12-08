import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import {
  boardGetRpc,
  boardRevertRpc,
  boardSaveRpc,
  snapshotRpc,
  type Board,
  type LogEntry,
  type Snapshot,
  type StoredBoard,
} from "../shared/model";

const POLL_MS = 4000;

export interface BoardState {
  board: Board | null;
  snapshot: Snapshot | null;
  error: string | null;
  saving: boolean;
  /** Apply a change locally and save it. A `label` logs it on the server so it can be undone. */
  update(change: (board: Board) => Board, label?: string): void;
  /** Undo this client's most recent labelled change. */
  undo(): void;
  undoLabel: string | null;
  /** Revert any logged change (used for agent edits and history log). */
  revert(logId: string): void;
  /** Agent edits that arrived since the board was opened, newest last. */
  agentChanges: LogEntry[];
  dismissAgentChange(logId: string): void;
  refresh(): void;
}

export function useBoard(projectId: string): BoardState {
  const getBoard = useRpc(boardGetRpc);
  const saveBoard = useRpc(boardSaveRpc);
  const revertBoard = useRpc(boardRevertRpc);
  const getSnapshot = useRpc(snapshotRpc);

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

  const fail = (e: unknown) => setError(String(e instanceof Error ? e.message : e));

  /** Adopt a server copy; surface agent log entries this client has not seen. */
  const adopt = useCallback((next: StoredBoard) => {
    const fresh = next.board.log.filter((l) => !seenLog.current.has(l.id));
    for (const l of next.board.log) seenLog.current.add(l.id);
    const fromAgents = fresh.filter((l) => l.actor.startsWith("agent:"));
    if (fromAgents.length && storedRef.current) setAgentChanges((list) => [...list, ...fromAgents].slice(-5));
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
    getBoard({ projectId })
      .then((s) => alive && adopt(s))
      .catch((e: unknown) => alive && fail(e));
    return () => {
      alive = false;
    };
  }, [projectId, getBoard, adopt]);

  const pull = useCallback(async () => {
    try {
      const s = await getSnapshot({ projectId, includeArchived: true });
      setSnapshot(s);
      setError(null);
      // Someone else (another device, an agent) changed the board: fetch it when we have nothing in flight.
      const current = storedRef.current;
      if (current && s.boardRevision > current.revision && pendingSaves.current === 0) {
        adopt(await getBoard({ projectId }));
      }
    } catch (e) {
      fail(e);
    }
  }, [projectId, getSnapshot, getBoard, adopt]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let active = AppState.currentState === "active";
    let stopped = false;
    const loop = async () => {
      if (stopped) return;
      if (active) await pull();
      if (!stopped) timer = setTimeout(loop, POLL_MS);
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
  }, [pull]);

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
            // Another writer saved first: its version wins and pending local edits are dropped.
            dropped.current = localVersion.current;
            adopt(result.stored);
            setError("画布已在别处更新，已载入最新版本");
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
    update,
    undo,
    undoLabel: undoStack.at(-1)?.label ?? null,
    revert,
    agentChanges,
    dismissAgentChange: (logId) => setAgentChanges((list) => list.filter((l) => l.id !== logId)),
    refresh: () => void pull(),
  };
}
