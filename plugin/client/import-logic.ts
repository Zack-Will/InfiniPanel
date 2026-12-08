import type { Board, WorkspaceView } from "../shared/model";

/** Pure: bring picked workspaces onto the canvas. Archived ones go to the archive area. */
export function applyImport(board: Board, picked: WorkspaceView[]): Board {
  const imported = Array.from(new Set([...board.imported, ...picked.map((w) => w.id)]));
  return { ...board, imported, importOffered: true };
}
