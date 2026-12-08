import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Agent labels used by InfiniPanel. Role labels are the source of truth for who is Master/Sidecar. */
export const LABELS = {
  role: "infinipanel.role",
  project: "infinipanel.project",
  dispatchedBy: "infinipanel.dispatched-by",
} as const;

export const ROLES = ["master", "sidecar"] as const;

/** Permission levels from the design doc (section 5). Higher includes lower. */
export const LEVELS = ["L0", "L1", "L2", "L3", "L4"] as const;
export type Level = (typeof LEVELS)[number];

export const MasterStatusSchema = z.object({
  /** Null when no Master exists for the project yet. */
  agentId: z.string().nullable(),
  status: z.string().nullable(),
  title: z.string().nullable(),
  controlWorkspaceId: z.string().nullable(),
  level: z.enum(LEVELS),
});
export type MasterStatus = z.infer<typeof MasterStatusSchema>;

export const masterStatusRpc = defineRpc({
  name: "infinipanel.master.status",
  input: z.object({ projectId: z.string() }),
  output: MasterStatusSchema,
});

/** Ensure the control workspace and a Master agent exist; returns the Master to open. */
export const masterStartRpc = defineRpc({
  name: "infinipanel.master.start",
  input: z.object({
    projectId: z.string(),
    /** `provider/model`, e.g. `claude/claude-opus-5-5`. Defaults to the project's most used model. */
    model: z.string().optional(),
  }),
  output: MasterStatusSchema,
});

/** True when `level` grants everything `required` grants. */
export function levelAtLeast(level: Level, required: Level): boolean {
  return LEVELS.indexOf(level) >= LEVELS.indexOf(required);
}

export const DEFAULT_MASTER_LEVEL: Level = "L2";
export const DEFAULT_MASTER_MODEL = "claude/claude-opus-5-5";
export const CONTROL_WORKSPACE_TITLE = "InfiniPanel 控制区";
export const MASTER_TITLE = "Master";

/**
 * Host-level orchestration settings. Read and write them from the client with
 * `settingsRpc(ORCHESTRATION_SETTINGS_ID)` from `@getpaseo/plugin`.
 * A missing settings file parses to the defaults.
 */
export const ORCHESTRATION_SETTINGS_ID = "orchestration";
export const OrchestrationSettingsSchema = z.object({
  /** Global default permission level for Master agents. */
  masterLevel: z.enum(LEVELS).default(DEFAULT_MASTER_LEVEL),
  /** Per-project override, keyed by project id (`prj_…`). */
  projectMasterLevels: z.record(z.string(), z.enum(LEVELS)).default({}),
});
export type OrchestrationSettings = z.infer<typeof OrchestrationSettingsSchema>;

export function effectiveMasterLevel(settings: OrchestrationSettings | null, projectId: string): Level {
  if (!settings) return DEFAULT_MASTER_LEVEL;
  return settings.projectMasterLevels[projectId] ?? settings.masterLevel;
}

/** Canvas tool names injected into Master sessions, with the level each needs. */
export const TOOL_LEVELS = {
  canvas_read: "L0",
  canvas_card_create: "L1",
  canvas_card_update: "L1",
  canvas_card_remove: "L1",
  canvas_region_update: "L1",
  workspace_create: "L2",
  dispatch_task: "L2",
  send_to_agent: "L2",
  agent_archive: "L3",
} as const satisfies Record<string, Level>;
export type CanvasToolName = keyof typeof TOOL_LEVELS;
