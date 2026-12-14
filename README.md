# InfiniPanel

InfiniPanel is a [Paseo](https://paseo.sh) plugin that gives every project an infinite Freeform-style canvas alongside an outline view — bringing workspaces, Main/Sub agent trees, Markdown sticky notes, aggregated todos, embedded agent chat, Master orchestration, and Sidecar patrols onto one live board.

> **Version:** `v0.5.1` · **Requires:** Paseo `>= 0.20.0` (Web, Electron, iOS, Android) · **Languages:** English & 简体中文 (instant in-plugin toggle)

![InfiniPanel Canvas](plugin/assets/screenshot-canvas-en.png)

## Features

### Infinite Canvas & Outline View
- **Workspace regions, manual resizing & draggable agent trees**: Active workspaces appear as dashed regions (solid borders when locked) with their Main → Sub agent hierarchies, live turn status, context usage, diff stats, and an independent per-workspace archived-session toggle (`+N 归档`). Drag any session card freely inside its workspace—dragging a Main session glides its entire Sub subtree and connector wires together at 60fps. Drag any unlocked workspace's bottom-right corner to resize width & height with live column-count previews that reflow sessions and cards responsively (double-click or right-click to reset auto size).
- **Height-anchored right-side card lane**: Workspace cards (`note`, `todo`, `link`, `file`) default to uniform `280×120` dimensions row-aligned with the session grid on the left, stacking column-first up to the session area's height and wrapping into additional right columns so workspaces stay compact with zero bottom-left void. Hovering or selecting any card smoothly unfolds full Markdown or multi-line todo text right inside the lane, and manually resized cards always keep their custom dimensions (resizable at all zoom levels including far overview).
- **Position locking (Card / Workspace / Section)**: Lock any card, workspace, or thematic section via its header lock toggle or right-click menu. Unlocked items show a dashed border; locked items switch cleanly to a solid border with calm neutral styling, prevent accidental drag/resize/delete/dissolve (while dragging across them naturally pans the canvas), preserve position during `Tidy all`, and are respected by Master server tools.
- **Rich right-click context menus**: Right-click empty canvas, cards, workspaces, sections, session cards, the Control Zone, or multi-selections for instant contextual actions—including creating cards/workspaces at the exact click point, inline 6-color recoloring, locking, arranging workspace cards, resetting custom sizes, and jumping to settings.
- **Obstacle-aware thematic sections**: Group related workspaces into collapsible, color-coded Freeform sections with automatic anti-overlap routing around pinned and locked workspaces even as sibling workspaces grow.
- **Official model icons**: Bundled 32 official vendor SVG marks (Claude, OpenAI, Google Gemini/Gemma, DeepSeek, Qwen, Grok, Kimi, Z.ai/GLM, MiniMax, Doubao, Meta Llama, Mistral, and more) with automatic fallback to Paseo's native `ProviderIcon`.
- **Freeform editing & snap highlights**: Floating creation dock (click or drag onto canvas), 4-quadrant negative/positive canvas placement, live dashed workspace border snap & detach cues when dragging cards across region boundaries, marquee multi-select (`Shift` + drag or Select tool) with batch align / stack / recolor / delete, custom connectors between cards and workspaces, and all-zoom corner drag-resizing.
- **Image cards & external drag-and-drop**: Drag images directly from your desktop onto the canvas, paste screenshots with `Ctrl/Cmd+V`, or pick local files / remote URLs from the dock. Stored cleanly outside `board.json` with SHA-256 deduplication, auto-optimization for oversized static images, aspect-ratio-locked resizing, and double-click full-size lightbox preview.
- **Archive zone isolation**: Expanding the Archive zone shows archived workspaces without leaking archived sessions into active workspaces.
- **Quick global settings, wheel mode & instant EN / 中文 toggle**: Switch mouse-wheel behavior anytime between **Scroll / Pan** and **Zoom** (with calibrated symmetric wheel zoom, Shift+wheel panning, and always-on trackpad pinch) from the bottom-left zoom pill, top-right gear menu, empty canvas right-click menu, or settings; and switch InfiniPanel instantly between **Auto**, **简体中文**, and **English** or jump straight to Paseo's Global Plugin Settings (all persisted host-wide).
- **WYSIWYG canvas snapshots & shareable exports (`canvas_snapshot`)**: Export or copy 1:1 live UI PNG screenshots and clean vector SVGs of the full board, any thematic section, or a single workspace—with optional privacy redaction blur. Exposes the `canvas_snapshot` (`L0`) tool so multimodal agents can inspect live rendered canvas images alongside Set-of-Mark ID legends (`[W1]`/`[S1]`/`[C1]`/`[CTRL]`), coordinate rulers, and spatial overlap/outlier diagnostics (with automatic headless rasterization fallback when no UI window is open).
- **Zero-crossing PCB gutter-bus topology wires & 60fps live Packet / 「飞信」 animations**: Master dispatch links route as 1 clean trunk per Master-linked workspace or collapsed section along the Control Zone gutter and row top corridors with rounded SVG corners behind workspaces (`zIndex: 1`, zero box crossings). Idle links fade quietly into a unified group and illuminate on hover or active traffic; running links carry smooth luminous flow pulses; and live 60fps envelope packets glide along exact bus and Sub-tree wires (dispatch, message, completion/failure return, amber permission alert) while off-canvas traffic swoops in and out as curved **「飞信」** arcs.

### Markdown Sticky Notes & Todo Hub
- **Cross-platform Markdown sticky notes**: Native React Native renderer supporting headings, bold/italic/strikethrough, inline code, fenced code blocks, blockquotes, tables, clickable links, and interactive `- [ ]` / `- [x]` checkboxes directly on the canvas.
- **Edit & live preview**: Double-click any note for inline multiline editing, or open the card modal for an **Edit / Preview** switcher with a quick Markdown syntax toolbar.
- **Overflow fade & hover expand**: Tall workspace-anchored notes clip cleanly above the workspace footer divider with a bottom gradient fade and smoothly expand on hover (or tap-select on touch devices).
- **Aggregated Todo Hub (`待办总览`)**: Floating panel combining standalone Todo cards and Markdown tasks embedded inside sticky notes, grouped by workspace / free canvas, with live progress, direct checkbox toggling, and one-click jump & highlight (automatically expanding collapsed regions when needed).

### Cockpit Chat, Permissions, Inbox & Multi-Agent Orchestration
- **Hover-to-preview & resizable chat drawer**: Hover any session or Master card for ~1s to slide out a right-side preview drawer—click the card, the "Open" button, or inside the chat body to pin it open, or move the cursor away to smoothly slide it back out. Clicking directly opens `<AgentChat />` pinned in the drag-resizable right drawer (`340–960px`, remembered width, double-click to reset) with one-click fullscreen navigation.
- **Quick permission approvals**: Approve or deny pending agent permissions directly inside the chat drawer or unified Inbox.
- **Unified Inbox & History**: Fixed-width tabs (`通知 / 历史 / 巡检报告`), read/unread sub-page filters, per-item & mark-all-read actions, and 25-second auto-batched agent mutations with single-step or batch undo.
- **Master orchestration, auto-callback relay & Domain Lead collaboration**: Configurable Master permission levels (`L0`–`L4`), editable & per-project overridable **Master Architecture Playbook** (formalizing the Paseo-native `Master → 2–5 Domain Workspaces with resident Domain Lead Main → Subagent trees` workflow), hard configurable caps (`maxActiveWorkspaces`, `maxConcurrentDispatchedAgents`), reuse-first `dispatch_task` with `modeId`/`thinking` pass-through & defaults, one-click **Sync Playbook & Realign Canvas** (`realign`), server-side **Master Auto-Callback Relay** (4s burst coalescing, `all_done` batch barrier, immediate error flush, sibling progress context, non-interrupting queue delivery, and one-shot disarm), plus `report_to_master` and scoped workspace card tools (`workspace_cards_read`, `workspace_card_create`, `workspace_card_update`) for Main/Sub agents.
- **Sidecar patrol engine with 4-layer deduplication**: Activity-debounced, scheduled, or manual project patrols with persisted reports, Inbox/Todo/Master/Webhook routing, budget limits, explicit already-reported exclusion lists, board-card echo suppression, CJK/ASCII semantic fuzzy deduplication, and independent per-agent timeline watermarks.
- **Realtime subscriptions**: Board mutations, snapshots, Inbox updates, and Sidecar runs stream live via Paseo plugin subscriptions.

## Installation

Install directly from GitHub on any Paseo `>= 0.20.0` daemon:

```bash
paseo plugin add git:Zack-Will/InfiniPanel:plugin --ref v0.5.1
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
│   ├── shared/              # Zod contracts, layout/bus-routing, SVG renderer, activity trajectories, Markdown/Todo/image/vendor pure modules
│   └── test/                # 18 unit test suites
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
