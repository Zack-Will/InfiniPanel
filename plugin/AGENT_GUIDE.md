# InfiniPanel Agent 使用指引（Master / Main / Sub / Sidecar）

本文件面向在 InfiniPanel 管理的 Paseo 项目中协作的各类 Agent，以及维护插件提示词和技能的开发者。完整的可分发 Agent Skill 位于仓库根目录的 [`skills/infinipanel/SKILL.md`](../skills/infinipanel/SKILL.md)。

---

## 1. 角色分工速查

| 角色 | 工具集合 | 自动注入条件 | 核心职责 |
| --- | --- | --- | --- |
| **Master** | 12 个 `canvas_*` / 编排工具 | `infinipanel.role=master` + `infinipanel.project=<projectId>` + 项目已有画布 + `cwd` 在项目内 | 拆解目标、派发 Main、用主题分区与卡片维护全局视图、汇总进展 |
| **Main / Sub** | 3 个工作区卡片工具（`workspace_cards_read` / `workspace_card_create` / `workspace_card_update`） | 活跃画布工作区内的交互式会话 + 设置开启 `mainCanEditRegionCards` / `subCanEditRegionCards` | 读取所属工作区待办、完成后勾选 `done`、挂载关键产出 `file` / `link` / `note` 卡片 |
| **Sidecar** | 只读巡检（禁止调写工具） | `infinipanel.role=sidecar` | 按防抖/定时/手动触发巡检近期对话，输出带证据引用的去重 JSON 发现 |

> 插件在 `agent.open.before` 中已自动通过 `appendSystemPrompt` 为被注入工具的会话附加极简画布指引；若需要在外部 Agent（如 Antigravity / Claude Code / Codex）中获得完整规范，加载 `skills/infinipanel/SKILL.md` 即可。

---

## 2. 推荐协作闭环

1. **先读后写**：Master 每次行动前先调 `canvas_read`；Main/Sub 开工前先调 `workspace_cards_read`，避免重复建卡或漏掉用户/Sidecar 已记录的待办。
2. **用分区组织主题，用折叠降噪**：2 个以上同主题工作区用 `canvas_section_create` / `canvas_section_update` 归组；已全部完成且无阻塞的工作区用 `canvas_region_update(collapsed=true)` 收起。
3. **原地更新，不要刷屏**：全局汇总便签保持 1 张并用 `canvas_card_update` 原地更新；工作区产物优先建 `file`（填 `filePath`）和 `link`（填 `url`）卡片。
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
