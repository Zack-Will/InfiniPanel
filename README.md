# InfiniPanel

InfiniPanel is a [Paseo](https://paseo.sh) plugin that gives every project an infinite Freeform-style canvas alongside an outline view — bringing workspaces, Main/Sub agent trees, Markdown sticky notes, aggregated todos, embedded agent chat, Master orchestration, and Sidecar patrols onto one live board.

> **Version:** `v0.2.0` · **Requires:** Paseo `>= 0.20.0` (Web, Electron, iOS, Android) · **Languages:** English & 简体中文

![InfiniPanel Canvas](plugin/assets/screenshot-canvas-en.png)

## Features

### Infinite Canvas & Outline View
- **Workspace regions & agent trees**: Active workspaces appear as dashed regions with their Main → Sub agent hierarchies, live turn status, context usage, diff stats, and an independent per-workspace archived-session toggle (`+N 归档`).
- **Thematic sections**: Group related workspaces into collapsible, color-coded Freeform sections.
- **Official model icons**: Bundled 32 official vendor SVG marks (Claude, OpenAI, Google Gemini/Gemma, DeepSeek, Qwen, Grok, Kimi, Z.ai/GLM, MiniMax, Doubao, Meta Llama, Mistral, and more) with automatic fallback to Paseo's native `ProviderIcon`.
- **Freeform editing**: Floating creation dock (click or drag onto canvas), marquee multi-select (`Shift` + drag or Select tool) with batch align / stack / recolor / delete, custom connectors between cards and workspaces, and corner drag-resizing.
- **Archive zone isolation**: Expanding the Archive zone shows archived workspaces without leaking archived sessions into active workspaces.

### Markdown Sticky Notes & Todo Hub
- **Cross-platform Markdown sticky notes**: Native React Native renderer supporting headings, bold/italic/strikethrough, inline code, fenced code blocks, blockquotes, tables, clickable links, and interactive `- [ ]` / `- [x]` checkboxes directly on the canvas.
- **Edit & live preview**: Double-click any note for inline multiline editing, or open the card modal for an **Edit / Preview** switcher with a quick Markdown syntax toolbar.
- **Overflow fade & hover expand**: Tall workspace-anchored notes clip cleanly above the workspace footer divider with a bottom gradient fade and smoothly expand on hover (or tap-select on touch devices).
- **Aggregated Todo Hub (`待办总览`)**: Floating panel combining standalone Todo cards and Markdown tasks embedded inside sticky notes, grouped by workspace / free canvas, with live progress, direct checkbox toggling, and one-click jump & highlight (automatically expanding collapsed regions when needed).

### Cockpit Chat, Permissions, Inbox & Multi-Agent Orchestration
- **Resizable embedded chat drawer**: Click any agent to open `<AgentChat />` in a smooth drag-resizable right drawer (`340–960px`, remembered width, double-click to reset) with one-click fullscreen navigation.
- **Quick permission approvals**: Approve or deny pending agent permissions directly inside the chat drawer or unified Inbox.
- **Unified Inbox & History**: Fixed-width tabs (`通知 / 历史 / 巡检报告`), read/unread sub-page filters, per-item & mark-all-read actions, and 25-second auto-batched agent mutations with single-step or batch undo.
- **Master & scoped Worker tools**: Configurable Master permission levels (`L0`–`L4`), thematic section management, task dispatch, and workspace-scoped card tools (`workspace_cards_read`, `workspace_card_create`, `workspace_card_update`) for Main/Sub agents.
- **Sidecar patrol engine**: Activity-debounced, scheduled, or manual project patrols with persisted reports, Inbox/Todo/Master/Webhook routing, and budget limits.
- **Realtime subscriptions**: Board mutations, snapshots, Inbox updates, and Sidecar runs stream live via Paseo plugin subscriptions.

## Installation

Install directly from GitHub on any Paseo `>= 0.20.0` daemon:

```bash
paseo plugin add git:Zack-Will/InfiniPanel:plugin --ref v0.2.0
```

Or install from a local clone for development:

```bash
git clone https://github.com/Zack-Will/InfiniPanel.git
cd InfiniPanel/plugin
npm install
paseo plugin install "$(pwd)"
```

## Agent Usage Guide & Skill

InfiniPanel includes an Agent Skill and guide for teaching coding agents how to collaborate cleanly on the canvas:

- [`skills/infinipanel/SKILL.md`](skills/infinipanel/SKILL.md) — Installable skill for Master / Main / Sub agents.
- [`plugin/AGENT_GUIDE.md`](plugin/AGENT_GUIDE.md) — Reference for canvas tools, permission tiers (`L0`–`L4`), and workspace card conventions.

## Repository Layout

```text
InfiniPanel/
├── plugin/                  # Paseo plugin package (install target: :plugin)
│   ├── paseo-plugin.json    # Plugin manifest (id: infinipanel, paseo >=0.20.0)
│   ├── OVERVIEW.md          # Paseo plugin registry overview
│   ├── index.client.tsx     # Client runtime entry
│   ├── index.server.ts      # Server runtime entry
│   ├── client/              # Cross-platform React Native UI & official model SVGs
│   ├── server/              # Persistence, realtime events, orchestration, sidecar, tools
│   ├── shared/              # Zod contracts, Markdown/Todo/vendor pure modules
│   └── test/                # 10 unit test suites
├── skills/infinipanel/      # Agent skill for InfiniPanel workflows
└── design/                  # Early UI wireframes
```

## Development & Testing

```bash
cd plugin
npm install
npm run typecheck
for t in test/*.test.ts; do npx -y tsx@4.19.2 "$t" || exit 1; done
paseo plugin reload infinipanel
```

## Acknowledgements

- Official model and vendor SVG marks in `plugin/client/icons/models/` are sourced and normalized from [`@lobehub/icons-static-svg`](https://github.com/lobehub/lobe-icons) (MIT License).

## License

[MIT](LICENSE)
