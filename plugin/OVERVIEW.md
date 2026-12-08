InfiniPanel gives each Paseo project an infinite canvas alongside an outline view. Workspaces appear as dashed regions containing their agent trees and anchored cards, and related workspaces can be grouped into collapsible thematic sections.

The canvas reads Paseo projects, workspaces, and agent states live without mutating them. Board layout, thematic sections, sticky notes, todos, links, file cards, and change history are stored locally under Paseo's data directory at `plugin-data/infinipanel/boards/`.

When you open a project canvas for the first time, InfiniPanel offers to import existing workspaces with status and time filters, and optionally group them into a new section. New workspaces created afterwards appear on the canvas automatically. Imports, card edits, moves, and agent canvas updates are logged and revertible.

Clicking an agent opens Paseo's native conversation view, and clicking a workspace action opens the workspace directly. On desktop, scroll or drag to pan, hold Ctrl or Cmd and scroll to zoom, drag items from the top creation dock onto the canvas, and use shortcuts such as `/` to locate items, `O` to switch between canvas and outline, and Ctrl/Cmd+Z to undo. On compact screens, pan with one finger, pinch with two fingers, long-press to drag, or tap a workspace to enter focus mode.

Requires Paseo 0.15.0 or newer. Host-level permissions for Master (L0 through L4), role policies, and Sidecar patrol settings can be configured under Settings > Plugins > InfiniPanel and overridden per project from the control zone. Master session tools (including thematic section management), automated Sidecar patrols (activity debounce, fixed interval, or manual), and persisted Inbox alerts are active.
