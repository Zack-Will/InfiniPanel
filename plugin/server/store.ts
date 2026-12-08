/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  BoardSchema,
  emptyBoard,
  PrefsSchema,
  type Board,
  type LogEntry,
  type Prefs,
  type Region,
  type StoredBoard,
  type View,
} from "../shared/model";

const PLUGIN_ID = "infinipanel";
const LOG_LIMIT = 50;
const HISTORY_LIMIT = 40;

export function pluginDataDir(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "plugin-data", PLUGIN_ID);
}

function safeId(projectId: string): string {
  // Project ids are `prj_<hex>`; refuse anything that could escape the directory.
  if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error(`Invalid project id: ${projectId}`);
  return projectId;
}

function boardPath(projectId: string): string {
  return join(pluginDataDir(), "boards", `${safeId(projectId)}.json`);
}

function historyDir(projectId: string): string {
  return join(pluginDataDir(), "boards", `${safeId(projectId)}.history`);
}

async function writeJson(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

/** Serialize work per key so concurrent writers cannot interleave. */
const queues = new Map<string, Promise<unknown>>();
export function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  queues.set(key, next);
  const release = () => { if (queues.get(key) === next) queues.delete(key); };
  void next.then(release, release);
  return next;
}

/** A bounded, project-owned document, with atomic writes and no in-memory copy. */
export function projectDocument<T>(
  folder: "inbox" | "sidecar",
  projectId: string,
  parse: (value: unknown) => T,
  empty: () => T,
) {
  const path = join(pluginDataDir(), folder, `${safeId(projectId)}.json`);
  async function read(): Promise<T> {
    try {
      return parse(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty();
      throw error;
    }
  }
  return {
    read,
    update<R>(apply: (value: T) => Promise<R> | R): Promise<R> {
      return serialized(path, async () => {
        const value = await read();
        const result = await apply(value);
        await mkdir(dirname(path), { recursive: true });
        await writeJson(path, value);
        return result;
      });
    },
  };
}

// ---------- Migration ----------

/** v1 boards had user sections and `ws:`/`ctrl` pins. v2 draws each workspace as a region. */
function migrate(raw: unknown): StoredBoard {
  const doc = raw as { revision: number; board: Record<string, unknown> };
  const b = doc.board;
  if (b.version === 2) return { revision: doc.revision, board: BoardSchema.parse(b) };
  const pins = (b.pins ?? {}) as Record<string, { x: number; y: number }>;
  const regions: Record<string, Region> = {};
  for (const [key, pos] of Object.entries(pins)) {
    if (key.startsWith("ws:")) regions[key.slice(3)] = { pos, collapsed: false };
  }
  const board: Board = {
    ...emptyBoard(String(b.projectId), (b.baseline as string[]) ?? []),
    createdAt: String(b.createdAt),
    imported: (b.imported as string[]) ?? [],
    regions,
    ctrlPos: pins.ctrl ?? null,
    collapseDone: Boolean(b.collapseDone),
    showArchived: Boolean(b.showArchived),
    importOffered: Boolean(b.importOffered),
  };
  return { revision: doc.revision, board };
}

export async function listBoardProjectIds(): Promise<string[]> {
  try {
    const entries = await readdir(join(pluginDataDir(), "boards"), { withFileTypes: true });
    return entries.filter((entry) => entry.isFile() && /^[A-Za-z0-9_-]+\.json$/.test(entry.name))
      .map((entry) => entry.name.slice(0, -5));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

// ---------- Boards ----------

export async function readStoredBoard(projectId: string): Promise<StoredBoard | null> {
  try {
    return migrate(JSON.parse(await readFile(boardPath(projectId), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeStoredBoard(stored: StoredBoard, previous: StoredBoard | null): Promise<void> {
  const projectId = stored.board.projectId;
  await mkdir(historyDir(projectId), { recursive: true });
  if (previous) {
    await writeJson(join(historyDir(projectId), `${previous.revision}.json`), previous);
    const files = (await readdir(historyDir(projectId))).filter((f) => f.endsWith(".json"));
    const revisions = files.map((f) => Number(f.slice(0, -5))).filter(Number.isFinite).sort((a, b) => a - b);
    for (const old of revisions.slice(0, Math.max(0, revisions.length - HISTORY_LIMIT))) {
      await rm(join(historyDir(projectId), `${old}.json`), { force: true });
    }
  }
  await writeJson(boardPath(projectId), stored);
}

function withLog(board: Board, entry: Omit<LogEntry, "id" | "at">): Board {
  const log: LogEntry = { id: `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: new Date().toISOString(), ...entry };
  return { ...board, log: [...board.log, log].slice(-LOG_LIMIT) };
}

export function getOrCreateBoard(projectId: string, baseline: () => Promise<string[]>): Promise<StoredBoard> {
  return serialized(projectId, async () => {
    const existing = await readStoredBoard(projectId);
    if (existing) return existing;
    const stored: StoredBoard = { revision: 1, board: emptyBoard(projectId, await baseline()) };
    await writeStoredBoard(stored, null);
    return stored;
  });
}

export async function boardRevision(projectId: string): Promise<number> {
  return (await readStoredBoard(projectId))?.revision ?? 0;
}

/** Whole-document save from a client, with optimistic concurrency. */
export function saveBoard(
  projectId: string,
  baseRevision: number,
  board: Board,
  label: string | null,
): Promise<{ status: "saved" | "conflict"; stored: StoredBoard }> {
  return serialized(projectId, async () => {
    const current = await readStoredBoard(projectId);
    if (current && current.revision !== baseRevision) return { status: "conflict" as const, stored: current };
    let next: Board = { ...board, projectId, log: current?.board.log ?? board.log };
    if (label && current) next = withLog(next, { actor: "user", label, beforeRevision: current.revision });
    const stored: StoredBoard = { revision: (current?.revision ?? 0) + 1, board: next };
    await writeStoredBoard(stored, current);
    return { status: "saved" as const, stored };
  });
}

/**
 * Server-side change (agent tools, Master). `change` returns the new board, or the same object for
 * no change. Every change is logged and revertible.
 */
export function mutateBoard(
  projectId: string,
  actor: string,
  label: string,
  change: (board: Board) => Board | Promise<Board>,
): Promise<StoredBoard> {
  return serialized(projectId, async () => {
    const current = await readStoredBoard(projectId);
    if (!current) throw new Error("这个项目还没有画布，请先在 InfiniPanel 中打开它");
    const changed = await change(current.board);
    if (changed === current.board) return current;
    const next = withLog({ ...changed, projectId }, { actor, label, beforeRevision: current.revision });
    const stored: StoredBoard = { revision: current.revision + 1, board: BoardSchema.parse(next) };
    await writeStoredBoard(stored, current);
    return stored;
  });
}

/** Restore the board content from before a logged change. The log itself is kept and extended. */
export function revertBoard(projectId: string, logId: string): Promise<StoredBoard> {
  return serialized(projectId, async () => {
    const current = await readStoredBoard(projectId);
    if (!current) throw new Error("画布不存在");
    const entry = current.board.log.find((l) => l.id === logId);
    if (!entry) throw new Error("找不到这条操作记录");
    let before: StoredBoard;
    try {
      before = migrate(JSON.parse(await readFile(join(historyDir(projectId), `${entry.beforeRevision}.json`), "utf8")));
    } catch {
      throw new Error("这条操作太久远，历史已清理，无法撤销");
    }
    const restored = withLog({ ...before.board, log: current.board.log }, {
      actor: "user",
      label: `撤销「${entry.label}」`,
      beforeRevision: current.revision,
    });
    const stored: StoredBoard = { revision: current.revision + 1, board: restored };
    await writeStoredBoard(stored, current);
    return stored;
  });
}

// ---------- Preferences ----------

function prefsPath(): string {
  return join(pluginDataDir(), "prefs.json");
}

export async function readPrefs(): Promise<Prefs> {
  try {
    return PrefsSchema.parse(JSON.parse(await readFile(prefsPath(), "utf8")));
  } catch {
    return { lastProjectId: null, views: {} };
  }
}

export function updatePrefs(patch: { lastProjectId?: string | null; view?: { projectId: string; view: View } }): Promise<Prefs> {
  return serialized("__prefs", async () => {
    const prefs = await readPrefs();
    if (patch.lastProjectId !== undefined) prefs.lastProjectId = patch.lastProjectId;
    if (patch.view) prefs.views[patch.view.projectId] = patch.view.view;
    await mkdir(pluginDataDir(), { recursive: true });
    await writeJson(prefsPath(), prefs);
    return prefs;
  });
}
