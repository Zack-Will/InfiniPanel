# InfiniPanel 后端交接说明（Backend Handoff Spec）

本文档记录 InfiniPanel 前后端共用的 RPC 契约、Settings 字段和后端能力。

---

## 1. 共享契约位置

| 文件 | 作用 |
| --- | --- |
| `shared/model.ts` | Board v2 文档结构（向后兼容 v1/v2）、实时快照 `Snapshot`、画布基础 RPC |
| `shared/orchestration.ts` | Agent 标签、Master 权限级别 `L0–L4`、`orchestrationSettings`（全局 + 项目级覆盖，含角色策略与 Sidecar 完整配置） |
| `shared/contracts.ts` | 后端功能的 Zod RPC 契约（能力发现、Sidecar 巡检、统一 Inbox、Master 快捷整理/派发） |

---

## 2. 服务端模块与实现状态

| 模块 | 当前状态 | 实现 |
| --- | --- | --- |
| `server/orchestration.ts` (`capabilitiesRpc`) | 已实现 | `sidecar`、`inboxPersistence`、`sectionsTools` 均为 `true` |
| `server/sidecar.ts` | 已实现 | 支持固定间隔、活动防抖和手动巡检。每个项目同一时间运行一轮，复用控制区 Sidecar 会话，原子保存最近 30 份报告及上次运行状态，按配置分发 Inbox、Todo、Master 摘要和 Webhook |
| `server/inbox.ts` | 已实现 | 合并 Paseo 告警、近期画布日志、Sidecar 发现与 Master 汇总。按项目原子持久化推送条目、已读与忽略状态，支持转待办、发给 Master、忽略及撤销 |
| `server/orchestration.ts` (`masterOrganizeRpc`, `masterDispatchRpc`) | 已实现 | 整理提示引导 Master 使用主题分区工具，快捷汇总回合结束后写入 Inbox |
| `server/tools/` | 12 个 Master 工具 | `canvas_read` 返回分区，支持创建、更新、解散。区域与分区的既有固定位置由项目 `pinnedMoveMinLevel` 约束。Sidecar 按项目设置写入 Todo 与 Inbox |
| `server/snapshot.ts` | 已实现 | 透传 `diffStat` 与 `branch`，Inbox 使用权限请求 ID 区分不同批次的告警 |

卸载与热加载会清理调度定时器和设置订阅。Paseo 0.20.1 在 RPC 和生命周期 hook 中提供服务器 SDK。插件进程启动后，首次收到画布 RPC 或 agent hook 会装载已有项目的定时计划，随后可在界面关闭时继续巡检。完全冷启动后，首个 SDK 上下文到达前没有活动计时器。

`sidecar.run_now` 返回是否已受理及运行 ID。模型调用在后台执行，巡检报告提供最终发现数量与失败原因。指定工作区的手动巡检覆盖项目预设范围，只检查本项目的有效工作区，并保留全项目的回看起点。

---

## 3. RPC 契约总览（`shared/contracts.ts`）

### 3.1 能力发现
- **`infinipanel.capabilities`** (`capabilitiesRpc`)
  - Input: `{}`
  - Output: `{ master, masterOrganize, masterDispatch, sidecar, inbox, inboxPersistence, sectionsTools, workspaceDiffStats }`
  - 前端可根据能力标记切换提示与交互状态。

### 3.2 Sidecar 巡检
- **`infinipanel.sidecar.status`** (`sidecarStatusRpc`)
  - Input: `{ projectId }`
  - Output: `{ enabled, state: "idle" | "running" | "error" | "disabled" | "unavailable", lastRunAt, nextRunAt, lastFindingCount, lastError, implemented }`
  - 展示在画布控制区 Sidecar 卡片与大纲顶部摘要中。
- **`infinipanel.sidecar.run_now`** (`sidecarRunNowRpc`)
  - Input: `{ projectId, workspaceIds? }`
  - Output: `{ accepted, runId, findingsCount, summary, implemented }`
  - 对应控制区和巡检报告面板的「立即巡检」按钮。
- **`infinipanel.sidecar.reports`** (`sidecarReportsRpc`)
  - Input: `{ projectId, limit? }`
  - Output: `{ reports: SidecarReport[], implemented }`
  - 对应 Inbox 抽屉的「巡检报告」标签页。

### 3.3 统一 Inbox
- **`infinipanel.inbox.list`** (`inboxListRpc`)
  - Input: `{ projectId, includeRead? }`
  - Output: `{ items: InboxItem[], unreadCount, implemented }`
  - `InboxItem.kind`: `"permission_required" | "agent_error" | "agent_finished" | "sidecar_finding" | "board_change" | "master_summary"`
  - `InboxItem.actions`: 控制每条通知渲染哪些操作按钮（`"open_agent" | "locate" | "revert" | "convert_to_todo" | "send_to_master" | "dismiss"`）。
- **`infinipanel.inbox.mark_read`** (`inboxMarkReadRpc`)
  - Input: `{ projectId, itemIds: "all" | string[] }`
  - Output: `{ unreadCount }`
- **`infinipanel.inbox.action`** (`inboxActionRpc`)
  - Input: `{ projectId, itemId, action: "convert_to_todo" | "send_to_master" | "dismiss" | "revert" }`
  - Output: `{ ok, message?, createdCardId? }`

### 3.4 Master 快捷编排
- **`infinipanel.master.organize`** (`masterOrganizeRpc`)
  - Input: `{ projectId, mode: "tidy_topics" | "collapse_done" | "summarize", instruction? }`
  - Output: `{ accepted, agentId, message, implemented }`
- **`infinipanel.master.dispatch`** (`masterDispatchRpc`)
  - Input: `{ projectId, task, title?, workspaceId?, newWorkspaceTitle?, model?, viaMaster: boolean }`
  - Output: `{ accepted, agentId, workspaceId, delegatedToMaster, message, implemented }`

---

## 4. 已持久化的 Settings 字段（`shared/orchestration.ts`）

前端已注册「设置 → 插件 → InfiniPanel」以及画布控制区的项目级覆盖弹窗，读写统一的 `orchestrationSettings`（`id: "orchestration"`, `scope: "host"`, `version: 1`）：

- `masterLevel`: 全局默认权限（`L0`–`L4`，默认 `L2`）
- `projectMasterLevels`: 旧版按项目权限覆盖（继续向后兼容）
- `roles`:
  - `subagentMaxDepth` (`1..6`, 默认 `2`)
  - `pinnedMoveMinLevel` (`L0..L4`, 默认 `L3`)
  - `unmanagedAgentPolicy` (`"auto_main_manual" | "inbox_tray"`)
  - `mainCanEditRegionCards` / `subCanEditRegionCards` / `sidecarCanWriteTodoAndInbox`
- `sidecar`:
  - `enabled`, `trigger` (`"interval" | "activity_debounce" | "manual"`), `intervalMinutes`, `debounceMinutes`
  - `lookbackMode` (`"since_last" | "hours"`), `lookbackHours`
  - `scope` (`"active_and_recent" | "selected_sections" | "all"`), `sectionIds`
  - `model`, `thinking`, `maxAgentsPerRun`, `maxTurnsPerAgent`
  - `promptTemplate`（模板变量：`{{todos}}`, `{{timelines}}`, `{{since}}`, `{{board}}`）
  - `outputs`: `{ inbox, todo, notifyMaster, webhook, webhookUrl }`
- `projectOverrides[projectId]`: 覆盖单个项目的 `masterLevel`、`roles`（部分字段）与 `sidecar`（部分字段）。

服务端直接调用 `effectiveProjectOrchestration(settings, projectId)` 即可拿到合并后的最终生效配置。

---

## 5. Board v2 新增可选字段（100% 兼容已有存档）

- `Card`:
  - `kind`: 新增 `"file"`（共 `"note" | "link" | "todo" | "file"`）
  - `title?: string | null`
  - `color?: "default" | "amber" | "blue" | "green" | "rose" | "purple" | null`
  - `filePath?: string | null`
  - `source?: "user" | "master" | "sidecar" | "auto"`
  - `size?: { w: number; h: number } | null`
- `Board`:
  - `sections?: Section[]`（主题分组框：`{ id, title, color?, workspaceIds, collapsed, pos? }`）
  - `connectors?: Connector[]`（自由连线预留字段）

后端工具（例如 Sidecar 创建待办时）只需在新建 `Card` 时写入 `source: "sidecar"`、`color: "amber"` 与可选 `agentId`，前端会自动渲染橙色边框、`Sidecar` 徽章以及选中卡片时的引用连线。

---

## 6. 验证命令

```bash
cd plugin
npm run typecheck
npx -y tsx@4.19.2 test/layout.test.ts
npx -y tsx@4.19.2 test/store.test.ts
npx -y tsx@4.19.2 test/orchestration.test.ts
npx -y tsx@4.19.2 test/contracts.test.ts
npx -y tsx@4.19.2 test/sidecar.test.ts
npx -y tsx@4.19.2 test/inbox.test.ts
paseo plugin reload infinipanel && paseo plugin ls infinipanel
paseo plugin logs infinipanel
```
