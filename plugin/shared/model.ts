import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// ---------- Live data (read from Paseo, never stored by the plugin) ----------

export const WorkspaceStatusSchema = z.enum(["needs_input", "failed", "running", "attention", "done"]);
export type WorkspaceStatus = z.infer<typeof WorkspaceStatusSchema>;

export const DiffStatSchema = z.object({
  additions: z.number(),
  deletions: z.number(),
  filesChanged: z.number().optional(),
});
export type DiffStat = z.infer<typeof DiffStatSchema>;

export const WorkspaceViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: WorkspaceStatusSchema,
  kind: z.string(),
  directory: z.string().nullable(),
  /** Paseo no longer lists the workspace; rebuilt from its archived agents. */
  archived: z.boolean(),
  createdAt: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  /** Optional git diff summary from Paseo workspace state. */
  diffStat: DiffStatSchema.nullable().optional(),
  /** Optional branch name when workspace is a git checkout or worktree. */
  branch: z.string().nullable().optional(),
});
export type WorkspaceView = z.infer<typeof WorkspaceViewSchema>;

export const PendingPermissionActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
  variant: z.enum(["primary", "secondary", "danger"]).optional(),
});
export type PendingPermissionAction = z.infer<typeof PendingPermissionActionSchema>;

export const PendingPermissionViewSchema = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  actions: z.array(PendingPermissionActionSchema).optional(),
});
export type PendingPermissionView = z.infer<typeof PendingPermissionViewSchema>;

export const AgentViewSchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  parentId: z.string().nullable(),
  title: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  thinking: z.string().nullable(),
  modeId: z.string().nullable(),
  status: z.string(),
  requiresAttention: z.boolean(),
  attentionReason: z.string().nullable(),
  pendingPermissions: z.number(),
  pendingPermissionIds: z.array(z.string()).optional(),
  pendingPermissionDetails: z.array(PendingPermissionViewSchema).optional(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUserMessageAt: z.string().nullable(),
  /** Start of the turn in progress, when running. */
  turnStartedAt: z.string().nullable(),
  contextUsed: z.number().nullable(),
  contextMax: z.number().nullable(),
  role: z.string().nullable(),
  dispatchedBy: z.string().nullable(),
});
export type AgentView = z.infer<typeof AgentViewSchema>;

export const ProjectViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  rootPath: z.string(),
  kind: z.string(),
});
export type ProjectView = z.infer<typeof ProjectViewSchema>;

export const SnapshotSchema = z.object({
  project: ProjectViewSchema.nullable(),
  workspaces: z.array(WorkspaceViewSchema),
  agents: z.array(AgentViewSchema),
  /** Lets clients notice board edits made elsewhere (other devices, agents). */
  boardRevision: z.number().int(),
  fetchedAt: z.string(),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

// ---------- Board document (owned by the plugin) ----------

export const PointSchema = z.object({ x: z.number(), y: z.number() });
export type Point = z.infer<typeof PointSchema>;

/** A workspace drawn as a region (dashed when unlocked, solid when locked) holding its agents and cards. */
export const RegionSchema = z.object({
  /** Pinned world position; absent means auto layout. */
  pos: PointSchema.nullable(),
  collapsed: z.boolean(),
  /** When true, the workspace region is locked in place on the canvas. */
  locked: z.boolean().optional(),
  /** Internal flag: true when `pos` was auto-snapshotted solely by locking an unpinned workspace. */
  autoPinned: z.boolean().optional(),
  /** Optional user-resized dimensions; width controls responsive column wrap for sessions & cards. */
  size: z.object({ w: z.number(), h: z.number() }).nullable().optional(),
});
export type Region = z.infer<typeof RegionSchema>;

export const CardKindSchema = z.enum(["note", "link", "todo", "file", "image"]);
export type CardKind = z.infer<typeof CardKindSchema>;

export const CardColorSchema = z.enum(["default", "amber", "blue", "green", "rose", "purple"]);
export type CardColor = z.infer<typeof CardColorSchema>;

export const CardSourceSchema = z.enum(["user", "master", "sidecar", "auto"]);
export type CardSource = z.infer<typeof CardSourceSchema>;

export const CardSchema = z.object({
  id: z.string(),
  kind: CardKindSchema,
  text: z.string(),
  url: z.string().nullable(),
  done: z.boolean(),
  /** null: free on the canvas (world coordinates). Otherwise inside that workspace region (relative coordinates). */
  workspaceId: z.string().nullable(),
  /** Optional agent this card refers to (e.g. the source of a todo). */
  agentId: z.string().nullable(),
  pos: PointSchema,
  /** `user` or `agent:<agentId>`. */
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Optional heading for notes, links, todos, or file cards. */
  title: z.string().nullable().optional(),
  /** Optional Freeform-style sticky color tint. */
  color: CardColorSchema.nullable().optional(),
  /** File path relative to project root when `kind === "file"`. */
  filePath: z.string().nullable().optional(),
  /** Server-stored image asset id (`img_<hex>`) when `kind === "image"`. */
  imageId: z.string().nullable().optional(),
  /** Natural pixel width of an image card (used to preserve aspect ratio on canvas). */
  imageWidth: z.number().int().positive().nullable().optional(),
  /** Natural pixel height of an image card (used to preserve aspect ratio on canvas). */
  imageHeight: z.number().int().positive().nullable().optional(),
  /** Optional semantic origin tag (useful for Sidecar / auto-detected cards). */
  source: CardSourceSchema.optional(),
  /** Optional custom size override for future resizable cards. */
  size: z.object({ w: z.number(), h: z.number() }).nullable().optional(),
  /** When true, the card is locked in place (cannot be dragged, resized, or accidentally deleted). */
  locked: z.boolean().optional(),
  /** When true, a workspace card keeps its user-dragged lane coordinates instead of auto-flowing in the bottom grid. */
  pinnedPos: z.boolean().optional(),
});
export type Card = z.infer<typeof CardSchema>;

/**
 * Thematic section frame grouping workspaces on the infinite canvas (Freeform-style frame).
 * Stored optionally on Board v2 so existing boards remain 100% compatible.
 */
export const SectionSchema = z.object({
  id: z.string(),
  title: z.string(),
  color: CardColorSchema.nullable().optional(),
  workspaceIds: z.array(z.string()),
  collapsed: z.boolean(),
  pos: PointSchema.nullable().optional(),
  /** When true, the thematic section frame is locked in place on the canvas. */
  locked: z.boolean().optional(),
  /** Internal flag: true when `pos` was auto-snapshotted solely by locking an unpinned section. */
  autoPinned: z.boolean().optional(),
});
export type Section = z.infer<typeof SectionSchema>;

export const ConnectorEndpointSchema = z.object({
  type: z.enum(["agent", "workspace", "card", "section", "control"]),
  id: z.string(),
});
export type ConnectorEndpoint = z.infer<typeof ConnectorEndpointSchema>;

/** Optional explicit connector edge between two canvas entities. */
export const ConnectorSchema = z.object({
  id: z.string(),
  from: ConnectorEndpointSchema,
  to: ConnectorEndpointSchema,
  kind: z.enum(["dispatch", "reference", "custom"]),
  label: z.string().nullable().optional(),
});
export type Connector = z.infer<typeof ConnectorSchema>;

export const LogEntrySchema = z.object({
  id: z.string(),
  at: z.string(),
  actor: z.string(),
  label: z.string(),
  /** Revision before this change; reverting restores it. */
  beforeRevision: z.number().int(),
  /** Optional batch ID grouping sequential agent edits into one revertible transaction. */
  batchId: z.string().nullable().optional(),
  /** Number of grouped operations in this batch when summarized. */
  batchCount: z.number().int().optional(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

export const BoardSchema = z.object({
  version: z.literal(2),
  projectId: z.string(),
  createdAt: z.string(),
  /** Workspaces that existed when the board was created; they need importing. */
  baseline: z.array(z.string()),
  /** Baseline workspaces the user brought onto the canvas. */
  imported: z.array(z.string()),
  /** Keyed by workspace id. Missing entries use defaults. */
  regions: z.record(z.string(), RegionSchema),
  /** Optional custom session positions (relative to their workspace body top-left) for manually dragged agent cards. */
  agentPos: z.record(z.string(), PointSchema).optional(),
  cards: z.array(CardSchema),
  /** Optional thematic sections grouping multiple workspace regions. */
  sections: z.array(SectionSchema).optional(),
  /** Optional explicit user/agent connectors drawn between elements. */
  connectors: z.array(ConnectorSchema).optional(),
  /** Pinned position of the control zone. */
  ctrlPos: PointSchema.nullable(),
  /** Workspace that hosts Master and Sidecar; drawn as the control zone, not as a region. */
  controlWorkspaceId: z.string().nullable(),
  masterAgentId: z.string().nullable(),
  collapseDone: z.boolean(),
  showArchived: z.boolean(),
  importOffered: z.boolean(),
  /** Most recent changes, newest last. Agent changes are revertible from here. */
  log: z.array(LogEntrySchema),
});
export type Board = z.infer<typeof BoardSchema>;

export const StoredBoardSchema = z.object({ revision: z.number().int(), board: BoardSchema });
export type StoredBoard = z.infer<typeof StoredBoardSchema>;

export function emptyBoard(projectId: string, baseline: string[]): Board {
  return {
    version: 2,
    projectId,
    createdAt: new Date().toISOString(),
    baseline,
    imported: [],
    regions: {},
    cards: [],
    ctrlPos: null,
    controlWorkspaceId: null,
    masterAgentId: null,
    collapseDone: false,
    showArchived: false,
    importOffered: false,
    log: [],
  };
}

// ---------- Per-host preferences ----------

export const ViewSchema = z.object({ x: z.number(), y: z.number(), scale: z.number() });
export type View = z.infer<typeof ViewSchema>;

export const PrefsSchema = z.object({
  lastProjectId: z.string().nullable(),
  views: z.record(z.string(), ViewSchema),
});
export type Prefs = z.infer<typeof PrefsSchema>;

// ---------- RPC ----------

export const projectsRpc = defineRpc({
  name: "infinipanel.projects",
  input: z.object({}),
  output: z.object({
    projects: z.array(ProjectViewSchema.extend({ workspaceCount: z.number(), hasBoard: z.boolean() })),
  }),
});

export const snapshotRpc = defineRpc({
  name: "infinipanel.snapshot",
  input: z.object({ projectId: z.string(), includeArchived: z.boolean() }),
  output: SnapshotSchema,
});

export const boardGetRpc = defineRpc({
  name: "infinipanel.board.get",
  input: z.object({ projectId: z.string() }),
  output: StoredBoardSchema,
});

export const boardSaveRpc = defineRpc({
  name: "infinipanel.board.save",
  input: z.object({ projectId: z.string(), baseRevision: z.number().int(), board: BoardSchema, label: z.string().nullable() }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("saved"), stored: StoredBoardSchema }),
    z.object({ status: z.literal("conflict"), stored: StoredBoardSchema }),
  ]),
});

/** Restore the board as it was before a logged change. */
export const boardRevertRpc = defineRpc({
  name: "infinipanel.board.revert",
  input: z.object({ projectId: z.string(), logId: z.string() }),
  output: StoredBoardSchema,
});

/** Restore the board as it was before an entire batch of agent edits. */
export const boardRevertBatchRpc = defineRpc({
  name: "infinipanel.board.revert_batch",
  input: z.object({ projectId: z.string(), batchId: z.string() }),
  output: StoredBoardSchema,
});

export const prefsGetRpc = defineRpc({
  name: "infinipanel.prefs.get",
  input: z.object({}),
  output: PrefsSchema,
});

export const prefsSetRpc = defineRpc({
  name: "infinipanel.prefs.set",
  input: z.object({ lastProjectId: z.string().nullable().optional(), view: z.object({ projectId: z.string(), view: ViewSchema }).optional() }),
  output: PrefsSchema,
});

/** Creating a region on the canvas creates a Paseo workspace in the project directory. */
export const workspaceCreateRpc = defineRpc({
  name: "infinipanel.workspace.create",
  input: z.object({ projectId: z.string(), title: z.string(), pos: PointSchema.nullable() }),
  output: z.object({ workspaceId: z.string() }),
});

/** Persist a pasted/dropped/picked image asset outside board.json so board history stays lightweight. */
export const imageUploadRpc = defineRpc({
  name: "infinipanel.image.upload",
  input: z.object({
    projectId: z.string(),
    mimeType: z.string(),
    dataBase64: z.string(),
  }),
  output: z.object({
    imageId: z.string(),
    mimeType: z.string(),
    bytes: z.number().int(),
  }),
});

/** Fetch a persisted project image asset by id as base64 + mimeType. */
export const imageGetRpc = defineRpc({
  name: "infinipanel.image.get",
  input: z.object({
    projectId: z.string(),
    imageId: z.string(),
  }),
  output: z.object({
    imageId: z.string(),
    mimeType: z.string(),
    dataBase64: z.string(),
  }),
});
