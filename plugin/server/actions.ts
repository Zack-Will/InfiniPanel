/// <reference types="node" />
import type { PaseoApi } from "@getpaseo/client";
import type { Point } from "../shared/model";
import { listProjects } from "./snapshot";
import { mutateBoard } from "./store";

/**
 * Create a Paseo workspace in the project directory and put its region on the board.
 * Shared by the canvas UI and by agent tools, so both behave the same.
 */
export async function createWorkspaceRegion(
  paseo: PaseoApi,
  input: { projectId: string; title: string; pos: Point | null; actor: string },
): Promise<{ workspaceId: string }> {
  const project = (await listProjects(paseo)).find((p) => p.projectId === input.projectId);
  if (!project) throw new Error(`找不到项目 ${input.projectId}`);
  const title = input.title.trim() || "新工作区";
  const handle = await paseo.workspaces.create({
    source: { kind: "directory", path: project.projectRootPath, projectId: input.projectId },
    title,
  });
  const workspaceId = handle.id;
  await mutateBoard(input.projectId, input.actor, `新建工作区「${title}」`, (board) => ({
    ...board,
    regions: { ...board.regions, [workspaceId]: { pos: input.pos, collapsed: false } },
  }));
  return { workspaceId };
}
