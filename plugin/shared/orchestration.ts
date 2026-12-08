import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { WHEEL_MODES, type WheelMode } from "./wheel";

export { WHEEL_MODES, type WheelMode };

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

export const LEVEL_META: Record<Level, { label: string; short: string; summary: string; danger?: boolean }> = {
  L0: { label: "L0 · 只读", short: "只读", summary: "读取画布、工作区、agent 与对话摘要" },
  L1: { label: "L1 · 画布编辑", short: "画布编辑", summary: "增改便签/待办/链接卡片、收起/展开或固定未钉住的工作区" },
  L2: { label: "L2 · 编排", short: "编排", summary: "新建工作区、派发 Main 任务、向项目内 agent 发消息（推荐默认）" },
  L3: { label: "L3 · 管理", short: "管理", summary: "移动/取消固定用户钉住的元素、删除用户卡片、归档 agent" },
  L4: { label: "L4 · 代审批", short: "代审批", summary: "预留高危级别：允许 Master 代理审批低风险权限请求", danger: true },
};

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
export const DEFAULT_SIDECAR_MODEL = "claude/claude-haiku-5-5";
export const CONTROL_WORKSPACE_TITLE = "InfiniPanel 控制区";
export const MASTER_TITLE = "Master";

export const DEFAULT_SIDECAR_PROMPT = `对照 {{todos}} 与 {{timelines}}，
找出自 {{since}} 以来提过但未处理的事项，
结合 {{board}} 去重，每项给出来源 agent。`;

// ---------- Extended Role & Sidecar Settings (shared by client Settings UI and backend runner) ----------

export const UnmanagedAgentPolicySchema = z.enum(["auto_main_manual", "inbox_tray"]);
export type UnmanagedAgentPolicy = z.infer<typeof UnmanagedAgentPolicySchema>;

export const RolePoliciesSchema = z.object({
  subagentMaxDepth: z.number().int().min(1).max(6).default(2),
  pinnedMoveMinLevel: z.enum(LEVELS).default("L3"),
  unmanagedAgentPolicy: UnmanagedAgentPolicySchema.default("auto_main_manual"),
  mainCanEditRegionCards: z.boolean().default(true),
  subCanEditRegionCards: z.boolean().default(true),
  sidecarCanWriteTodoAndInbox: z.boolean().default(true),
});
export type RolePolicies = z.infer<typeof RolePoliciesSchema>;

export const SidecarTriggerSchema = z.enum(["interval", "activity_debounce", "manual"]);
export type SidecarTrigger = z.infer<typeof SidecarTriggerSchema>;

export const SidecarLookbackSchema = z.enum(["since_last", "hours"]);
export type SidecarLookback = z.infer<typeof SidecarLookbackSchema>;

export const SidecarScopeSchema = z.enum(["active_and_recent", "selected_sections", "all"]);
export type SidecarScope = z.infer<typeof SidecarScopeSchema>;

export const SidecarOutputsSchema = z.object({
  inbox: z.boolean().default(true),
  todo: z.boolean().default(true),
  notifyMaster: z.boolean().default(true),
  webhook: z.boolean().default(false),
  webhookUrl: z.string().default(""),
});
export type SidecarOutputs = z.infer<typeof SidecarOutputsSchema>;

export const SidecarConfigSchema = z.object({
  enabled: z.boolean().default(false),
  trigger: SidecarTriggerSchema.default("activity_debounce"),
  intervalMinutes: z.number().int().min(5).max(1440).default(30),
  debounceMinutes: z.number().int().min(1).max(240).default(10),
  lookbackMode: SidecarLookbackSchema.default("since_last"),
  lookbackHours: z.number().int().min(1).max(168).default(24),
  scope: SidecarScopeSchema.default("active_and_recent"),
  sectionIds: z.array(z.string()).default([]),
  model: z.string().default(DEFAULT_SIDECAR_MODEL),
  thinking: z.enum(["off", "low", "medium", "high"]).default("low"),
  maxAgentsPerRun: z.number().int().min(1).max(50).default(10),
  maxTurnsPerAgent: z.number().int().min(1).max(30).default(5),
  promptTemplate: z.string().default(DEFAULT_SIDECAR_PROMPT),
  outputs: SidecarOutputsSchema.default({
    inbox: true,
    todo: true,
    notifyMaster: true,
    webhook: false,
    webhookUrl: "",
  }),
});
export type SidecarConfig = z.infer<typeof SidecarConfigSchema>;

export const SidecarOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  trigger: SidecarTriggerSchema.optional(),
  debounceMinutes: z.number().int().min(1).max(240).optional(),
  intervalMinutes: z.number().int().min(5).max(1440).optional(),
  lookbackMode: SidecarLookbackSchema.optional(),
  lookbackHours: z.number().int().min(1).max(168).optional(),
  scope: SidecarScopeSchema.optional(),
  sectionIds: z.array(z.string()).optional(),
  model: z.string().optional(),
  thinking: z.enum(["off", "low", "medium", "high"]).optional(),
  maxAgentsPerRun: z.number().int().min(1).max(50).optional(),
  maxTurnsPerAgent: z.number().int().min(1).max(30).optional(),
  promptTemplate: z.string().optional(),
  outputs: z.object({
    inbox: SidecarOutputsSchema.shape.inbox.removeDefault(),
    todo: SidecarOutputsSchema.shape.todo.removeDefault(),
    notifyMaster: SidecarOutputsSchema.shape.notifyMaster.removeDefault(),
    webhook: SidecarOutputsSchema.shape.webhook.removeDefault(),
    webhookUrl: SidecarOutputsSchema.shape.webhookUrl.removeDefault(),
  }).partial().optional(),
});
export type SidecarOverride = z.infer<typeof SidecarOverrideSchema>;

export const ProjectOverrideSchema = z.object({
  masterLevel: z.enum(LEVELS).optional(),
  roles: z.object({
    subagentMaxDepth: RolePoliciesSchema.shape.subagentMaxDepth.removeDefault(),
    pinnedMoveMinLevel: RolePoliciesSchema.shape.pinnedMoveMinLevel.removeDefault(),
    unmanagedAgentPolicy: RolePoliciesSchema.shape.unmanagedAgentPolicy.removeDefault(),
    mainCanEditRegionCards: RolePoliciesSchema.shape.mainCanEditRegionCards.removeDefault(),
    subCanEditRegionCards: RolePoliciesSchema.shape.subCanEditRegionCards.removeDefault(),
    sidecarCanWriteTodoAndInbox: RolePoliciesSchema.shape.sidecarCanWriteTodoAndInbox.removeDefault(),
  }).partial().optional(),
  sidecar: SidecarOverrideSchema.optional(),
});
export type ProjectOverride = z.infer<typeof ProjectOverrideSchema>;

export const DEFAULT_ROLE_POLICIES: RolePolicies = RolePoliciesSchema.parse({});
export const DEFAULT_SIDECAR_CONFIG: SidecarConfig = SidecarConfigSchema.parse({});

/**
 * Host-level orchestration settings. Read and write them from the client with
 * `useSettings(orchestrationSettings)` or `settingsRpc(ORCHESTRATION_SETTINGS_ID)`.
 * A missing settings file parses to the defaults.
 */
export const UI_LANGUAGES = ["auto", "zh-CN", "en"] as const;
export const UiLanguageSchema = z.enum(UI_LANGUAGES);
export type UiLanguage = z.infer<typeof UiLanguageSchema>;

export const WheelModeSchema = z.enum(WHEEL_MODES);

export const ORCHESTRATION_SETTINGS_ID = "orchestration";
export const OrchestrationSettingsSchema = z.object({
  /** Plugin UI language override: follow Paseo host locale ("auto"), Simplified Chinese ("zh-CN"), or English ("en"). */
  language: UiLanguageSchema.default("auto"),
  /** Canvas mouse-wheel behavior: scroll/pan ("pan") or zoom ("zoom"). Trackpad pinch always zooms. */
  wheelMode: WheelModeSchema.default("pan"),
  /** Global default permission level for Master agents. */
  masterLevel: z.enum(LEVELS).default(DEFAULT_MASTER_LEVEL),
  /** Per-project override, keyed by project id (`prj_…`). Kept for v1 compatibility. */
  projectMasterLevels: z.record(z.string(), z.enum(LEVELS)).default({}),
  /** Global default policies for Main/Sub/Sidecar roles. */
  roles: RolePoliciesSchema.default(DEFAULT_ROLE_POLICIES),
  /** Global default Sidecar patrol configuration. */
  sidecar: SidecarConfigSchema.default(DEFAULT_SIDECAR_CONFIG),
  /** Rich per-project overrides (master level, role policies, Sidecar settings). */
  projectOverrides: z.record(z.string(), ProjectOverrideSchema).default({}),
});
export type OrchestrationSettings = z.infer<typeof OrchestrationSettingsSchema>;

export const orchestrationSettings = defineSettings({
  id: ORCHESTRATION_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: OrchestrationSettingsSchema,
});

export function effectiveMasterLevel(settings: OrchestrationSettings | null, projectId: string): Level {
  if (!settings) return DEFAULT_MASTER_LEVEL;
  return settings.projectOverrides?.[projectId]?.masterLevel ?? settings.projectMasterLevels[projectId] ?? settings.masterLevel;
}

export interface EffectiveProjectOrchestration {
  masterLevel: Level;
  masterLevelOverridden: boolean;
  roles: RolePolicies;
  sidecar: SidecarConfig;
  overriddenFields: string[];
}

export function effectiveProjectOrchestration(
  settings: OrchestrationSettings | null,
  projectId: string,
): EffectiveProjectOrchestration {
  const base = settings ?? OrchestrationSettingsSchema.parse({});
  const override = base.projectOverrides?.[projectId];
  const masterOverride = override?.masterLevel ?? base.projectMasterLevels[projectId];
  const overriddenFields: string[] = [];
  if (masterOverride && masterOverride !== base.masterLevel) overriddenFields.push("masterLevel");
  if (override?.roles) {
    for (const [k, v] of Object.entries(override.roles)) {
      if (v !== undefined) overriddenFields.push(`roles.${k}`);
    }
  }
  if (override?.sidecar) {
    for (const [k, v] of Object.entries(override.sidecar)) {
      if (k === "outputs" && v && typeof v === "object") {
        for (const [ok, ov] of Object.entries(v)) {
          if (ov !== undefined) overriddenFields.push(`sidecar.outputs.${ok}`);
        }
      } else if (v !== undefined) {
        overriddenFields.push(`sidecar.${k}`);
      }
    }
  }
  return {
    masterLevel: masterOverride ?? base.masterLevel,
    masterLevelOverridden: Boolean(masterOverride),
    roles: { ...base.roles, ...(override?.roles ?? {}) },
    sidecar: {
      ...base.sidecar,
      ...(override?.sidecar ?? {}),
      outputs: { ...base.sidecar.outputs, ...(override?.sidecar?.outputs ?? {}) },
    },
    overriddenFields,
  };
}

/** Canvas tool names injected into Master sessions, with the level each needs. */
export const TOOL_LEVELS = {
  canvas_read: "L0",
  canvas_card_create: "L1",
  canvas_card_update: "L1",
  canvas_card_remove: "L1",
  canvas_region_update: "L1",
  canvas_section_create: "L1",
  canvas_section_update: "L1",
  canvas_section_remove: "L1",
  workspace_create: "L2",
  dispatch_task: "L2",
  send_to_agent: "L2",
  agent_archive: "L3",
} as const satisfies Record<string, Level>;
export type CanvasToolName = keyof typeof TOOL_LEVELS;

/** Scoped card tools injected into Main / Sub agents when role policies allow workspace card editing. */
export const WORKER_TOOL_NAMES = [
  "workspace_cards_read",
  "workspace_card_create",
  "workspace_card_update",
] as const;
export type WorkerToolName = (typeof WORKER_TOOL_NAMES)[number];
