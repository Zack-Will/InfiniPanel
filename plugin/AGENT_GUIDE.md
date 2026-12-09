# InfiniPanel Agent 使用指引（Master / Main / Sub / Sidecar）

本文件面向在 InfiniPanel 管理的 Paseo 项目中协作的各类 Agent，以及维护插件提示词和技能的开发者。完整的可分发 Agent Skill 位于仓库根目录的 [`skills/infinipanel/SKILL.md`](../skills/infinipanel/SKILL.md)。

---

## 1. 角色分工速查

| 角色 | 工具集合 | 自动注入条件 | 核心职责 |
| --- | --- | --- | --- |
| **Master** | 13 个 `canvas_*` / 编排工具（含 `canvas_snapshot`） | `infinipanel.role=master` + `infinipanel.project=<projectId>` + 项目已有画布 + `cwd` 在项目内 | 拆解目标、在 2–5 个长期领域工作区中复用常驻 Lead Main（`send_to_agent` / `dispatch_task`）、用主题分区与卡片维护全局视图、视觉巡检与汇总进展 |
| **Main / Sub** | 3 个工作区卡片工具（`workspace_cards_read` / `workspace_card_create` / `workspace_card_update`）+ 被派发 Main 专属 `report_to_master` | 活跃画布工作区内的交互式会话 + 设置开启 `mainCanEditRegionCards` / `subCanEditRegionCards`（`report_to_master` 仅注入由 Master 派发的 Main） | 作为领域工作区负责人（Domain Lead Main）直接完成任务或派生 Subagent 并行统筹；读写工作区待办与产出卡片；长任务卡点/阶段进展可调用 `report_to_master`（回合结束后亦会自动回传 Master） |
| **Sidecar** | 只读巡检（禁止调写工具） | `infinipanel.role=sidecar` | 按防抖/定时/手动触发巡检近期对话，输出带证据引用的去重 JSON 发现 |

> 插件在 `agent.open.before` 中已自动通过 `appendSystemPrompt` 为被注入工具的会话附加极简画布指引；若需要在外部 Agent（如 Antigravity / Claude Code / Codex）中获得完整规范，加载 `skills/infinipanel/SKILL.md` 即可。

---

## 2. 推荐协作闭环

1. **先读后写 + 视觉巡检**：Master 每次行动前先调 `canvas_read`（留意返回的 `limits` 活跃工作区上限与并行派发上限），整理布局或排查重叠时配合 `canvas_snapshot` 查看真实画布截图；Main/Sub 开工前先调 `workspace_cards_read`，避免重复建卡或漏掉待办。
2. **领域工作区 + 常驻 Lead Main + Sub 树**：一个项目保持 2–5 个长期领域工作区，每个领域工作区默认养 1 个常驻 Domain Lead（Main），同类任务优先用 `send_to_agent` 复用，由 Lead 自己直干或在工作区内部派生 Subagent 并行统筹；仅开辟全新长期主题域或需要独立 Git Worktree 隔离改动时才新建工作区。
3. **自动回传与防刷屏**：派发或追问的 Main 完成后会自动聚合结论摘要与同批兄弟进度队列回传 Master（长任务中途遇卡点可调 `report_to_master`）；全局汇总便签保持 1 张并用 `canvas_card_update` 原地更新；工作区产物优先建 `file`（填 `filePath`）和 `link`（填 `url`）卡片。
4. **尊重用户固定与权限分级**：遇权限不足（`L0–L4` 或 `pinnedMoveMinLevel`）时直接告知用户所需级别，不绕过；Master 连续多步整理会自动合并为同一 `batchId`，用户在画布或 Inbox 中可一键「整批撤销」。
5. **画布驾驶舱联动**：用户在画布点任意 agent 卡片会在右侧滑出内嵌对话抽屉，并在 Inbox / 抽屉顶部直接审批权限；因此发起权限请求或汇报进展时尽量保持标题和说明清晰简短。

---

## 3. 卡片配色语义约定

- `amber`（暖黄）：待确认、提醒、截止时间、Sidecar 巡检发现
- `blue`（海蓝）：方案设计、架构说明、关键链接
- `green`（青绿）：已验证结论、已完成产出文件
- `rose`（玫红）：阻塞项、严重 Bug、紧急事项
- `purple`（靛紫）：调研笔记、灵感草稿
- `default`（中性）：常规记录
