/**
 * Pure Todo aggregation across standalone `todo` cards and Markdown `- [ ]` / `- [x]`
 * tasks embedded inside `note` cards. Shared between client UI and unit tests.
 */

import { parseMarkdownBlocks, stripMarkdown } from "./markdown";
import type { Board, Card, CardColor, Snapshot, WorkspaceStatus } from "./model";

export type TodoStatusFilter = "all" | "pending" | "done";
export type TodoSourceFilter = "all" | "card" | "note";

export interface TodoCardItem {
  id: string;
  cardId: string;
  title: string | null;
  text: string;
  done: boolean;
  color: CardColor | null;
  workspaceId: string | null;
  sourceLabel: "Master" | "Sidecar" | "自动" | null;
  updatedAt: string;
}

export interface NoteTaskItem {
  id: string;
  cardId: string;
  lineIndex: number;
  text: string;
  done: boolean;
  indent: number;
}

export interface NoteTaskGroup {
  cardId: string;
  noteTitle: string;
  color: CardColor | null;
  workspaceId: string | null;
  sourceLabel: "Master" | "Sidecar" | "自动" | null;
  tasks: NoteTaskItem[];
  doneCount: number;
  totalCount: number;
  updatedAt: string;
}

export interface TodoLocationGroup {
  key: string;
  workspaceId: string | null;
  label: string;
  status: WorkspaceStatus | null;
  archived: boolean;
  todoCards: TodoCardItem[];
  noteGroups: NoteTaskGroup[];
  pendingCount: number;
  totalCount: number;
}

export interface TodoSummary {
  groups: TodoLocationGroup[];
  total: number;
  done: number;
  pending: number;
  cardTotal: number;
  cardPending: number;
  noteTaskTotal: number;
  noteTaskPending: number;
}

function sourceLabelOf(card: Card): "Master" | "Sidecar" | "自动" | null {
  if (card.source === "sidecar") return "Sidecar";
  if (card.source === "auto") return "自动";
  if (card.createdBy.startsWith("agent:")) return "Master";
  return null;
}

function deriveNoteTitle(card: Card): string {
  if (card.title?.trim()) return card.title.trim();
  const blocks = parseMarkdownBlocks(card.text);
  for (const b of blocks) {
    if (b.type === "heading") {
      const clean = stripMarkdown(b.text).trim();
      if (clean) return clean;
    }
    if (b.type === "paragraph") {
      const clean = stripMarkdown(b.lines[0] ?? "").trim();
      if (clean) return clean.slice(0, 36);
    }
  }
  return "未命名便签";
}

function extractNoteTasks(card: Card): NoteTaskItem[] {
  const blocks = parseMarkdownBlocks(card.text);
  const tasks: NoteTaskItem[] = [];
  for (const b of blocks) {
    if (b.type !== "list") continue;
    for (const item of b.items) {
      if (item.kind !== "task") continue;
      tasks.push({
        id: `note:${card.id}:${item.lineIndex}`,
        cardId: card.id,
        lineIndex: item.lineIndex,
        text: stripMarkdown(item.text).trim() || item.text.trim(),
        done: Boolean(item.checked),
        indent: item.indent,
      });
    }
  }
  return tasks;
}

export function collectTodos(board: Board, snapshot: Snapshot): TodoSummary {
  const wsMap = new Map(snapshot.workspaces.map((w) => [w.id, w]));
  const buckets = new Map<string, { todoCards: TodoCardItem[]; noteGroups: NoteTaskGroup[] }>();

  const bucketFor = (workspaceId: string | null) => {
    const key = workspaceId ?? "__free";
    let b = buckets.get(key);
    if (!b) {
      b = { todoCards: [], noteGroups: [] };
      buckets.set(key, b);
    }
    return b;
  };

  let cardTotal = 0;
  let cardDone = 0;
  let noteTaskTotal = 0;
  let noteTaskDone = 0;

  for (const card of board.cards) {
    if (card.kind === "todo") {
      cardTotal++;
      if (card.done) cardDone++;
      bucketFor(card.workspaceId).todoCards.push({
        id: `card:${card.id}`,
        cardId: card.id,
        title: card.title ?? null,
        text: card.text,
        done: card.done,
        color: card.color ?? null,
        workspaceId: card.workspaceId,
        sourceLabel: sourceLabelOf(card),
        updatedAt: card.updatedAt,
      });
    } else if (card.kind === "note" && card.text.trim()) {
      const tasks = extractNoteTasks(card);
      if (tasks.length === 0) continue;
      const doneCount = tasks.filter((t) => t.done).length;
      noteTaskTotal += tasks.length;
      noteTaskDone += doneCount;
      bucketFor(card.workspaceId).noteGroups.push({
        cardId: card.id,
        noteTitle: deriveNoteTitle(card),
        color: card.color ?? null,
        workspaceId: card.workspaceId,
        sourceLabel: sourceLabelOf(card),
        tasks,
        doneCount,
        totalCount: tasks.length,
        updatedAt: card.updatedAt,
      });
    }
  }

  const groups: TodoLocationGroup[] = [];
  for (const [key, content] of buckets.entries()) {
    // Pending cards first, then newest updated
    content.todoCards.sort((a, b) => Number(a.done) - Number(b.done) || b.updatedAt.localeCompare(a.updatedAt));
    // Notes with pending tasks first, then newest updated
    content.noteGroups.sort((a, b) => {
      const aDone = a.doneCount === a.totalCount ? 1 : 0;
      const bDone = b.doneCount === b.totalCount ? 1 : 0;
      return aDone - bDone || b.updatedAt.localeCompare(a.updatedAt);
    });

    const isFree = key === "__free";
    const ws = isFree ? null : wsMap.get(key) ?? null;
    const pendingCards = content.todoCards.filter((c) => !c.done).length;
    const pendingNoteTasks = content.noteGroups.reduce((s, g) => s + (g.totalCount - g.doneCount), 0);
    const totalNoteTasks = content.noteGroups.reduce((s, g) => s + g.totalCount, 0);

    groups.push({
      key,
      workspaceId: isFree ? null : key,
      label: isFree ? "自由画布" : ws?.name ?? "未命名工作区",
      status: ws?.status ?? null,
      archived: Boolean(ws?.archived),
      todoCards: content.todoCards,
      noteGroups: content.noteGroups,
      pendingCount: pendingCards + pendingNoteTasks,
      totalCount: content.todoCards.length + totalNoteTasks,
    });
  }

  // Sort: live workspaces with pending items first, free canvas after live workspaces, archived workspaces last.
  groups.sort((a, b) => {
    const rank = (g: TodoLocationGroup) => (g.archived ? 2 : g.workspaceId === null ? 1 : 0);
    return (
      rank(a) - rank(b) ||
      b.pendingCount - a.pendingCount ||
      b.totalCount - a.totalCount ||
      a.label.localeCompare(b.label)
    );
  });

  const total = cardTotal + noteTaskTotal;
  const done = cardDone + noteTaskDone;
  return {
    groups,
    total,
    done,
    pending: total - done,
    cardTotal,
    cardPending: cardTotal - cardDone,
    noteTaskTotal,
    noteTaskPending: noteTaskTotal - noteTaskDone,
  };
}

export function filterTodoGroups(
  groups: TodoLocationGroup[],
  statusFilter: TodoStatusFilter,
  sourceFilter: TodoSourceFilter,
): TodoLocationGroup[] {
  const matchStatus = (done: boolean) =>
    statusFilter === "all" ? true : statusFilter === "pending" ? !done : done;

  const out: TodoLocationGroup[] = [];
  for (const g of groups) {
    const todoCards = sourceFilter === "note" ? [] : g.todoCards.filter((c) => matchStatus(c.done));
    const noteGroups =
      sourceFilter === "card"
        ? []
        : g.noteGroups
            .map((ng) => {
              const tasks = ng.tasks.filter((t) => matchStatus(t.done));
              return { ...ng, tasks };
            })
            .filter((ng) => ng.tasks.length > 0);

    if (todoCards.length === 0 && noteGroups.length === 0) continue;
    const pendingCount =
      todoCards.filter((c) => !c.done).length +
      noteGroups.reduce((sum, ng) => sum + ng.tasks.filter((t) => !t.done).length, 0);
    const totalCount = todoCards.length + noteGroups.reduce((sum, ng) => sum + ng.tasks.length, 0);
    out.push({ ...g, todoCards, noteGroups, pendingCount, totalCount });
  }
  return out;
}
