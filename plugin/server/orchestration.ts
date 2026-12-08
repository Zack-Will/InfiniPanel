/// <reference types="node" />
import { defineSettings } from "@getpaseo/plugin";
import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import {
  effectiveMasterLevel,
  masterStartRpc,
  masterStatusRpc,
  ORCHESTRATION_SETTINGS_ID,
  OrchestrationSettingsSchema,
  type Level,
} from "../shared/orchestration";
import { masterStatus, startMaster } from "./master";
import { injectCanvasTools } from "./tools";

export const orchestrationSettings = defineSettings({
  id: ORCHESTRATION_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: OrchestrationSettingsSchema,
});

/** Invalid settings fall back to read-only rather than the default, so a broken file never widens access. */
export function levelReader(settings: PluginSettings<typeof OrchestrationSettingsSchema> | null) {
  return async (projectId: string): Promise<Level> => {
    if (!settings) return effectiveMasterLevel(null, projectId);
    const state = await settings.read();
    if (state.status !== "ready") return "L0";
    return effectiveMasterLevel(state.values, projectId);
  };
}

/**
 * Master, canvas tools and agent-side permissions.
 * Tools are injected only into sessions labelled as this plugin's Master for a project with a board.
 */
export function registerOrchestration(server: PluginServerContext): () => void {
  let settings: PluginSettings<typeof OrchestrationSettingsSchema> | null = null;
  try {
    settings = server.registerSettings(orchestrationSettings);
  } catch (error) {
    console.error("[infinipanel] settings unavailable, using defaults", error);
  }
  const getLevel = levelReader(settings);

  const cleanups: Array<() => void> = [];
  cleanups.push(
    server.addHook("agent.open.before", async ({ request }, ctx) => {
      try {
        return await injectCanvasTools(request, ctx.paseo, getLevel);
      } catch (error) {
        // Never block an agent from opening because of the canvas.
        console.error("[infinipanel] tool injection failed", error);
        return undefined;
      }
    }),
  );

  server.handle(masterStatusRpc, async ({ projectId }, { paseo }) => masterStatus(paseo, projectId, await getLevel(projectId)));
  server.handle(masterStartRpc, async ({ projectId, model }, { paseo }) =>
    startMaster(paseo, projectId, await getLevel(projectId), model),
  );

  return () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  };
}
