/**
 * Pure trajectory geometry & endpoint routing for live canvas packet animations
 * (along-wire envelopes, Sub <-> Main returns, running-link pulses, and curved off-canvas "飞信").
 * Zero React / DOM / Node dependencies so client UI and unit tests share exact math.
 */

import type { CanvasPacketEndpoint, CanvasPacketEvent, CanvasPacketKind } from "./contracts";
import { computeVisualLinks, routeSingleDispatchBus, type CanvasLayout, type Rect, type TreeNode, type VisualLink } from "./layout";
import type { Point } from "./model";

export interface SampledPoint {
  x: number;
  y: number;
  /** Movement tangent angle in radians (used for subtle paper-plane / envelope tilt). */
  angleRad: number;
}

export type PacketTrajectory =
  | {
      mode: "polyline";
      points: Point[];
      isFeixin: false;
      start: Point;
      end: Point;
      /** Non-null when landing on an on-canvas element (triggers arrival ripple). */
      arrivalPoint: Point | null;
      /** Matched visual link id when traversing a Master dispatch wire. */
      linkId?: string;
    }
  | {
      mode: "arc";
      p0: Point;
      ctrl: Point;
      p2: Point;
      isFeixin: true;
      start: Point;
      end: Point;
      arrivalPoint: Point | null;
    };

/**
 * Converts an orthogonal or multi-segment polyline into a crisp SVG path string with
 * smooth quadratic Bezier rounded corners (PCB / flowchart bus style).
 */
export function buildRoundedSvgPath(points: readonly Point[], radius = 10): string {
  if (points.length === 0) return "";
  const clean: Point[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(points[i].x - prev.x, points[i].y - prev.y) >= 0.5) {
      clean.push(points[i]);
    }
  }
  if (clean.length === 1) return `M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)}`;
  if (clean.length === 2) {
    return `M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)} L ${clean[1].x.toFixed(1)} ${clean[1].y.toFixed(1)}`;
  }
  const cmds: string[] = [`M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)}`];
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1 || len2 < 1) {
      cmds.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
      continue;
    }
    // First and last segments only host one bend, so they can keep a full rounded corner even on short drop stubs.
    const maxR1 = i === 1 ? len1 * 0.85 : len1 * 0.48;
    const maxR2 = i === clean.length - 2 ? len2 * 0.85 : len2 * 0.48;
    const r = Math.min(radius, maxR1, maxR2);
    const ax = curr.x - (dx1 / len1) * r;
    const ay = curr.y - (dy1 / len1) * r;
    const bx = curr.x + (dx2 / len2) * r;
    const by = curr.y + (dy2 / len2) * r;
    cmds.push(`L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`);
  }
  const last = clean[clean.length - 1];
  cmds.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`);
  return cmds.join(" ");
}

/** Exact 3-segment orthogonal polyline fallback (`from -> midX -> to`). */
export function orthogonalWirePoints(from: Point, to: Point): Point[] {
  const midX = (from.x + to.x) / 2;
  return [
    from,
    { x: midX, y: from.y },
    { x: midX, y: to.y },
    to,
  ];
}

/** Exact 2-segment L-shaped polyline matching RegionView's Main -> Sub connector wire. */
export function subTreeWirePoints(parentRect: Rect, childRect: Rect, reverse = false): Point[] {
  const sx = parentRect.x + 14;
  const sy = parentRect.y + parentRect.h;
  const ex = childRect.x;
  const ey = childRect.y + childRect.h / 2;
  const pts: Point[] = [
    { x: sx, y: sy },
    { x: sx, y: ey },
    { x: ex, y: ey },
  ];
  return reverse ? [...pts].reverse() : pts;
}

/** Arc-length parameterized sampler along any polyline for constant-speed packet gliding. */
export function samplePolyline(points: readonly Point[], rawT: number): SampledPoint {
  if (points.length === 0) return { x: 0, y: 0, angleRad: 0 };
  if (points.length === 1) return { x: points[0].x, y: points[0].y, angleRad: 0 };
  const t = Math.max(0, Math.min(1, rawT));

  const segLengths: number[] = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    segLengths.push(len);
    total += len;
  }
  if (total < 1e-4) return { x: points[0].x, y: points[0].y, angleRad: 0 };

  let remaining = t * total;
  for (let i = 0; i < segLengths.length; i++) {
    const len = segLengths[i];
    const a = points[i];
    const b = points[i + 1];
    if (remaining <= len || i === segLengths.length - 1) {
      const localT = len > 1e-4 ? Math.max(0, Math.min(1, remaining / len)) : 1;
      return {
        x: a.x + (b.x - a.x) * localT,
        y: a.y + (b.y - a.y) * localT,
        angleRad: Math.atan2(b.y - a.y, b.x - a.x),
      };
    }
    remaining -= len;
  }
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  return { x: last.x, y: last.y, angleRad: Math.atan2(last.y - prev.y, last.x - prev.x) };
}

/** Smooth quadratic Bezier sampler for graceful flying-letter ("飞信") arcs. */
export function sampleQuadraticBezier(p0: Point, ctrl: Point, p2: Point, rawT: number): SampledPoint {
  const t = Math.max(0, Math.min(1, rawT));
  const u = 1 - t;
  const x = u * u * p0.x + 2 * u * t * ctrl.x + t * t * p2.x;
  const y = u * u * p0.y + 2 * u * t * ctrl.y + t * t * p2.y;
  const dx = 2 * u * (ctrl.x - p0.x) + 2 * t * (p2.x - ctrl.x);
  const dy = 2 * u * (ctrl.y - p0.y) + 2 * t * (p2.y - ctrl.y);
  return { x, y, angleRad: Math.atan2(dy, dx) };
}

export function samplePacketTrajectory(route: PacketTrajectory, t: number): SampledPoint {
  if (route.mode === "polyline") return samplePolyline(route.points, t);
  return sampleQuadraticBezier(route.p0, route.ctrl, route.p2, t);
}

/** Smooth ease-in-out cubic for organic envelope flight. */
export function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

interface ResolvedEndpoint {
  kind: "control" | "agent" | "workspace" | "section" | "external";
  point: Point;
  rect?: Rect;
  regionRect?: Rect;
  workspaceId?: string;
  sectionId?: string;
  node?: TreeNode;
  linkId?: string;
}

function resolveEndpoint(endpoint: CanvasPacketEndpoint, layout: CanvasLayout, anchorSide: "left" | "right" | "center"): ResolvedEndpoint {
  if (endpoint.type === "external") {
    return { kind: "external", point: { x: 0, y: 0 } };
  }
  if (endpoint.type === "control") {
    return {
      kind: "control",
      point: {
        x: anchorSide === "left" ? layout.ctrl.x : layout.ctrl.x + layout.ctrl.w,
        y: layout.ctrl.y + 84,
      },
      rect: layout.ctrl,
    };
  }

  // Try matching an expanded agent node directly first
  if (endpoint.type === "agent" && endpoint.id) {
    for (const region of layout.regions) {
      if (region.collapsed) continue;
      const node = region.nodes.find((n) => n.agent.id === endpoint.id);
      if (node) {
        const pt: Point =
          anchorSide === "left"
            ? { x: node.rect.x, y: node.rect.y + 24 }
            : anchorSide === "right"
              ? { x: node.rect.x + node.rect.w, y: node.rect.y + 24 }
              : { x: node.rect.x + node.rect.w / 2, y: node.rect.y + node.rect.h / 2 };
        return {
          kind: "agent",
          point: pt,
          rect: node.rect,
          regionRect: region.rect,
          workspaceId: region.workspace.id,
          node,
          linkId: `dispatch:ws:${region.workspace.id}`,
        };
      }
    }
    // Check if the agent is actually a Control Zone agent (e.g., Master itself)
    if (layout.controlAgents.some((a) => a.id === endpoint.id)) {
      return {
        kind: "control",
        point: { x: layout.ctrl.x + layout.ctrl.w, y: layout.ctrl.y + 84 },
        rect: layout.ctrl,
      };
    }
  }

  // Fallback to workspace region (expanded or collapsed capsule)
  const wsId = endpoint.type === "workspace" ? endpoint.id : endpoint.workspaceId;
  if (wsId) {
    const region = layout.regions.find((r) => r.workspace.id === wsId);
    if (region) {
      const pt: Point = { x: Math.round(region.rect.x + Math.min(72, Math.max(28, region.rect.w * 0.22))), y: region.rect.y };
      return {
        kind: "workspace",
        point: pt,
        rect: region.rect,
        regionRect: region.rect,
        workspaceId: wsId,
        linkId: `dispatch:ws:${wsId}`,
      };
    }
    // Fallback to a collapsed thematic section containing this workspace
    const sec = layout.sections.find((s) => s.collapsed && s.section.workspaceIds.includes(wsId));
    if (sec) {
      return {
        kind: "section",
        point: { x: Math.round(sec.rect.x + Math.min(72, Math.max(28, sec.rect.w * 0.22))), y: sec.rect.y },
        rect: sec.rect,
        regionRect: sec.rect,
        sectionId: sec.section.id,
        linkId: `dispatch:sec:${sec.section.id}`,
      };
    }
  }

  // Endpoint is not on the visible canvas (e.g. unimported baseline workspace or cross-project agent) -> 飞信!
  return { kind: "external", point: { x: 0, y: 0 } };
}

/**
 * Computes a graceful off-screen entry or exit edge point near the target so 飞信 swoops cleanly
 * across the visible viewport rather than flying in from thousands of pixels away.
 */
function edgePortalFor(target: Point, viewportWorldRect: Rect | null, preferRight: boolean): Point {
  if (viewportWorldRect && viewportWorldRect.w > 80 && viewportWorldRect.h > 80) {
    const margin = 46;
    const distLeft = Math.abs(target.x - viewportWorldRect.x);
    const distRight = Math.abs(viewportWorldRect.x + viewportWorldRect.w - target.x);
    const distTop = Math.abs(target.y - viewportWorldRect.y);
    // Prefer top-left / top-right sky entry so 飞信 arcs down like a messenger pigeon!
    const useRight = preferRight ? distRight <= distLeft * 1.4 : distRight < distLeft * 0.7;
    if (distTop < 220) {
      return {
        x: Math.max(viewportWorldRect.x + 60, Math.min(viewportWorldRect.x + viewportWorldRect.w - 60, target.x + (useRight ? 220 : -220))),
        y: viewportWorldRect.y - margin,
      };
    }
    return {
      x: useRight ? viewportWorldRect.x + viewportWorldRect.w + margin : viewportWorldRect.x - margin,
      y: Math.max(viewportWorldRect.y + 40, Math.min(viewportWorldRect.y + viewportWorldRect.h - 40, target.y - 110)),
    };
  }
  return { x: target.x + (preferRight ? 360 : -360), y: target.y - 150 };
}

function buildFeixinArc(p0: Point, p2: Point, arrivesOnCanvas: boolean): PacketTrajectory {
  const dx = p2.x - p0.x;
  const dy = p2.y - p0.y;
  const dist = Math.hypot(dx, dy);
  const lift = Math.max(54, Math.min(160, dist * 0.28));
  const ctrl: Point = {
    x: (p0.x + p2.x) / 2,
    y: Math.min(p0.y, p2.y) - lift,
  };
  return {
    mode: "arc",
    p0,
    ctrl,
    p2,
    isFeixin: true,
    start: p0,
    end: p2,
    arrivalPoint: arrivesOnCanvas ? p2 : null,
  };
}

/**
 * Resolves a live server `CanvasPacketEvent` into an exact screen-faithful trajectory:
 * - Sub <-> Main: rides the exact L-shaped workspace agent-tree wire.
 * - Control <-> Agent/Workspace/Section: rides the exact 3-segment Master dispatch wire.
 * - External <-> On-canvas: sweeps in or out as a curved "飞信" arc from/to the viewport edge.
 */
export function resolvePacketRoute(
  packet: CanvasPacketEvent,
  layout: CanvasLayout,
  viewportWorldRect: Rect | null = null,
  visualLinks?: readonly VisualLink[],
): PacketTrajectory | null {
  const from = resolveEndpoint(packet.from, layout, packet.from.type === "control" ? "right" : "left");
  const to = resolveEndpoint(packet.to, layout, packet.to.type === "control" ? "right" : "left");

  if (from.kind === "external" && to.kind === "external") return null;

  // Inbound 飞信 (from outside canvas -> on-canvas node)
  if (from.kind === "external") {
    const dest = to.rect ? { x: to.rect.x + to.rect.w / 2, y: to.rect.y + Math.min(28, to.rect.h / 2) } : to.point;
    const portal = edgePortalFor(dest, viewportWorldRect, false);
    return buildFeixinArc(portal, dest, true);
  }

  // Outbound 飞信 (from on-canvas node -> outside canvas)
  if (to.kind === "external") {
    const src = from.rect ? { x: from.rect.x + from.rect.w / 2, y: from.rect.y + Math.min(28, from.rect.h / 2) } : from.point;
    const portal = edgePortalFor(src, viewportWorldRect, true);
    return buildFeixinArc(src, portal, false);
  }

  // Sub <-> Main exact L-shaped tree wire inside a workspace
  if (from.kind === "agent" && to.kind === "agent" && from.node && to.node) {
    if (from.node.agent.parentId === to.node.agent.id && from.node.parentRect) {
      const pts = subTreeWirePoints(from.node.parentRect, from.node.rect, true);
      return { mode: "polyline", points: pts, isFeixin: false, start: pts[0], end: pts[pts.length - 1], arrivalPoint: pts[pts.length - 1] };
    }
    if (to.node.agent.parentId === from.node.agent.id && to.node.parentRect) {
      const pts = subTreeWirePoints(to.node.parentRect, to.node.rect, false);
      return { mode: "polyline", points: pts, isFeixin: false, start: pts[0], end: pts[pts.length - 1], arrivalPoint: pts[pts.length - 1] };
    }
  }

  // Control <-> Workspace / Collapsed Section: ride the exact obstacle-free gutter bus polyline!
  if (from.kind === "control" || to.kind === "control") {
    const outbound = from.kind === "control";
    const remote = outbound ? to : from;
    const links = visualLinks ?? computeVisualLinks(layout, null, true);
    const matched = links.find(
      (l) =>
        l.kind === "dispatch" &&
        ((remote.linkId && l.id === remote.linkId) ||
          (remote.workspaceId && l.workspaceId === remote.workspaceId) ||
          (remote.sectionId && l.sectionId === remote.sectionId)),
    );
    const forwardPts =
      matched?.points && matched.points.length >= 2
        ? matched.points
        : remote.regionRect
          ? routeSingleDispatchBus(layout, remote.regionRect)
          : orthogonalWirePoints(from.point, to.point);
    const pts = outbound ? [...forwardPts] : [...forwardPts].reverse();
    return {
      mode: "polyline",
      points: pts,
      isFeixin: false,
      start: pts[0],
      end: pts[pts.length - 1],
      arrivalPoint: pts[pts.length - 1],
      linkId: matched?.id ?? remote.linkId,
    };
  }

  // Fallback orthogonal polyline between two on-canvas nodes
  const pts = orthogonalWirePoints(from.point, to.point);
  return {
    mode: "polyline",
    points: pts,
    isFeixin: false,
    start: pts[0],
    end: pts[pts.length - 1],
    arrivalPoint: pts[pts.length - 1],
  };
}

export function defaultPacketLabel(kind: CanvasPacketKind, isZh: boolean): string {
  switch (kind) {
    case "dispatch":
      return isZh ? "派发任务" : "Dispatch";
    case "message":
      return isZh ? "发消息" : "Message";
    case "sub_done":
      return isZh ? "已完成" : "Done";
    case "sub_error":
      return isZh ? "执行出错" : "Failed";
    case "permission":
      return isZh ? "请求审批" : "Approval";
    case "external_in":
      return isZh ? "外部飞信" : "Inbound";
    case "external_out":
      return isZh ? "飞信送出" : "Outbound";
  }
}
