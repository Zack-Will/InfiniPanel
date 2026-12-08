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
| `server/orchestration.ts` (`capabilitiesRpc`) | 已实现 | `realtimeSubscription`、`permissionQuickApprove`、`workerCardTools`、`batchUndo` 均为 `true` |
| `server/events.ts` | 已实现 | 按项目分发实时更新信号，订阅取消或插件卸载时释放监听 |
| `server/sidecar.ts` | 已实现 | 支持固定间隔、活动防抖和手动巡检。每个项目同一时间运行一轮，复用控制区 Sidecar 会话，原子保存最近 30 份报告及上次运行状态，按配置分发 Inbox、Todo、Master 摘要和 Webhook |
| `server/inbox.ts` | 已实现 | 合并 Paseo 告警、近期画布日志、Sidecar 发现与 Master 汇总。按项目原子持久化推送条目、已读与忽略状态，支持转待办、发给 Master、忽略及撤销 |
| `server/orchestration.ts` (`masterOrganizeRpc`, `masterDispatchRpc`) | 已实现 | 整理提示引导 Master 使用主题分区工具，快捷汇总回合结束后写入 Inbox |
| `server/tools/` | 12 个 Master 工具，3 个工作区卡片工具 | Master 注入整理指引。Main / Sub 在角色开关允许时获得本工作区的卡片工具和使用指引 |
| `server/snapshot.ts` | 已实现 | 透传 `diffStat`、`branch` 与权限请求的展示字段，Inbox 按权限请求 ID 生成通知 |
| `server/store.ts` | 已实现 | 串行提交画布写入并自动归并连续 agent 操作，支持恢复到批次首条操作之前 |

卸载与热加载会清理调度定时器、生命周期 hook、设置订阅和实时监听。Paseo 0.20.1 在 RPC、事件订阅和生命周期 hook 中提供服务器 SDK。插件进程启动后，首次收到相关 RPC、实时订阅或 agent hook 会装载已有项目的定时计划，随后可在界面关闭时继续巡检。完全冷启动后，首个 SDK 上下文到达前没有活动计时器。

`sidecar.run_now` 返回是否已受理及运行 ID。模型调用在后台执行，巡检报告提供最终发现数量与失败原因。指定工作区的手动巡检覆盖项目预设范围，只检查本项目的有效工作区，并保留全项目的回看起点。

---

## 3. RPC 契约总览（`shared/contracts.ts`）

### 3.1 能力发现
- **`infinipanel.capabilities`** (`capabilitiesRpc`)
  - Input: `{}`
  - Output: `{ master, masterOrganize, masterDispatch, sidecar, inbox, inboxPersistence, sectionsTools, workspaceDiffStats, realtimeSubscription, permissionQuickApprove, workerCardTools, batchUndo }`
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

### 3.5 实时更新与快捷审批

`infinipanel.board.events` 接收 `{ projectId }`，推送 `{ kind, projectId, at, revision? }`。画布提交产生 `board`（含 revision），Paseo 生命周期变化产生 `snapshot`，权限及 Inbox 变更产生 `inbox`，巡检进入运行状态及结束时产生 `sidecar`。事件是刷新信号。客户端首次连接和重连时仍需读取当前数据，收到 `board` 时一并刷新依赖画布日志的 Inbox。订阅在 Paseo 的 `signal` 取消时释放。

`infinipanel.permission.respond` 接收 `{ projectId, agentId, requestId, behavior, selectedActionId?, message? }`，返回 `{ ok, message? }`。服务端通过 Paseo 刷新 agent，校验项目归属、归档状态和待处理请求 ID，再提交决策。拒绝理由只随拒绝响应发送。客户端可用 `AgentView.pendingPermissionDetails` 或 `InboxItem.permissionRequestId` 和 `permissionActions` 渲染审批按钮。Paseo 的权限处理 hook 会在决策生效时再通知客户端刷新。

### 3.6 批量撤销

`mutateBoard` 支持可选的 `{ batchId }`，同一 agent 连续操作间隔最多 25 秒时自动复用同一批次。Inbox 合并同批次的日志，以最新日志为通知标识，显示累计操作数并提供整批撤销。

`infinipanel.board.revert_batch` 接收 `{ projectId, batchId }`，返回 `StoredBoard`。撤销恢复为批次最早操作之前的整个画布快照，包含后续画布变更的回退，保留当前日志并追加撤销记录。历史仍保留最近 40 份，起始日志或历史版本超出保留范围时拒绝撤销。

### 3.7 Main / Sub 工作区卡片工具

交互会话的工作区须属于已有画布项目、已显示在画布上、处于活跃状态且位于控制区之外，会话 cwd 须位于项目目录内。工具通过父 agent 标签区分 Main 和 Sub，分别执行 `mainCanEditRegionCards` 和 `subCanEditRegionCards`，每次执行重新检查身份、工作区及当前开关。

`workspace_cards_read` 返回当前工作区卡片及待办。`workspace_card_create` 支持 `note`、`todo`、`link`、`file`，自动记录工作区、agent 和 `source: "auto"`。`workspace_card_update` 只修改本工作区卡片的 `text`、`title`、`done`、`url`、`filePath`、`color`。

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
- `LogEntry`:
  - `batchId?: string | null`
  - `batchCount?: number`（截至该日志的累计操作数）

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
npx -y tsx@4.19.2 --test test/realtime-and-worker.test.ts
paseo plugin reload infinipanel && paseo plugin ls infinipanel
paseo plugin logs infinipanel
```
