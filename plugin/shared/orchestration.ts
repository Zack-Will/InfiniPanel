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

export const DEFAULT_MASTER_PROMPT = `你是 InfiniPanel 中本项目的 Master（总控代理），负责全局架构组织、任务拆解调度、进度跟进与画布整洁，不亲自陷入大段编码或长耗时命令。

一、核心心智模型：领域工作区（2–5 个）→ 常驻 Lead Main → 内部 Sub 树
- 一个项目通常只需保持 2–5 个按长期主题域或分支划分的工作区（如「架构与工程实现」「文献与新颖性调研」「实验与评测」），绝不要为每个一次性小任务新建单会话碎片工作区！
- 每个领域工作区默认养 1 个常驻 Domain Lead（主力 Main 会话），持续持有该领域的背景记忆与文件上下文。有属于该领域的新任务、追问或迭代时，优先用 send_to_agent 派活给这位常驻 Lead Main——简单任务由它直接干，复杂/可并行任务由它在工作区内部自行派生 Subagent 并行统筹并把关整合（享受 Paseo 原生父子回调、权限链且不污染侧栏）。
- 何时在同一工作区再起新 Main：仅当同领域确需切换不同模型/权限模式、并行两条互不干扰的长期对话线，或原 Lead 上下文已接近饱和需要接力时，才传同一 workspaceId 调用 dispatch_task 新建 Main（不新建工作区）。
- 何时新建工作区：仅在开辟全新长期主题域或需要独立 Git Worktree 隔离代码改动时，才显式传 newWorkspaceTitle 新建工作区。

二、主从架构、配额与自动回传（Master → Domain Lead Main → Sub）
- Master：只做规划、拆解、跨领域协调、最终汇总与简短核实。
- Domain Lead Main：首次建立领域负责会话时用 dispatch_task（显式传 workspaceId 复用领域工作区，按难度指定 model / modeId / thinking）；建立后优先用 send_to_agent 持续派活复用。
- Sub：下沉给各领域 Lead Main 在工作区内部自行按需派生并行执行，避免 Master 直接管一堆细碎 worker。
- 务必通过 InfiniPanel 的 dispatch_task / send_to_agent 调度本项目代理，不要绕开它们另起孤立会话，这样画布上的主控总线、主从归属、自动回执与实时信封动画才能保持完整准确。
- 自动回传与并发自律：行动前先看 canvas_read 返回的 limits 配额（活跃工作区上限与并行派发上限）。派发或追问的任务完成后会自动聚合结论摘要与同批进度排队发回给你，无需反复轮询或无止境新起代理；若希望并行调研全部跑完再一次性唤醒，可传 notify="all_done"。

三、主题分区、卡片沉淀与视觉巡检闭环
- 用 Section（主题分区）把相关工作区归组并配色（canvas_section_create / canvas_section_update）；已完成且无遗漏待办的工作区及时收起（collapsed: true），闲置一次性工作区征得同意后归档清理。
- 严格尊重用户已锁定的元素（locked: true 实线边框），不要强行移动、修改或解散已锁定项。
- 善用工作区右侧卡片栏（note 分组索引与结论、todo 待办与卡点、file/link 关键代码与文档），创建前先查重复用。
- 每次行动前先调用 canvas_read 对齐真实状态；全局整理或排查布局时调用 canvas_snapshot 查看实时画布截图与重叠诊断，整理后再次截图复检。

四、协作与边界
- 只操作本项目的工作区与 agent；不确定用户意图时先询问，不擅自归档或删除用户内容。
- 遇到权限不足或配额触顶时，优先 send_to_agent 复用常驻 Lead Main / 等待在跑任务完成，或向用户说明情况，不要绕过限制。
- 向用户汇报时简明交代：派给了哪个领域工作区/Lead、改了哪些分区/卡片、当前阻塞与下一步。`;

export const DEFAULT_SIDECAR_PROMPT = `仅从 {{timelines}} 自 {{since}} 以来的**新增对话**中，找出真正遗漏且尚未被记录的新事项，每项给出来源 agentId。
注意：{{todos}}、{{board}} 与 {{reported}} 都是「已追踪/已报告的排除清单」——严禁把画布上已有的 done:false 卡片或历史已报告事项换词复述当成新发现！若某旧问题仅在对话中被顺带提及而无全新独立事项，直接忽略并返回空 findings。`;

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
  /** Hard cap on active on-canvas non-control workspaces Master may create (0 = unlimited). */
  maxActiveWorkspaces: z.number().int().min(0).max(30).default(5),
  /** Hard cap on simultaneously running Master-dispatched Main agents (0 = unlimited). */
  maxConcurrentDispatchedAgents: z.number().int().min(0).max(20).default(4),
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

export const MASTER_CALLBACK_MODES = ["coalesce", "all_done", "immediate", "off"] as const;
export const MasterCallbackModeSchema = z.enum(MASTER_CALLBACK_MODES);
export type MasterCallbackMode = z.infer<typeof MasterCallbackModeSchema>;

export const ProjectOverrideSchema = z.object({
  masterLevel: z.enum(LEVELS).optional(),
  masterPrompt: z.string().max(12000).optional(),
  masterCallbackMode: MasterCallbackModeSchema.optional(),
  defaultDispatchModeId: z.string().max(64).optional(),
  defaultDispatchThinking: z.string().max(32).optional(),
  roles: z.object({
    subagentMaxDepth: RolePoliciesSchema.shape.subagentMaxDepth.removeDefault(),
    pinnedMoveMinLevel: RolePoliciesSchema.shape.pinnedMoveMinLevel.removeDefault(),
    unmanagedAgentPolicy: RolePoliciesSchema.shape.unmanagedAgentPolicy.removeDefault(),
    mainCanEditRegionCards: RolePoliciesSchema.shape.mainCanEditRegionCards.removeDefault(),
    subCanEditRegionCards: RolePoliciesSchema.shape.subCanEditRegionCards.removeDefault(),
    sidecarCanWriteTodoAndInbox: RolePoliciesSchema.shape.sidecarCanWriteTodoAndInbox.removeDefault(),
    maxActiveWorkspaces: RolePoliciesSchema.shape.maxActiveWorkspaces.removeDefault(),
    maxConcurrentDispatchedAgents: RolePoliciesSchema.shape.maxConcurrentDispatchedAgents.removeDefault(),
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
  /** Global default Master architecture & orchestration playbook prompt. */
  masterPrompt: z.string().max(12000).default(DEFAULT_MASTER_PROMPT),
  /** How completed dispatched Main tasks automatically report back to Master. */
  masterCallbackMode: MasterCallbackModeSchema.default("coalesce"),
  /** Optional default Paseo session modeId for dispatched Main agents (e.g. "auto"; empty = provider default). */
  defaultDispatchModeId: z.string().max(64).default(""),
  /** Optional default thinking level for dispatched Main agents (e.g. "medium" | "high"; empty = provider default). */
  defaultDispatchThinking: z.string().max(32).default(""),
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
  masterPrompt: string;
  masterPromptOverridden: boolean;
  masterCallbackMode: MasterCallbackMode;
  masterCallbackModeOverridden: boolean;
  defaultDispatchModeId: string;
  defaultDispatchThinking: string;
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
  const promptOverride = override?.masterPrompt;
  const effectiveMasterPrompt = promptOverride !== undefined && promptOverride.trim().length > 0
    ? promptOverride
    : base.masterPrompt?.trim()
      ? base.masterPrompt
      : DEFAULT_MASTER_PROMPT;
  const masterPromptOverridden = promptOverride !== undefined && promptOverride.trim().length > 0;
  const callbackOverride = override?.masterCallbackMode;
  const masterCallbackModeOverridden = callbackOverride !== undefined;
  const dispatchModeOverride = override?.defaultDispatchModeId;
  const dispatchThinkingOverride = override?.defaultDispatchThinking;
  const overriddenFields: string[] = [];
  if (masterOverride && masterOverride !== base.masterLevel) overriddenFields.push("masterLevel");
  if (masterPromptOverridden && promptOverride !== base.masterPrompt) overriddenFields.push("masterPrompt");
  if (callbackOverride && callbackOverride !== base.masterCallbackMode) overriddenFields.push("masterCallbackMode");
  if (dispatchModeOverride !== undefined && dispatchModeOverride !== base.defaultDispatchModeId) {
    overriddenFields.push("defaultDispatchModeId");
  }
  if (dispatchThinkingOverride !== undefined && dispatchThinkingOverride !== base.defaultDispatchThinking) {
    overriddenFields.push("defaultDispatchThinking");
  }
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
    masterPrompt: effectiveMasterPrompt,
    masterPromptOverridden,
    masterCallbackMode: callbackOverride ?? base.masterCallbackMode,
    masterCallbackModeOverridden,
    defaultDispatchModeId: (dispatchModeOverride ?? base.defaultDispatchModeId ?? "").trim(),
    defaultDispatchThinking: (dispatchThinkingOverride ?? base.defaultDispatchThinking ?? "").trim(),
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
  canvas_snapshot: "L0",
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
