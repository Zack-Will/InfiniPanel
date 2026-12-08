import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { PendingPermissionActionSchema } from "./model";

/**
 * Orchestration RPC contracts for InfiniPanel.
 *
 * The client UI already consumes every RPC in this file and gracefully adapts
 * based on `capabilitiesRpc` and per-response `implemented` flags.
 * See `plugin/BACKEND_HANDOFF.md` for full server implementation guidance.
 */

// ---------- Capability discovery ----------

export const CapabilitiesSchema = z.object({
  master: z.boolean(),
  masterOrganize: z.boolean(),
  masterDispatch: z.boolean(),
  sidecar: z.boolean(),
  inbox: z.boolean(),
  inboxPersistence: z.boolean(),
  sectionsTools: z.boolean(),
  workspaceDiffStats: z.boolean(),
  realtimeSubscription: z.boolean().default(false),
  permissionQuickApprove: z.boolean().default(false),
  workerCardTools: z.boolean().default(false),
  batchUndo: z.boolean().default(false),
});
export type Capabilities = z.infer<typeof CapabilitiesSchema>;

export const capabilitiesRpc = defineRpc({
  name: "infinipanel.capabilities",
  input: z.object({}),
  output: CapabilitiesSchema,
});

// ---------- Sidecar inspection ----------

export const SidecarRunStateSchema = z.enum(["idle", "running", "error", "disabled", "unavailable"]);
export type SidecarRunState = z.infer<typeof SidecarRunStateSchema>;

export const SidecarFindingSchema = z.object({
  id: z.string(),
  title: z.string(),
  detail: z.string(),
  severity: z.enum(["info", "warn", "action"]).default("action"),
  workspaceId: z.string().nullable().default(null),
  agentId: z.string().nullable().default(null),
  sourceLabel: z.string().nullable().default(null),
  createdCardId: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type SidecarFinding = z.infer<typeof SidecarFindingSchema>;

export const SidecarReportSchema = z.object({
  id: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  trigger: z.enum(["interval", "activity_debounce", "manual"]),
  status: z.enum(["running", "completed", "failed"]),
  summary: z.string(),
  inspectedAgents: z.number().int(),
  findings: z.array(SidecarFindingSchema),
  error: z.string().nullable().default(null),
});
export type SidecarReport = z.infer<typeof SidecarReportSchema>;

export const SidecarStatusSchema = z.object({
  enabled: z.boolean(),
  state: SidecarRunStateSchema,
  lastRunAt: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  lastFindingCount: z.number().int(),
  lastError: z.string().nullable(),
  /** Whether the connected host implements Sidecar patrols. */
  implemented: z.boolean(),
});
export type SidecarStatus = z.infer<typeof SidecarStatusSchema>;

export const sidecarStatusRpc = defineRpc({
  name: "infinipanel.sidecar.status",
  input: z.object({ projectId: z.string() }),
  output: SidecarStatusSchema,
});

export const sidecarRunNowRpc = defineRpc({
  name: "infinipanel.sidecar.run_now",
  input: z.object({
    projectId: z.string(),
    /** Optional subset of workspace IDs to inspect. Omit to follow project settings. */
    workspaceIds: z.array(z.string()).optional(),
  }),
  output: z.object({
    accepted: z.boolean(),
    runId: z.string().nullable(),
    findingsCount: z.number().int(),
    summary: z.string(),
    implemented: z.boolean(),
  }),
});

export const sidecarReportsRpc = defineRpc({
  name: "infinipanel.sidecar.reports",
  input: z.object({
    projectId: z.string(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  output: z.object({
    reports: z.array(SidecarReportSchema),
    implemented: z.boolean(),
  }),
});

// ---------- Unified Inbox ----------

export const InboxItemKindSchema = z.enum([
  "permission_required",
  "agent_error",
  "agent_finished",
  "sidecar_finding",
  "board_change",
  "master_summary",
]);
export type InboxItemKind = z.infer<typeof InboxItemKindSchema>;

export const InboxItemSchema = z.object({
  id: z.string(),
  kind: InboxItemKindSchema,
  title: z.string(),
  detail: z.string(),
  createdAt: z.string(),
  read: z.boolean(),
  workspaceId: z.string().nullable().default(null),
  agentId: z.string().nullable().default(null),
  cardId: z.string().nullable().default(null),
  logId: z.string().nullable().default(null),
  batchId: z.string().nullable().optional(),
  batchCount: z.number().int().optional(),
  permissionRequestId: z.string().nullable().optional(),
  permissionActions: z.array(PendingPermissionActionSchema).optional(),
  /** Available quick actions for this item. */
  actions: z.array(z.enum(["open_agent", "locate", "revert", "convert_to_todo", "send_to_master", "dismiss"])).default([]),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export const inboxListRpc = defineRpc({
  name: "infinipanel.inbox.list",
  input: z.object({
    projectId: z.string(),
    includeRead: z.boolean().optional(),
  }),
  output: z.object({
    items: z.array(InboxItemSchema),
    unreadCount: z.number().int(),
    implemented: z.boolean(),
  }),
});

export const inboxMarkReadRpc = defineRpc({
  name: "infinipanel.inbox.mark_read",
  input: z.object({
    projectId: z.string(),
    itemIds: z.union([z.literal("all"), z.array(z.string())]),
  }),
  output: z.object({
    unreadCount: z.number().int(),
  }),
});

export const inboxActionRpc = defineRpc({
  name: "infinipanel.inbox.action",
  input: z.object({
    projectId: z.string(),
    itemId: z.string(),
    action: z.enum(["convert_to_todo", "send_to_master", "dismiss", "revert"]),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string().nullable().optional(),
    createdCardId: z.string().nullable().optional(),
  }),
});

// ---------- Master quick orchestration ----------

export const masterOrganizeRpc = defineRpc({
  name: "infinipanel.master.organize",
  input: z.object({
    projectId: z.string(),
    mode: z.enum(["tidy_topics", "collapse_done", "summarize"]),
    instruction: z.string().max(2000).optional(),
  }),
  output: z.object({
    accepted: z.boolean(),
    agentId: z.string().nullable(),
    message: z.string(),
    implemented: z.boolean(),
  }),
});

export const masterDispatchRpc = defineRpc({
  name: "infinipanel.master.dispatch",
  input: z.object({
    projectId: z.string(),
    task: z.string().min(1).max(20000),
    title: z.string().max(80).optional(),
    workspaceId: z.string().optional(),
    newWorkspaceTitle: z.string().max(80).optional(),
    model: z.string().optional(),
    /** When true, route through Master; when false, spawn a Main agent directly in the workspace. */
    viaMaster: z.boolean().default(true),
  }),
  output: z.object({
    accepted: z.boolean(),
    agentId: z.string().nullable(),
    workspaceId: z.string().nullable(),
    delegatedToMaster: z.boolean(),
    message: z.string(),
    implemented: z.boolean(),
  }),
});

// ---------- Realtime event stream & Quick Permission Approval ----------

export const BoardEventSchema = z.object({
  kind: z.enum(["board", "snapshot", "inbox", "sidecar"]),
  projectId: z.string(),
  revision: z.number().int().optional(),
  at: z.string(),
});
export type BoardEvent = z.infer<typeof BoardEventSchema>;

export const boardEventsSub = defineSubscription({
  name: "infinipanel.board.events",
  input: z.object({ projectId: z.string() }),
  event: BoardEventSchema,
});

export const permissionRespondRpc = defineRpc({
  name: "infinipanel.permission.respond",
  input: z.object({
    projectId: z.string(),
    agentId: z.string(),
    requestId: z.string(),
    behavior: z.enum(["allow", "deny"]),
    selectedActionId: z.string().optional(),
    message: z.string().max(500).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string().nullable().optional(),
  }),
});
