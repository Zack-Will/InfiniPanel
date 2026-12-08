/// <reference types="node" />
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { access } from "node:fs/promises";
import { join } from "node:path";
import {
  boardGetRpc,
  boardRevertRpc,
  boardSaveRpc,
  prefsGetRpc,
  prefsSetRpc,
  projectsRpc,
  snapshotRpc,
  workspaceCreateRpc,
} from "./shared/model";
import { createWorkspaceRegion } from "./server/actions";
import { registerOrchestration } from "./server/orchestration";
import { buildSnapshot, listProjects, listWorkspaces, toProjectView } from "./server/snapshot";
import { getOrCreateBoard, pluginDataDir, readPrefs, revertBoard, saveBoard, updatePrefs } from "./server/store";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export default function contribute(server: PluginServerContext) {
  const stopOrchestration = registerOrchestration(server);
  server.handle(projectsRpc, async (_input, { paseo }) => {
    stopOrchestration.attach(paseo);
    const [projects, workspaces] = await Promise.all([listProjects(paseo), listWorkspaces(paseo)]);
    const counts = new Map<string, number>();
    for (const w of workspaces) counts.set(w.projectId, (counts.get(w.projectId) ?? 0) + 1);
    const rows = await Promise.all(
      projects.map(async (p) => ({
        ...toProjectView(p),
        workspaceCount: counts.get(p.projectId) ?? 0,
        hasBoard: await exists(join(pluginDataDir(), "boards", `${p.projectId}.json`)),
      })),
    );
    return { projects: rows };
  });

  server.handle(snapshotRpc, ({ projectId, includeArchived }, { paseo }) => buildSnapshot(paseo, projectId, includeArchived));

  server.handle(boardGetRpc, async ({ projectId }, { paseo }) => {
    const board = await getOrCreateBoard(projectId, async () => (await listWorkspaces(paseo, projectId)).map((w) => w.id));
    void stopOrchestration.trackProject(paseo, projectId).catch((error) => console.error("[infinipanel] Sidecar schedule setup failed", error));
    return board;
  });
  server.handle(boardSaveRpc, ({ projectId, baseRevision, board, label }) => saveBoard(projectId, baseRevision, board, label));
  server.handle(boardRevertRpc, ({ projectId, logId }) => revertBoard(projectId, logId));

  server.handle(prefsGetRpc, () => readPrefs());
  server.handle(prefsSetRpc, (patch) => updatePrefs(patch));

  server.handle(workspaceCreateRpc, ({ projectId, title, pos }, { paseo }) =>
    createWorkspaceRegion(paseo, { projectId, title, pos, actor: "user" }),
  );

  return () => {
    stopOrchestration();
  };
}
