/**
 * Pure, cross-platform canvas spatial diagnostics and SVG vector renderer.
 * Zero React, DOM, or Node imports — runs identically on Paseo server (headless AI snapshots)
 * and web/Electron clients (instant PNG copy, PNG/SVG export, and live rasterization bridge).
 */

import { buildRoundedSvgPath } from "./canvas-activity";
import { computeVisualLinks, workspaceTone, type CanvasLayout, type CardLayout, type Rect, type RegionLayout, type SectionLayout, type Tone } from "./layout";
import { stripMarkdown } from "./markdown";
import type { Board, Card, CardColor, CardKind, Snapshot } from "./model";

export const SNAPSHOT_SCOPES = ["overview", "section", "workspace", "rect"] as const;
export type SnapshotScope = (typeof SNAPSHOT_SCOPES)[number];

export const SNAPSHOT_DETAILS = ["low", "standard", "high"] as const;
export type SnapshotDetail = (typeof SNAPSHOT_DETAILS)[number];

export const SNAPSHOT_THEMES = ["auto", "dark", "light"] as const;
export type SnapshotTheme = (typeof SNAPSHOT_THEMES)[number];

export const DETAIL_MAX_EDGE: Record<SnapshotDetail, number> = {
  low: 1024,
  standard: 1600,
  high: 2200,
};

const FONT_STACK = "Noto Sans CJK SC, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";

export interface RenderPalette {
  isLight: boolean;
  bg: string;
  dot: string;
  surface1: string;
  surface2: string;
  border: string;
  fg: string;
  fgMuted: string;
  accent: string;
  accentFg: string;
  warn: string;
  success: string;
  danger: string;
  purple: string;
  rulerBg: string;
}

export const DARK_PALETTE: RenderPalette = {
  isLight: false,
  bg: "#13151d",
  dot: "#4c5472",
  surface1: "#1b1e2b",
  surface2: "#24283b",
  border: "#363c57",
  fg: "#e4e8f5",
  fgMuted: "#8d96b5",
  accent: "#7aa2f7",
  accentFg: "#11141e",
  warn: "#e0af68",
  success: "#9ece6a",
  danger: "#f7768e",
  purple: "#bb9af7",
  rulerBg: "#0e1017",
};

export const LIGHT_PALETTE: RenderPalette = {
  isLight: true,
  bg: "#f5f7fb",
  dot: "#bac2d4",
  surface1: "#ffffff",
  surface2: "#eef2f9",
  border: "#d5dce9",
  fg: "#1d2433",
  fgMuted: "#5e6b85",
  accent: "#3b6df0",
  accentFg: "#ffffff",
  warn: "#c77d12",
  success: "#2d8a4e",
  danger: "#d93b5c",
  purple: "#7c4dff",
  rulerBg: "#eaeef7",
};

function normalizeHex(color: string | undefined, fallback: string): string {
  if (!color) return fallback;
  const s = color.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s);
  if (rgb) {
    const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return `#${hex(Number(rgb[1]))}${hex(Number(rgb[2]))}${hex(Number(rgb[3]))}`;
  }
  return fallback;
}

function parseHexRgb(hex: string): [number, number, number] {
  const h = normalizeHex(hex, "#1b1e2b").slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function mixHex(base: string, tint: string, weight: number): string {
  const [r1, g1, b1] = parseHexRgb(base);
  const [r2, g2, b2] = parseHexRgb(tint);
  const w = Math.max(0, Math.min(1, weight));
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${toHex(r1 * (1 - w) + r2 * w)}${toHex(g1 * (1 - w) + g2 * w)}${toHex(b1 * (1 - w) + b2 * w)}`;
}

export function paletteFromThemeColors(colors: {
  surface0: string;
  surface1: string;
  surface2: string;
  border: string;
  foreground: string;
  foregroundMuted: string;
  accent: string;
  accentForeground: string;
  statusWarning: string;
  statusSuccess: string;
  statusDanger: string;
}): RenderPalette {
  const bg = normalizeHex(colors.surface0, DARK_PALETTE.bg);
  const [r, g, b] = parseHexRgb(bg);
  const isLight = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55;
  const fallback = isLight ? LIGHT_PALETTE : DARK_PALETTE;
  const accent = normalizeHex(colors.accent, fallback.accent);
  const danger = normalizeHex(colors.statusDanger, fallback.danger);
  return {
    isLight,
    bg,
    dot: normalizeHex(colors.foregroundMuted, fallback.dot),
    surface1: normalizeHex(colors.surface1, fallback.surface1),
    surface2: normalizeHex(colors.surface2, fallback.surface2),
    border: normalizeHex(colors.border, fallback.border),
    fg: normalizeHex(colors.foreground, fallback.fg),
    fgMuted: normalizeHex(colors.foregroundMuted, fallback.fgMuted),
    accent,
    accentFg: normalizeHex(colors.accentForeground, fallback.accentFg),
    warn: normalizeHex(colors.statusWarning, fallback.warn),
    success: normalizeHex(colors.statusSuccess, fallback.success),
    danger,
    purple: mixHex(accent, danger, 0.45),
    rulerBg: mixHex(bg, isLight ? "#000000" : "#000000", isLight ? 0.04 : 0.25),
  };
}

function swatchStyle(palette: RenderPalette, color: CardColor | null | undefined, kind?: CardKind): { bg: string; border: string; strip: string } {
  const resolved: CardColor = color ?? (kind === "note" ? "amber" : "default");
  const w = palette.isLight ? 0.11 : 0.16;
  switch (resolved) {
    case "amber":
      return { bg: mixHex(palette.surface1, palette.warn, w), border: palette.warn, strip: palette.warn };
    case "blue":
      return { bg: mixHex(palette.surface1, palette.accent, w), border: palette.accent, strip: palette.accent };
    case "green":
      return { bg: mixHex(palette.surface1, palette.success, w), border: palette.success, strip: palette.success };
    case "rose":
      return { bg: mixHex(palette.surface1, palette.danger, w), border: palette.danger, strip: palette.danger };
    case "purple":
      return { bg: mixHex(palette.surface1, palette.purple, w), border: palette.purple, strip: palette.purple };
    default:
      return { bg: palette.surface1, border: palette.border, strip: palette.fgMuted };
  }
}

function toneHex(palette: RenderPalette, tone: Tone): string {
  switch (tone) {
    case "need":
      return palette.warn;
    case "fail":
      return palette.danger;
    case "run":
      return palette.accent;
    case "review":
      return palette.success;
    case "archived":
    case "idle":
    default:
      return palette.fgMuted;
  }
}

function agentTone(status: string, requiresAttention: boolean, pendingPermissions: number, archivedAt: string | null): Tone {
  if (archivedAt) return "archived";
  if (pendingPermissions > 0) return "need";
  if (status === "error") return "fail";
  if (status === "running") return "run";
  if (requiresAttention) return "review";
  return "idle";
}

function statusText(status: string, isZh: boolean): string {
  switch (status) {
    case "needs_input":
      return isZh ? "需要介入" : "Needs input";
    case "failed":
      return isZh ? "失败" : "Failed";
    case "running":
      return isZh ? "运行中" : "Running";
    case "attention":
      return isZh ? "待查看" : "Review";
    case "done":
      return isZh ? "已完成" : "Done";
    default:
      return status;
  }
}

function cardKindLabel(kind: CardKind, isZh: boolean): string {
  switch (kind) {
    case "note":
      return isZh ? "便签" : "Note";
    case "todo":
      return isZh ? "待办" : "Todo";
    case "link":
      return isZh ? "链接" : "Link";
    case "file":
      return isZh ? "文件" : "File";
    case "image":
      return isZh ? "图片" : "Image";
  }
}

// ---------- Text measurement & wrapping (CJK-aware, zero DOM) ----------

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function charWidthEm(ch: string): number {
  const cp = ch.codePointAt(0) ?? 32;
  if (cp >= 0x2e80) return 1.02;
  if (ch === " " || ch === "\t" || ch === "i" || ch === "l" || ch === "I" || ch === "1" || ch === "." || ch === "," || ch === ":" || ch === "|" || ch === "!") {
    return 0.34;
  }
  if (ch === "W" || ch === "M" || ch === "m" || ch === "w" || ch === "@" || ch === "%") return 0.82;
  if (cp >= 65 && cp <= 90) return 0.66;
  return 0.56;
}

export function measureTextPx(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) units += charWidthEm(ch);
  return units * fontSize;
}

export function truncateTextPx(text: string, maxWidthPx: number, fontSize: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (measureTextPx(clean, fontSize) <= maxWidthPx) return clean;
  const ellipsisW = measureTextPx("…", fontSize);
  const budget = Math.max(fontSize, maxWidthPx - ellipsisW);
  let out = "";
  let w = 0;
  for (const ch of clean) {
    const cw = charWidthEm(ch) * fontSize;
    if (w + cw > budget) break;
    out += ch;
    w += cw;
  }
  return `${out.trimEnd()}…`;
}

export function wrapTextPx(text: string, maxWidthPx: number, fontSize: number, maxLines: number): { lines: string[]; truncated: boolean } {
  if (maxLines <= 0) return { lines: [], truncated: text.trim().length > 0 };
  const rawParagraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];
  let truncated = false;

  for (let p = 0; p < rawParagraphs.length; p++) {
    const para = rawParagraphs[p].trim();
    if (!para) continue;
    let cur = "";
    let curW = 0;
    for (const ch of para) {
      const cw = charWidthEm(ch) * fontSize;
      if (cur && curW + cw > maxWidthPx) {
        if (lines.length === maxLines - 1) {
          lines.push(truncateTextPx(`${cur}${ch}`, maxWidthPx, fontSize));
          return { lines, truncated: true };
        }
        lines.push(cur.trimEnd());
        cur = ch === " " ? "" : ch;
        curW = ch === " " ? 0 : cw;
      } else {
        cur += ch;
        curW += cw;
      }
    }
    if (cur.trim()) {
      if (lines.length === maxLines - 1 && p < rawParagraphs.length - 1 && rawParagraphs.slice(p + 1).some((x) => x.trim())) {
        lines.push(truncateTextPx(cur, maxWidthPx, fontSize));
        return { lines, truncated: true };
      }
      lines.push(cur.trimEnd());
      if (lines.length >= maxLines) {
        if (p < rawParagraphs.length - 1 && rawParagraphs.slice(p + 1).some((x) => x.trim())) truncated = true;
        break;
      }
    }
  }
  return { lines, truncated };
}

// ---------- Spatial Diagnostics & Set-of-Mark Legend ----------

export interface SnapshotLegendItem {
  mark: string;
  kind: "control" | "section" | "workspace" | "card" | "archive";
  id: string;
  title: string;
  workspaceId?: string | null;
  sectionId?: string | null;
  rect: Rect;
  locked?: boolean;
  pinned?: boolean;
  collapsed?: boolean;
  status?: string;
}

export interface OverlapDiagnostic {
  a: string;
  b: string;
  aId: string;
  bId: string;
  aKind: SnapshotLegendItem["kind"];
  bKind: SnapshotLegendItem["kind"];
  rect: Rect;
  overlapPx: { w: number; h: number; area: number };
}

export interface OutlierDiagnostic {
  mark: string;
  id: string;
  kind: SnapshotLegendItem["kind"];
  title: string;
  distanceFromClusterPx: number;
  rect: Rect;
}

export interface CrowdedWorkspaceDiagnostic {
  mark: string;
  workspaceId: string;
  name: string;
  cardCount: number;
  overlappingCardPairs: number;
}

export interface LayoutDiagnostics {
  bounds: Rect;
  aspectRatio: number;
  sectionCount: number;
  workspaceCount: number;
  activeAgentCount: number;
  cardCount: number;
  freeCardCount: number;
  lockedCount: number;
  unsectionedWorkspaceCount: number;
  overlaps: OverlapDiagnostic[];
  outliers: OutlierDiagnostic[];
  crowdedWorkspaces: CrowdedWorkspaceDiagnostic[];
}

export interface CanvasSpatialAnalysis {
  legend: Record<string, SnapshotLegendItem>;
  marksByKey: Map<string, string>;
  diagnostics: LayoutDiagnostics;
}

function roundRect(r: Rect): Rect {
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
}

function rectIntersection(a: Rect, b: Rect): Rect | null {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const w = x2 - x1;
  const h = y2 - y1;
  // Ignore hairline border touches <= 2px
  if (w <= 2 || h <= 2) return null;
  return { x: x1, y: y1, w, h };
}

function rectCenter(r: Rect): { x: number; y: number } {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function byReadingOrder(a: { rect: Rect; id: string }, b: { rect: Rect; id: string }): number {
  const rowDiff = Math.round(a.rect.y / 60) - Math.round(b.rect.y / 60);
  if (rowDiff !== 0) return rowDiff;
  const xDiff = a.rect.x - b.rect.x;
  if (Math.abs(xDiff) > 1) return xDiff;
  return a.id.localeCompare(b.id);
}

/**
 * Computes deterministic Set-of-Mark IDs (`CTRL`, `S1..`, `W1..`, `C1..`, `ARC`)
 * plus exact geometry diagnostics (overlaps, outliers, crowded workspaces).
 */
export function analyzeCanvasLayout(layout: CanvasLayout, board: Board, snapshot: Snapshot): CanvasSpatialAnalysis {
  const legend: Record<string, SnapshotLegendItem> = {};
  const marksByKey = new Map<string, string>();
  const sectionByWs = new Map<string, string>();
  for (const s of board.sections ?? []) {
    for (const wsId of s.workspaceIds) sectionByWs.set(wsId, s.id);
  }

  // Control zone
  const ctrlItem: SnapshotLegendItem = {
    mark: "CTRL",
    kind: "control",
    id: board.controlWorkspaceId ?? "control",
    title: snapshot.project?.name ? `${snapshot.project.name} Control Zone` : "Control Zone",
    rect: roundRect(layout.ctrl),
    pinned: layout.ctrl.pinned,
  };
  legend.CTRL = ctrlItem;
  marksByKey.set("control:ctrl", "CTRL");

  // Sections
  const sortedSections = [...layout.sections].sort((a, b) =>
    byReadingOrder({ rect: a.rect, id: a.section.id }, { rect: b.rect, id: b.section.id }),
  );
  sortedSections.forEach((sec, idx) => {
    const mark = `S${idx + 1}`;
    legend[mark] = {
      mark,
      kind: "section",
      id: sec.section.id,
      title: sec.section.title,
      rect: roundRect(sec.rect),
      locked: Boolean(sec.section.locked),
      pinned: Boolean(sec.section.pos),
      collapsed: sec.collapsed,
    };
    marksByKey.set(`section:${sec.section.id}`, mark);
  });

  // Workspaces
  const sortedRegions = [...layout.regions].sort((a, b) =>
    byReadingOrder({ rect: a.rect, id: a.workspace.id }, { rect: b.rect, id: b.workspace.id }),
  );
  sortedRegions.forEach((reg, idx) => {
    const mark = `W${idx + 1}`;
    legend[mark] = {
      mark,
      kind: "workspace",
      id: reg.workspace.id,
      title: reg.workspace.name,
      sectionId: sectionByWs.get(reg.workspace.id) ?? null,
      rect: roundRect(reg.rect),
      locked: reg.locked,
      pinned: reg.pinned,
      collapsed: reg.collapsed,
      status: reg.workspace.status,
    };
    marksByKey.set(`workspace:${reg.workspace.id}`, mark);
  });

  // Cards (free cards first, then workspace cards)
  const freeCards = layout.cards
    .filter((cl) => cl.card.workspaceId === null)
    .sort((a, b) => byReadingOrder({ rect: a.rect, id: a.card.id }, { rect: b.rect, id: b.card.id }));
  const wsCards = layout.cards
    .filter((cl) => cl.card.workspaceId !== null)
    .sort((a, b) => byReadingOrder({ rect: a.rect, id: a.card.id }, { rect: b.rect, id: b.card.id }));
  const orderedCards = [...freeCards, ...wsCards];
  orderedCards.forEach((cl, idx) => {
    const mark = `C${idx + 1}`;
    const title = cl.card.title?.trim() || stripMarkdown(cl.card.text).slice(0, 36).trim() || cl.card.kind;
    legend[mark] = {
      mark,
      kind: "card",
      id: cl.card.id,
      title,
      workspaceId: cl.card.workspaceId,
      rect: roundRect(cl.rect),
      locked: Boolean(cl.card.locked),
    };
    marksByKey.set(`card:${cl.card.id}`, mark);
  });

  if (layout.archive) {
    legend.ARC = {
      mark: "ARC",
      kind: "archive",
      id: "archive",
      title: `Archive (${layout.archive.count})`,
      rect: roundRect(layout.archive.rect),
      collapsed: !layout.archive.open,
    };
    marksByKey.set("archive:arc", "ARC");
  }

  // Pairwise overlap diagnostics
  const overlaps: OverlapDiagnostic[] = [];
  const pushOverlap = (a: SnapshotLegendItem, b: SnapshotLegendItem) => {
    const inter = rectIntersection(a.rect, b.rect);
    if (!inter) return;
    const rounded = roundRect(inter);
    overlaps.push({
      a: a.mark,
      b: b.mark,
      aId: a.id,
      bId: b.id,
      aKind: a.kind,
      bKind: b.kind,
      rect: rounded,
      overlapPx: { w: rounded.w, h: rounded.h, area: rounded.w * rounded.h },
    });
  };

  const regionItems = sortedRegions.map((r) => legend[marksByKey.get(`workspace:${r.workspace.id}`)!]);
  const sectionItems = sortedSections.map((s) => legend[marksByKey.get(`section:${s.section.id}`)!]);
  const freeCardItems = freeCards.map((c) => legend[marksByKey.get(`card:${c.card.id}`)!]);

  for (let i = 0; i < sectionItems.length; i++) {
    for (let j = i + 1; j < sectionItems.length; j++) {
      pushOverlap(sectionItems[i], sectionItems[j]);
    }
  }
  for (let i = 0; i < regionItems.length; i++) {
    pushOverlap(ctrlItem, regionItems[i]);
    for (let j = i + 1; j < regionItems.length; j++) {
      pushOverlap(regionItems[i], regionItems[j]);
    }
  }
  for (let i = 0; i < freeCardItems.length; i++) {
    pushOverlap(ctrlItem, freeCardItems[i]);
    for (const r of regionItems) pushOverlap(freeCardItems[i], r);
    for (let j = i + 1; j < freeCardItems.length; j++) {
      pushOverlap(freeCardItems[i], freeCardItems[j]);
    }
  }

  // Workspace-internal card overlaps & crowded workspace detection
  const cardsByWs = new Map<string, SnapshotLegendItem[]>();
  for (const cl of wsCards) {
    const wsId = cl.card.workspaceId!;
    const item = legend[marksByKey.get(`card:${cl.card.id}`)!];
    const list = cardsByWs.get(wsId) ?? [];
    list.push(item);
    cardsByWs.set(wsId, list);
  }
  const crowdedWorkspaces: CrowdedWorkspaceDiagnostic[] = [];
  for (const reg of sortedRegions) {
    const wsCardList = cardsByWs.get(reg.workspace.id) ?? [];
    let internalOverlaps = 0;
    for (let i = 0; i < wsCardList.length; i++) {
      for (let j = i + 1; j < wsCardList.length; j++) {
        if (rectIntersection(wsCardList[i].rect, wsCardList[j].rect)) {
          internalOverlaps++;
          pushOverlap(wsCardList[i], wsCardList[j]);
        }
      }
    }
    if (!reg.collapsed && (wsCardList.length >= 6 || internalOverlaps > 0)) {
      crowdedWorkspaces.push({
        mark: marksByKey.get(`workspace:${reg.workspace.id}`)!,
        workspaceId: reg.workspace.id,
        name: reg.workspace.name,
        cardCount: wsCardList.length,
        overlappingCardPairs: internalOverlaps,
      });
    }
  }

  // Outlier detection: items sitting far away from median cluster center
  const topLevelItems: SnapshotLegendItem[] = [ctrlItem, ...regionItems, ...freeCardItems];
  const outliers: OutlierDiagnostic[] = [];
  if (topLevelItems.length >= 3) {
    const centers = topLevelItems.map((item) => ({ item, c: rectCenter(item.rect) }));
    const medX = median(centers.map((x) => x.c.x));
    const medY = median(centers.map((x) => x.c.y));
    const dists = centers.map((x) => Math.hypot(x.c.x - medX, x.c.y - medY));
    const medDist = median(dists);
    const threshold = Math.max(1600, medDist * 3.2);
    for (let i = 0; i < centers.length; i++) {
      const dist = dists[i];
      if (dist > threshold) {
        const { item } = centers[i];
        outliers.push({
          mark: item.mark,
          id: item.id,
          kind: item.kind,
          title: item.title,
          distanceFromClusterPx: Math.round(dist),
          rect: item.rect,
        });
      }
    }
  }

  const bounds = roundRect(layout.bounds);
  const aspectRatio = bounds.h > 0 ? Math.round((bounds.w / bounds.h) * 100) / 100 : 1;
  const activeAgentCount = layout.regions.reduce((sum, r) => sum + r.agentCount, 0);
  const lockedCount =
    layout.sections.filter((s) => s.section.locked).length +
    layout.regions.filter((r) => r.locked).length +
    layout.cards.filter((c) => c.card.locked).length;
  const unsectionedWorkspaceCount = layout.regions.filter((r) => !r.workspace.archived && !sectionByWs.has(r.workspace.id)).length;

  return {
    legend,
    marksByKey,
    diagnostics: {
      bounds,
      aspectRatio,
      sectionCount: layout.sections.length,
      workspaceCount: layout.regions.length,
      activeAgentCount,
      cardCount: layout.cards.length,
      freeCardCount: freeCards.length,
      lockedCount,
      unsectionedWorkspaceCount,
      overlaps,
      outliers,
      crowdedWorkspaces,
    },
  };
}

// ---------- Viewport Framing ----------

export interface SnapshotRenderOptions {
  scope?: SnapshotScope;
  sectionId?: string;
  workspaceId?: string;
  rect?: Rect;
  annotate?: boolean;
  theme?: SnapshotTheme;
  palette?: RenderPalette;
  detail?: SnapshotDetail;
  maxEdge?: number;
  pixelRatio?: number;
  showGrid?: boolean;
  showWires?: boolean;
  hideControl?: boolean;
  redact?: boolean;
  isZh?: boolean;
  footerLabel?: string | null;
  /** Optional map of `imageId -> data:image/...;base64,...` for embedding image cards directly into the SVG. */
  imageDataUris?: ReadonlyMap<string, string>;
}

export interface SnapshotViewportFrame {
  worldBounds: Rect;
  width: number;
  height: number;
  scale: number;
  rulerLeft: number;
  rulerTop: number;
  footerHeight: number;
  scopeLabel: string;
}

function unionRects(rects: readonly Rect[]): Rect | null {
  if (!rects.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

export function resolveSnapshotViewport(layout: CanvasLayout, options: SnapshotRenderOptions = {}): SnapshotViewportFrame {
  const scope = options.scope ?? "overview";
  const isZh = options.isZh ?? true;
  let raw: Rect;
  let pad = 48;
  let scopeLabel = isZh ? "全部画布" : "Overview";

  if (scope === "section") {
    const sec = layout.sections.find((s) => s.section.id === options.sectionId);
    if (!sec) {
      const ids = layout.sections.map((s) => `${s.section.id}(${s.section.title})`).join(", ") || "none";
      throw new Error(`找不到分区 ${options.sectionId ?? "(空)"}。可用分区：${ids}`);
    }
    raw = sec.rect;
    pad = 36;
    scopeLabel = sec.section.title;
  } else if (scope === "workspace") {
    const reg = layout.regions.find((r) => r.workspace.id === options.workspaceId);
    if (!reg) {
      const ids = layout.regions.map((r) => `${r.workspace.id}(${r.workspace.name})`).join(", ") || "none";
      throw new Error(`找不到工作区 ${options.workspaceId ?? "(空)"}。可用工作区：${ids}`);
    }
    raw = reg.rect;
    pad = 36;
    scopeLabel = reg.workspace.name;
  } else if (scope === "rect") {
    const r = options.rect;
    if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.w) || !Number.isFinite(r.h) || r.w <= 0 || r.h <= 0) {
      throw new Error("scope='rect' 需要提供有效的 rect: { x, y, w > 0, h > 0 }");
    }
    raw = { x: r.x, y: r.y, w: Math.min(20000, r.w), h: Math.min(20000, r.h) };
    pad = 16;
    scopeLabel = `${Math.round(raw.x)},${Math.round(raw.y)} ${Math.round(raw.w)}×${Math.round(raw.h)}`;
  } else {
    if (options.hideControl) {
      const contentRects: Rect[] = [
        ...layout.sections.map((s) => s.rect),
        ...layout.regions.map((r) => r.rect),
        ...layout.cards.map((c) => c.rect),
        ...(layout.archive ? [layout.archive.rect] : []),
      ];
      raw = unionRects(contentRects) ?? layout.bounds;
    } else {
      raw = layout.bounds;
    }
    pad = 48;
  }

  const worldBounds: Rect = {
    x: raw.x - pad,
    y: raw.y - pad,
    w: Math.max(240, raw.w + pad * 2),
    h: Math.max(180, raw.h + pad * 2),
  };

  const annotate = Boolean(options.annotate);
  const rulerLeft = annotate ? 44 : 0;
  const rulerTop = annotate ? 28 : 0;
  const footerHeight = options.footerLabel ? 32 : 0;

  const baseMaxEdge = options.maxEdge ?? DETAIL_MAX_EDGE[options.detail ?? "standard"];
  const pixelRatio = Math.max(1, Math.min(2, options.pixelRatio ?? 1));
  const cappedMaxEdge = Math.max(320, Math.min(3200, Math.round(baseMaxEdge * pixelRatio)));
  const availW = Math.max(240, cappedMaxEdge - rulerLeft);
  const availH = Math.max(180, cappedMaxEdge - rulerTop - footerHeight);
  const maxScale = pixelRatio >= 1.5 ? 2.0 : 1.35;
  const scale = Math.min(maxScale, availW / worldBounds.w, availH / worldBounds.h);

  const width = Math.max(240, Math.round(worldBounds.w * scale) + rulerLeft);
  const height = Math.max(180, Math.round(worldBounds.h * scale) + rulerTop + footerHeight);

  return {
    worldBounds: roundRect(worldBounds),
    width,
    height,
    scale,
    rulerLeft,
    rulerTop,
    footerHeight,
    scopeLabel,
  };
}

// ---------- SVG Rendering ----------

export interface RenderedCanvasSnapshot {
  svg: string;
  width: number;
  height: number;
  scale: number;
  worldBounds: Rect;
  rulerLeft: number;
  rulerTop: number;
  footerHeight: number;
  scopeLabel: string;
  legend: Record<string, SnapshotLegendItem>;
  diagnostics: LayoutDiagnostics;
}

function intersectsViewport(r: Rect, vp: Rect): boolean {
  return r.x + r.w >= vp.x - 40 && r.x <= vp.x + vp.w + 40 && r.y + r.h >= vp.y - 40 && r.y <= vp.y + vp.h + 40;
}

function niceRulerStep(spanWorld: number): number {
  const target = spanWorld / 7;
  const steps = [50, 100, 200, 250, 400, 500, 1000, 2000, 4000];
  for (const s of steps) {
    if (s >= target) return s;
  }
  return 5000;
}

function drawRedactedBars(out: string[], x: number, y: number, w: number, count: number, fillHex: string) {
  const widths = [0.78, 0.92, 0.62, 0.84];
  for (let i = 0; i < count; i++) {
    const bw = Math.max(28, Math.round(w * widths[i % widths.length]));
    out.push(`<rect x="${x.toFixed(1)}" y="${(y + i * 16).toFixed(1)}" width="${bw}" height="9" rx="4.5" fill="${fillHex}"/>`);
  }
}

function drawCardSvg(
  out: string[],
  cl: CardLayout,
  palette: RenderPalette,
  options: SnapshotRenderOptions,
  isZh: boolean,
) {
  const { card, rect } = cl;
  const sw = swatchStyle(palette, card.color, card.kind);
  const drawH = cl.maxHeight ? Math.min(rect.h, cl.maxHeight) : rect.h;
  const clipped = Boolean(cl.maxHeight && rect.h > cl.maxHeight + 2);
  const locked = Boolean(card.locked);
  const dashAttr = locked ? "" : ` stroke-dasharray="5,3"`;
  const strokeOp = locked ? 0.72 : 0.56;

  out.push(
    `<rect x="${rect.x.toFixed(1)}" y="${rect.y.toFixed(1)}" width="${rect.w.toFixed(1)}" height="${drawH.toFixed(1)}" rx="11" fill="${sw.bg}" stroke="${sw.border}" stroke-opacity="${strokeOp}" stroke-width="1.4"${dashAttr}/>`,
  );
  // Subtle top color strip
  out.push(
    `<rect x="${(rect.x + 12).toFixed(1)}" y="${rect.y.toFixed(1)}" width="${Math.max(12, rect.w - 24).toFixed(1)}" height="3" rx="1.5" fill="${sw.strip}" fill-opacity="0.72"/>`,
  );

  const padX = 12;
  const headerY = rect.y + 20;
  const kindStr = cardKindLabel(card.kind, isZh);
  const sourceBadge = card.source === "sidecar" ? "Sidecar" : card.source === "master" ? "Master" : null;

  // Kind + source badges
  out.push(
    `<text x="${(rect.x + padX).toFixed(1)}" y="${headerY.toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="10.5" font-weight="600">${escapeXml(kindStr)}</text>`,
  );
  if (sourceBadge) {
    const bx = rect.x + padX + Math.max(30, measureTextPx(kindStr, 10.5) + 8);
    const bw = Math.round(measureTextPx(sourceBadge, 9.5) + 12);
    const badgeColor = card.source === "sidecar" ? palette.warn : palette.accent;
    const badgeBg = mixHex(sw.bg, badgeColor, palette.isLight ? 0.14 : 0.22);
    out.push(
      `<rect x="${bx.toFixed(1)}" y="${(rect.y + 10).toFixed(1)}" width="${bw}" height="15" rx="5" fill="${badgeBg}"/>`,
      `<text x="${(bx + 6).toFixed(1)}" y="${(rect.y + 20.5).toFixed(1)}" fill="${badgeColor}" font-family="${FONT_STACK}" font-size="9.5" font-weight="600">${escapeXml(sourceBadge)}</text>`,
    );
  }
  if (locked) {
    const lx = rect.x + rect.w - 24;
    out.push(
      `<rect x="${lx.toFixed(1)}" y="${(rect.y + 9.5).toFixed(1)}" width="16" height="16" rx="4.5" fill="${palette.surface2}" stroke="${palette.border}" stroke-width="0.9"/>`,
      `<text x="${(lx + 8).toFixed(1)}" y="${(rect.y + 20.5).toFixed(1)}" text-anchor="middle" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="9.5" font-weight="600">L</text>`,
    );
  }

  // Image card rendering
  if (card.kind === "image") {
    const imgY = rect.y + 30;
    const imgH = Math.max(24, drawH - 42);
    const imgW = Math.max(24, rect.w - padX * 2);
    const dataUri = card.imageId ? options.imageDataUris?.get(card.imageId) : undefined;
    if (dataUri && !options.redact) {
      out.push(
        `<rect x="${(rect.x + padX).toFixed(1)}" y="${imgY.toFixed(1)}" width="${imgW.toFixed(1)}" height="${imgH.toFixed(1)}" rx="7" fill="${palette.surface2}"/>`,
        `<image x="${(rect.x + padX).toFixed(1)}" y="${imgY.toFixed(1)}" width="${imgW.toFixed(1)}" height="${imgH.toFixed(1)}" href="${escapeXml(dataUri)}" preserveAspectRatio="xMidYMid meet"/>`,
      );
    } else {
      out.push(
        `<rect x="${(rect.x + padX).toFixed(1)}" y="${imgY.toFixed(1)}" width="${imgW.toFixed(1)}" height="${imgH.toFixed(1)}" rx="7" fill="${palette.surface2}" stroke="${palette.border}" stroke-dasharray="4,3"/>`,
        `<text x="${(rect.x + rect.w / 2).toFixed(1)}" y="${(imgY + imgH / 2 + 4).toFixed(1)}" text-anchor="middle" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="11">${escapeXml(card.title || (isZh ? "图片卡片" : "Image card"))}</text>`,
      );
    }
    return;
  }

  let cursorY = rect.y + 38;
  const contentW = Math.max(40, rect.w - padX * 2);

  if (options.redact) {
    const barCount = Math.max(1, Math.min(4, Math.floor((drawH - 44) / 16)));
    drawRedactedBars(out, rect.x + padX, cursorY - 6, contentW, barCount, mixHex(sw.bg, palette.fgMuted, 0.28));
    return;
  }

  // Todo checkbox
  let textLeft = rect.x + padX;
  let textW = contentW;
  if (card.kind === "todo") {
    const cbY = cursorY - 10;
    out.push(
      `<rect x="${textLeft.toFixed(1)}" y="${cbY.toFixed(1)}" width="13" height="13" rx="3.5" fill="${card.done ? palette.success : "none"}" stroke="${card.done ? palette.success : palette.fgMuted}" stroke-width="1.3"/>`,
    );
    if (card.done) {
      out.push(
        `<path d="M ${(textLeft + 3).toFixed(1)} ${(cbY + 6.8).toFixed(1)} L ${(textLeft + 5.6).toFixed(1)} ${(cbY + 9.4).toFixed(1)} L ${(textLeft + 10.2).toFixed(1)} ${(cbY + 3.8).toFixed(1)}" fill="none" stroke="${palette.accentFg}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    }
    textLeft += 20;
    textW = Math.max(30, contentW - 20);
  }

  // Optional title
  if (card.title?.trim()) {
    const t = truncateTextPx(card.title.trim(), textW, 12.5);
    out.push(
      `<text x="${textLeft.toFixed(1)}" y="${cursorY.toFixed(1)}" fill="${card.done ? palette.fgMuted : palette.fg}" font-family="${FONT_STACK}" font-size="12.5" font-weight="600">${escapeXml(t)}</text>`,
    );
    cursorY += 18;
  }

  // Body lines (Markdown stripped cleanly)
  const bodyPlain = card.kind === "file" && card.filePath
    ? `${card.filePath}${card.text ? `\n${stripMarkdown(card.text)}` : ""}`
    : card.kind === "link" && card.url
      ? `${stripMarkdown(card.text) || card.url}\n${card.url}`
      : stripMarkdown(card.text);

  const availH = rect.y + drawH - 12 - cursorY;
  const lineHeight = 16;
  const maxLines = Math.max(1, Math.floor((availH + 6) / lineHeight));
  const wrapped = wrapTextPx(bodyPlain, textW, 11.5, maxLines);
  for (let i = 0; i < wrapped.lines.length; i++) {
    const ly = cursorY + i * lineHeight;
    if (ly > rect.y + drawH - 6) break;
    out.push(
      `<text x="${textLeft.toFixed(1)}" y="${ly.toFixed(1)}" fill="${card.done ? palette.fgMuted : palette.fg}" fill-opacity="${card.done ? "0.65" : "0.88"}" font-family="${FONT_STACK}" font-size="11.5">${escapeXml(wrapped.lines[i])}</text>`,
    );
  }

  if (clipped || wrapped.truncated) {
    const pillW = 62;
    const px = rect.x + (rect.w - pillW) / 2;
    const py = rect.y + drawH - 18;
    out.push(
      `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pillW}" height="14" rx="7" fill="${sw.bg}" stroke="${sw.border}" stroke-opacity="0.55" stroke-width="0.9"/>`,
      `<text x="${(px + pillW / 2).toFixed(1)}" y="${(py + 10.2).toFixed(1)}" text-anchor="middle" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="9">${escapeXml(isZh ? "更多内容" : "more")}</text>`,
    );
  }
}

function drawRegionSvg(
  out: string[],
  reg: RegionLayout,
  palette: RenderPalette,
  options: SnapshotRenderOptions,
  isZh: boolean,
) {
  const { rect, workspace } = reg;
  const tone: Tone = workspace.archived ? "archived" : workspaceTone(workspace.status);
  const accent = toneHex(palette, tone);
  const dashAttr = reg.locked ? "" : ` stroke-dasharray="7,5"`;

  // Collapsed capsule
  if (reg.collapsed) {
    out.push(
      `<rect x="${rect.x.toFixed(1)}" y="${rect.y.toFixed(1)}" width="${rect.w.toFixed(1)}" height="${rect.h.toFixed(1)}" rx="14" fill="${palette.surface1}" stroke="${accent}" stroke-opacity="${reg.locked ? "0.65" : "0.45"}" stroke-width="1.5"${dashAttr}/>`,
      `<circle cx="${(rect.x + 18).toFixed(1)}" cy="${(rect.y + rect.h / 2).toFixed(1)}" r="4.5" fill="${accent}"/>`,
    );
    const titleStr = truncateTextPx(workspace.name, Math.max(80, rect.w - 190), 13.5);
    out.push(
      `<text x="${(rect.x + 30).toFixed(1)}" y="${(rect.y + rect.h / 2 + 4.5).toFixed(1)}" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="13.5" font-weight="600">${escapeXml(titleStr)}</text>`,
    );
    const summary = isZh
      ? `${reg.agentCount} 会话 · ${reg.cardCount} 卡片`
      : `${reg.agentCount} agents · ${reg.cardCount} cards`;
    out.push(
      `<text x="${(rect.x + rect.w - 14).toFixed(1)}" y="${(rect.y + rect.h / 2 + 4).toFixed(1)}" text-anchor="end" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="11">${escapeXml(summary)}</text>`,
    );
    return;
  }

  // Expanded workspace frame
  out.push(
    `<rect x="${rect.x.toFixed(1)}" y="${rect.y.toFixed(1)}" width="${rect.w.toFixed(1)}" height="${rect.h.toFixed(1)}" rx="16" fill="${palette.surface1}" fill-opacity="0.96" stroke="${accent}" stroke-opacity="${reg.locked ? "0.62" : "0.44"}" stroke-width="1.5"${dashAttr}/>`,
  );

  // Header bar
  const headerBottom = rect.y + 44;
  out.push(
    `<line x1="${(rect.x + 14).toFixed(1)}" y1="${headerBottom.toFixed(1)}" x2="${(rect.x + rect.w - 14).toFixed(1)}" y2="${headerBottom.toFixed(1)}" stroke="${palette.border}" stroke-opacity="0.65" stroke-width="1"/>`,
    `<circle cx="${(rect.x + 20).toFixed(1)}" cy="${(rect.y + 23).toFixed(1)}" r="4.5" fill="${accent}"/>`,
  );

  const badgeStr = statusText(workspace.status, isZh);
  const badgeW = Math.round(measureTextPx(badgeStr, 10.5) + 14);
  const wsTitle = truncateTextPx(workspace.name, Math.max(80, rect.w - badgeW - 96), 14);
  const wsTitleW = measureTextPx(wsTitle, 14);
  out.push(
    `<text x="${(rect.x + 32).toFixed(1)}" y="${(rect.y + 27.5).toFixed(1)}" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="14" font-weight="600">${escapeXml(wsTitle)}</text>`,
  );

  const bx = Math.min(rect.x + rect.w - badgeW - 34, rect.x + 38 + wsTitleW);
  const badgeBg = mixHex(palette.surface1, accent, palette.isLight ? 0.14 : 0.22);
  out.push(
    `<rect x="${bx.toFixed(1)}" y="${(rect.y + 13).toFixed(1)}" width="${badgeW}" height="19" rx="6" fill="${badgeBg}"/>`,
    `<text x="${(bx + badgeW / 2).toFixed(1)}" y="${(rect.y + 26).toFixed(1)}" text-anchor="middle" fill="${accent}" font-family="${FONT_STACK}" font-size="10.5" font-weight="600">${escapeXml(badgeStr)}</text>`,
  );

  if (reg.locked) {
    const lx = rect.x + rect.w - 32;
    out.push(
      `<rect x="${lx.toFixed(1)}" y="${(rect.y + 12.5).toFixed(1)}" width="20" height="20" rx="6" fill="${palette.surface2}" stroke="${palette.border}" stroke-width="1"/>`,
      `<text x="${(lx + 10).toFixed(1)}" y="${(rect.y + 26).toFixed(1)}" text-anchor="middle" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="10.5" font-weight="600">L</text>`,
    );
  }

  // Right-side card lane vertical hairline divider
  if (reg.cardDividerX !== null) {
    const dx = rect.x + reg.cardDividerX;
    out.push(
      `<line x1="${dx.toFixed(1)}" y1="${(headerBottom + 10).toFixed(1)}" x2="${dx.toFixed(1)}" y2="${(rect.y + rect.h - 36).toFixed(1)}" stroke="${palette.border}" stroke-opacity="0.6" stroke-width="1"/>`,
    );
  }

  // Parent-child connector lines between Main and Sub agents
  for (const node of reg.nodes) {
    if (!node.parentRect) continue;
    const sx = node.parentRect.x + 14;
    const sy = node.parentRect.y + node.parentRect.h;
    const ex = node.rect.x;
    const ey = node.rect.y + node.rect.h / 2;
    out.push(
      `<path d="M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${sx.toFixed(1)} ${ey.toFixed(1)} L ${ex.toFixed(1)} ${ey.toFixed(1)}" fill="none" stroke="${palette.border}" stroke-width="1.3"/>`,
    );
  }

  // Agent cards
  for (const node of reg.nodes) {
    const { agent, rect: ar } = node;
    const aTone = agentTone(agent.status, agent.requiresAttention, agent.pendingPermissions, agent.archivedAt);
    const aColor = toneHex(palette, aTone);
    const borderCol = aTone === "need" || aTone === "fail" || aTone === "run" ? aColor : palette.border;
    out.push(
      `<rect x="${ar.x.toFixed(1)}" y="${ar.y.toFixed(1)}" width="${ar.w.toFixed(1)}" height="${ar.h.toFixed(1)}" rx="10" fill="${palette.surface2}" stroke="${borderCol}" stroke-opacity="${aTone === "idle" ? "0.8" : "0.7"}" stroke-width="1.15"/>`,
    );

    const roleTag = agent.parentId ? "Sub" : "Main";
    out.push(
      `<text x="${(ar.x + 12).toFixed(1)}" y="${(ar.y + 20).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="10">${escapeXml(roleTag)}</text>`,
      `<circle cx="${(ar.x + 16).toFixed(1)}" cy="${(ar.y + 39).toFixed(1)}" r="3.8" fill="${aColor}"/>`,
    );

    if (options.redact) {
      drawRedactedBars(out, ar.x + 26, ar.y + 33, ar.w - 42, 2, mixHex(palette.surface2, palette.fgMuted, 0.28));
    } else {
      const titleLines = wrapTextPx(agent.title || agent.id, ar.w - 38, 12.5, 2);
      titleLines.lines.forEach((line, idx) => {
        out.push(
          `<text x="${(ar.x + 26).toFixed(1)}" y="${(ar.y + 43 + idx * 17).toFixed(1)}" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="12.5" font-weight="600">${escapeXml(line)}</text>`,
        );
      });
    }

    const modelText = truncateTextPx(
      [agent.model || agent.provider, agent.thinking].filter(Boolean).join(" · "),
      ar.w - 28,
      10.5,
    );
    if (modelText) {
      const mw = Math.min(ar.w - 24, Math.round(measureTextPx(modelText, 10.5) + 14));
      out.push(
        `<rect x="${(ar.x + 12).toFixed(1)}" y="${(ar.y + ar.h - 32).toFixed(1)}" width="${mw}" height="19" rx="6" fill="${palette.bg}" fill-opacity="0.72"/>`,
        `<text x="${(ar.x + 19).toFixed(1)}" y="${(ar.y + ar.h - 19).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="10.5">${escapeXml(modelText)}</text>`,
      );
    }
  }

  // Footer bar
  const footerY = rect.y + rect.h - 26;
  out.push(
    `<line x1="${(rect.x + 14).toFixed(1)}" y1="${footerY.toFixed(1)}" x2="${(rect.x + rect.w - 14).toFixed(1)}" y2="${footerY.toFixed(1)}" stroke="${palette.border}" stroke-opacity="0.45" stroke-width="1"/>`,
  );
  const parts: string[] = [isZh ? `${reg.agentCount} 会话` : `${reg.agentCount} agent${reg.agentCount === 1 ? "" : "s"}`];
  if (reg.hiddenArchived > 0) parts.push(isZh ? `+${reg.hiddenArchived} 归档` : `+${reg.hiddenArchived} archived`);
  if (reg.todoTotal > 0) parts.push(isZh ? `待办 ${reg.todoDone}/${reg.todoTotal}` : `todos ${reg.todoDone}/${reg.todoTotal}`);
  if (reg.cardCount > reg.todoTotal) parts.push(isZh ? `${reg.cardCount - reg.todoTotal} 卡片` : `${reg.cardCount - reg.todoTotal} notes`);
  if (workspace.diffStat && (workspace.diffStat.additions || workspace.diffStat.deletions)) {
    parts.push(`+${workspace.diffStat.additions} -${workspace.diffStat.deletions}`);
  }
  out.push(
    `<text x="${(rect.x + 16).toFixed(1)}" y="${(rect.y + rect.h - 9).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="10.5">${escapeXml(parts.join(" · "))}</text>`,
  );
}

function drawSectionSvg(out: string[], sec: SectionLayout, palette: RenderPalette, isZh: boolean) {
  const sw = swatchStyle(palette, sec.section.color, "note");
  const { rect } = sec;
  const locked = Boolean(sec.section.locked);
  const dashAttr = locked ? "" : ` stroke-dasharray="8,5"`;

  const secBg = mixHex(palette.bg, sw.strip, palette.isLight ? 0.08 : 0.11);
  out.push(
    `<rect x="${rect.x.toFixed(1)}" y="${rect.y.toFixed(1)}" width="${rect.w.toFixed(1)}" height="${rect.h.toFixed(1)}" rx="18" fill="${secBg}" stroke="${sw.border}" stroke-opacity="${locked ? "0.62" : "0.45"}" stroke-width="1.5"${dashAttr}/>`,
  );

  // Header pill
  const meta = `${sec.memberCount}${sec.todoTotal > 0 ? ` · ${sec.todoDone}/${sec.todoTotal}` : ""}${locked ? " · L" : ""}`;
  const label = `${sec.section.title}  ${meta}`;
  const pillW = Math.min(rect.w - 28, Math.max(96, Math.round(measureTextPx(label, 12) + 28)));
  const px = rect.x + 14;
  const py = rect.y - 13;
  out.push(
    `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pillW}" height="26" rx="13" fill="${palette.surface1}" stroke="${sw.border}" stroke-opacity="0.58" stroke-width="1.2"/>`,
    `<circle cx="${(px + 13).toFixed(1)}" cy="${(py + 13).toFixed(1)}" r="4" fill="${sw.strip}"/>`,
    `<text x="${(px + 23).toFixed(1)}" y="${(py + 17).toFixed(1)}" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="12" font-weight="600">${escapeXml(truncateTextPx(sec.section.title, pillW - 64, 12))}</text>`,
    `<text x="${(px + pillW - 10).toFixed(1)}" y="${(py + 16.5).toFixed(1)}" text-anchor="end" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="10.5">${escapeXml(meta)}</text>`,
  );

  if (sec.collapsed) {
    const collapsedHint = isZh ? "分区已收起" : "Collapsed section";
    out.push(
      `<text x="${(rect.x + 18).toFixed(1)}" y="${(rect.y + rect.h - 14).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="11">${escapeXml(collapsedHint)}</text>`,
    );
  }
}

function drawControlZoneSvg(out: string[], layout: CanvasLayout, palette: RenderPalette, isZh: boolean) {
  const r = layout.ctrl;
  out.push(
    `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}" rx="16" fill="${palette.surface1}" stroke="${palette.accent}" stroke-opacity="0.52" stroke-width="1.5"/>`,
    `<circle cx="${(r.x + 20).toFixed(1)}" cy="${(r.y + 24).toFixed(1)}" r="4.5" fill="${palette.accent}"/>`,
    `<text x="${(r.x + 32).toFixed(1)}" y="${(r.y + 28).toFixed(1)}" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="13.5" font-weight="600">${escapeXml(isZh ? "InfiniPanel 控制区" : "Control Zone")}</text>`,
    `<line x1="${(r.x + 14).toFixed(1)}" y1="${(r.y + 44).toFixed(1)}" x2="${(r.x + r.w - 14).toFixed(1)}" y2="${(r.y + 44).toFixed(1)}" stroke="${palette.border}" stroke-opacity="0.6" stroke-width="1"/>`,
  );

  const master = layout.controlAgents.find((a) => a.role === "master") ?? layout.controlAgents[0] ?? null;
  out.push(
    `<rect x="${(r.x + 14).toFixed(1)}" y="${(r.y + 56).toFixed(1)}" width="${(r.w - 28).toFixed(1)}" height="96" rx="11" fill="${palette.surface2}" stroke="${palette.accent}" stroke-opacity="0.35" stroke-width="1"/>`,
    `<text x="${(r.x + 26).toFixed(1)}" y="${(r.y + 78).toFixed(1)}" fill="${palette.accent}" font-family="${FONT_STACK}" font-size="11.5" font-weight="700">Master</text>`,
    `<text x="${(r.x + 26).toFixed(1)}" y="${(r.y + 100).toFixed(1)}" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="12.5" font-weight="600">${escapeXml(
      master ? truncateTextPx(master.title || "Master", r.w - 56, 12.5) : isZh ? "未启动 Master" : "Master standby",
    )}</text>`,
    `<text x="${(r.x + 26).toFixed(1)}" y="${(r.y + 122).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="11">${escapeXml(
      master ? truncateTextPx(master.model || master.provider, r.w - 56, 11) : isZh ? "点击派发任务或整理画布" : "Dispatch tasks or organize board",
    )}</text>`,
  );

  // Sidecar summary box
  out.push(
    `<rect x="${(r.x + 14).toFixed(1)}" y="${(r.y + 166).toFixed(1)}" width="${(r.w - 28).toFixed(1)}" height="64" rx="10" fill="${palette.surface2}" stroke="${palette.border}" stroke-opacity="0.65" stroke-width="1"/>`,
    `<text x="${(r.x + 26).toFixed(1)}" y="${(r.y + 190).toFixed(1)}" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="12" font-weight="600">${escapeXml(isZh ? "Sidecar 后台巡检" : "Sidecar Patrol")}</text>`,
    `<text x="${(r.x + 26).toFixed(1)}" y="${(r.y + 212).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="10.5">${escapeXml(isZh ? "汇总遗漏待办与项目状态" : "Tracks missed todos and status")}</text>`,
  );

  const statsStr = isZh
    ? `${layout.regions.length} 工作区 · ${layout.cards.length} 卡片`
    : `${layout.regions.length} workspaces · ${layout.cards.length} cards`;
  out.push(
    `<text x="${(r.x + 16).toFixed(1)}" y="${(r.y + r.h - 14).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="11">${escapeXml(statsStr)}</text>`,
  );
}

function drawMarkBadge(out: string[], mark: string, x: number, y: number, bg: string, fg: string) {
  const w = Math.max(28, Math.round(measureTextPx(mark, 10.5) + 12));
  const h = 18;
  out.push(
    `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w}" height="${h}" rx="5" fill="${bg}" stroke="#000000" stroke-opacity="0.32" stroke-width="0.8"/>`,
    `<text x="${(x + w / 2).toFixed(1)}" y="${(y + 12.6).toFixed(1)}" text-anchor="middle" fill="${fg}" font-family="${FONT_STACK}" font-size="10.5" font-weight="700">${escapeXml(mark)}</text>`,
  );
}

/**
 * Renders the live InfiniPanel canvas into a self-contained, cross-rasterizer SVG string
 * alongside its Set-of-Mark legend and spatial diagnostics.
 */
export function renderCanvasSvg(
  layout: CanvasLayout,
  board: Board,
  snapshot: Snapshot,
  options: SnapshotRenderOptions = {},
): RenderedCanvasSnapshot {
  const isZh = options.isZh ?? true;
  const palette = options.palette ?? (options.theme === "light" ? LIGHT_PALETTE : DARK_PALETTE);
  const analysis = analyzeCanvasLayout(layout, board, snapshot);
  const frame = resolveSnapshotViewport(layout, options);
  const { worldBounds: wb, width, height, scale, rulerLeft, rulerTop, footerHeight } = frame;
  const annotate = Boolean(options.annotate);
  const showGrid = options.showGrid ?? true;
  const showWires = options.showWires ?? true;

  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${palette.bg}"/>`,
  );

  // Subtle dot grid (capped dot count so SVG stays lightweight and renders identically everywhere)
  if (showGrid) {
    const dotFill = mixHex(palette.bg, palette.dot, 0.36);
    let step = 48;
    while ((wb.w / step) * (wb.h / step) > 420) step *= 2;
    const startX = Math.ceil(wb.x / step) * step;
    const startY = Math.ceil(wb.y / step) * step;
    for (let wx = startX; wx <= wb.x + wb.w; wx += step) {
      const sx = rulerLeft + (wx - wb.x) * scale;
      if (sx < rulerLeft + 2 || sx > width - 2) continue;
      for (let wy = startY; wy <= wb.y + wb.h; wy += step) {
        const sy = rulerTop + (wy - wb.y) * scale;
        if (sy < rulerTop + 2 || sy > height - footerHeight - 2) continue;
        out.push(`<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="1.15" fill="${dotFill}"/>`);
      }
    }
  }

  // World-space transformed content group
  const tx = rulerLeft - wb.x * scale;
  const ty = rulerTop - wb.y * scale;
  out.push(`<g transform="translate(${tx.toFixed(2)}, ${ty.toFixed(2)}) scale(${scale.toFixed(5)})">`);

  // 1. Thematic Sections (bottom layer, behind wires and workspaces; skip outer chrome when tightly cropping a single workspace)
  if ((options.scope ?? "overview") !== "workspace") {
    for (const sec of layout.sections) {
      if (!intersectsViewport(sec.rect, wb)) continue;
      drawSectionSvg(out, sec, palette, isZh);
    }
  }

  // 2. Visual Links (PCB gutter-bus rounded wires behind Control/Regions, idle links dimmed in a unified group)
  const links = computeVisualLinks(layout, null, showWires, board.connectors ?? []);
  const idleDispatchLinks = links.filter((l) => l.kind === "dispatch" && !l.active && l.tone !== "need" && l.tone !== "fail");
  const brightLinks = links.filter((l) => !(l.kind === "dispatch" && !l.active && l.tone !== "need" && l.tone !== "fail"));
  const linkColor = (link: (typeof links)[number]): string => {
    if (link.kind === "custom") return palette.accent;
    if (link.kind === "reference") return palette.warn;
    if (link.tone === "need") return palette.warn;
    if (link.tone === "fail") return palette.danger;
    return palette.accent;
  };
  const drawLinkPath = (link: (typeof links)[number], strokeOpacity: string, widthPx: number) => {
    const pts = link.points && link.points.length >= 2 ? link.points : [link.from, link.to];
    const d = buildRoundedSvgPath(pts, 10);
    const stroke = linkColor(link);
    const dash = link.kind === "custom" ? "" : link.active ? ` stroke-dasharray="7,4"` : ` stroke-dasharray="5,5"`;
    out.push(
      `<path d="${d}" fill="none" stroke="${stroke}" stroke-opacity="${strokeOpacity}" stroke-width="${widthPx}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`,
      `<circle cx="${link.to.x.toFixed(1)}" cy="${link.to.y.toFixed(1)}" r="${link.active ? "3.5" : "2.8"}" fill="${stroke}" fill-opacity="${strokeOpacity}"/>`,
    );
    if (link.label?.trim() && !options.redact) {
      const mx = (link.from.x + link.to.x) / 2;
      const my = (link.from.y + link.to.y) / 2;
      const lw = Math.round(measureTextPx(link.label.trim(), 10.5) + 14);
      out.push(
        `<rect x="${(mx - lw / 2).toFixed(1)}" y="${(my - 10).toFixed(1)}" width="${lw}" height="20" rx="6" fill="${palette.surface1}" stroke="${palette.accent}" stroke-opacity="0.5"/>`,
        `<text x="${mx.toFixed(1)}" y="${(my + 3.5).toFixed(1)}" text-anchor="middle" fill="${palette.fg}" font-family="${FONT_STACK}" font-size="10.5">${escapeXml(link.label.trim())}</text>`,
      );
    }
  };
  if (idleDispatchLinks.length > 0) {
    out.push(`<g opacity="0.26">`);
    for (const link of idleDispatchLinks) {
      const pts = link.points && link.points.length >= 2 ? link.points : [link.from, link.to];
      const d = buildRoundedSvgPath(pts, 10);
      // Pre-blend muted stroke color so rasterizers that ignore group opacity (e.g. ImageMagick MSVG) still render quiet idle traces.
      const mutedStroke = mixHex(palette.bg, linkColor(link), 0.34);
      out.push(
        `<path d="${d}" fill="none" stroke="${mutedStroke}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="5,5"/>`,
        `<circle cx="${link.to.x.toFixed(1)}" cy="${link.to.y.toFixed(1)}" r="2.6" fill="${mutedStroke}"/>`,
      );
    }
    out.push(`</g>`);
  }
  for (const link of brightLinks) {
    drawLinkPath(link, link.kind === "custom" ? "0.8" : "0.86", link.kind === "custom" ? 2 : 1.85);
  }

  // 3. Bucket Band Labels
  for (const band of layout.bands) {
    if (band.x < wb.x - 100 || band.x > wb.x + wb.w + 100 || band.y < wb.y - 60 || band.y > wb.y + wb.h + 60) continue;
    const label = `${statusText(band.bucket, isZh)} · ${band.count}`;
    out.push(
      `<text x="${band.x.toFixed(1)}" y="${(band.y + 18).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="12.5" font-weight="600">${escapeXml(label)}</text>`,
    );
  }

  // 4. Control Zone
  if (!options.hideControl && intersectsViewport(layout.ctrl, wb)) {
    drawControlZoneSvg(out, layout, palette, isZh);
  }

  // 5. Workspace Regions
  for (const reg of layout.regions) {
    if (!intersectsViewport(reg.rect, wb)) continue;
    drawRegionSvg(out, reg, palette, options, isZh);
  }

  // 6. All Cards (workspace cards & free cards)
  for (const cl of layout.cards) {
    if (!intersectsViewport(cl.rect, wb)) continue;
    drawCardSvg(out, cl, palette, options, isZh);
  }

  // 7. Archive Capsule
  if (layout.archive && intersectsViewport(layout.archive.rect, wb)) {
    const ar = layout.archive.rect;
    out.push(
      `<rect x="${ar.x.toFixed(1)}" y="${ar.y.toFixed(1)}" width="${ar.w.toFixed(1)}" height="${ar.h.toFixed(1)}" rx="14" fill="${palette.surface1}" stroke="${palette.border}" stroke-dasharray="6,4" stroke-width="1.3"/>`,
      `<text x="${(ar.x + 18).toFixed(1)}" y="${(ar.y + ar.h / 2 + 4.5).toFixed(1)}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="12.5" font-weight="600">${escapeXml(
        isZh ? `归档工作区 · ${layout.archive.count}` : `Archived workspaces · ${layout.archive.count}`,
      )}</text>`,
    );
  }

  // 8. AI Overlap Redline Boxes (hollow crisp dashed border so underlying cards remain 100% readable across all rasterizers)
  if (annotate && analysis.diagnostics.overlaps.length > 0) {
    for (const ov of analysis.diagnostics.overlaps) {
      if (!intersectsViewport(ov.rect, wb)) continue;
      out.push(
        `<rect x="${ov.rect.x.toFixed(1)}" y="${ov.rect.y.toFixed(1)}" width="${ov.rect.w.toFixed(1)}" height="${ov.rect.h.toFixed(1)}" rx="4" fill="none" stroke="${palette.danger}" stroke-width="2.4" stroke-dasharray="6,4"/>`,
      );
    }
  }

  out.push(`</g>`);

  // 9. Screen-space AI Set-of-Mark Badges & Coordinate Rulers (constant crisp size at any zoom!)
  if (annotate) {
    const toScreenX = (wx: number) => rulerLeft + (wx - wb.x) * scale;
    const toScreenY = (wy: number) => rulerTop + (wy - wb.y) * scale;

    // Overlap callout labels in screen space
    for (const ov of analysis.diagnostics.overlaps) {
      if (!intersectsViewport(ov.rect, wb)) continue;
      const cx = toScreenX(ov.rect.x + ov.rect.w / 2);
      const cy = toScreenY(ov.rect.y + ov.rect.h / 2);
      const tag = `OVERLAP ${ov.a}×${ov.b}`;
      const tw = Math.round(measureTextPx(tag, 9.5) + 12);
      out.push(
        `<rect x="${(cx - tw / 2).toFixed(1)}" y="${(cy - 9).toFixed(1)}" width="${tw}" height="18" rx="5" fill="${palette.danger}"/>`,
        `<text x="${cx.toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-family="${FONT_STACK}" font-size="9.5" font-weight="700">${escapeXml(tag)}</text>`,
      );
    }

    // Element mark badges
    for (const item of Object.values(analysis.legend)) {
      if (item.kind === "control" && options.hideControl) continue;
      if (!intersectsViewport(item.rect, wb)) continue;
      const sx = toScreenX(item.rect.x);
      const sy = toScreenY(item.rect.y);
      if (sx < rulerLeft - 24 || sx > width - 10 || sy < rulerTop - 16 || sy > height - footerHeight - 8) continue;
      if (item.kind === "section") {
        drawMarkBadge(out, item.mark, Math.max(rulerLeft + 2, sx - 2), Math.max(rulerTop + 2, sy - 20), palette.accent, palette.accentFg);
      } else if (item.kind === "workspace") {
        drawMarkBadge(out, item.mark, Math.max(rulerLeft + 2, sx + 4), Math.max(rulerTop + 2, sy - 9), palette.danger, "#ffffff");
      } else if (item.kind === "card") {
        const badgeW = Math.max(28, Math.round(measureTextPx(item.mark, 10.5) + 12));
        const rightAlignedX = toScreenX(item.rect.x + item.rect.w) - badgeW - 4;
        const badgeX = Math.max(rulerLeft + 2, Math.min(width - badgeW - 4, rightAlignedX));
        drawMarkBadge(out, item.mark, badgeX, Math.max(rulerTop + 2, sy - 10), palette.warn, "#13151d");
      } else if (item.kind === "control") {
        drawMarkBadge(out, item.mark, Math.max(rulerLeft + 2, sx + 4), Math.max(rulerTop + 2, sy - 9), palette.purple, "#13151d");
      } else if (item.kind === "archive") {
        drawMarkBadge(out, item.mark, Math.max(rulerLeft + 2, sx + 4), Math.max(rulerTop + 2, sy - 9), palette.fgMuted, palette.bg);
      }
    }

    // Coordinate Rulers (top X axis + left Y axis)
    out.push(
      `<rect x="0" y="0" width="${width}" height="${rulerTop}" fill="${palette.rulerBg}"/>`,
      `<rect x="0" y="0" width="${rulerLeft}" height="${height - footerHeight}" fill="${palette.rulerBg}"/>`,
      `<line x1="${rulerLeft}" y1="${rulerTop}" x2="${width}" y2="${rulerTop}" stroke="${palette.border}" stroke-width="1"/>`,
      `<line x1="${rulerLeft}" y1="${rulerTop}" x2="${rulerLeft}" y2="${height - footerHeight}" stroke="${palette.border}" stroke-width="1"/>`,
      `<text x="${(rulerLeft / 2).toFixed(1)}" y="${(rulerTop - 9).toFixed(1)}" text-anchor="middle" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="9">x/y</text>`,
    );

    const stepX = niceRulerStep(wb.w);
    const firstX = Math.ceil(wb.x / stepX) * stepX;
    for (let wx = firstX; wx <= wb.x + wb.w; wx += stepX) {
      const sx = toScreenX(wx);
      if (sx < rulerLeft + 18 || sx > width - 16) continue;
      out.push(
        `<line x1="${sx.toFixed(1)}" y1="${rulerTop - 5}" x2="${sx.toFixed(1)}" y2="${rulerTop}" stroke="${palette.fgMuted}" stroke-width="1"/>`,
        `<text x="${sx.toFixed(1)}" y="${rulerTop - 9}" text-anchor="middle" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="9.5">${Math.round(wx)}</text>`,
      );
    }

    const stepY = niceRulerStep(wb.h);
    const firstY = Math.ceil(wb.y / stepY) * stepY;
    for (let wy = firstY; wy <= wb.y + wb.h; wy += stepY) {
      const sy = toScreenY(wy);
      if (sy < rulerTop + 14 || sy > height - footerHeight - 10) continue;
      out.push(
        `<line x1="${rulerLeft - 5}" y1="${sy.toFixed(1)}" x2="${rulerLeft}" y2="${sy.toFixed(1)}" stroke="${palette.fgMuted}" stroke-width="1"/>`,
        `<text x="${(rulerLeft - 8).toFixed(1)}" y="${(sy + 3.5).toFixed(1)}" text-anchor="end" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="9.5">${Math.round(wy)}</text>`,
      );
    }
  }

  // 10. Optional Share Footer Bar
  if (footerHeight > 0 && options.footerLabel) {
    const fy = height - footerHeight;
    out.push(
      `<rect x="0" y="${fy}" width="${width}" height="${footerHeight}" fill="${palette.rulerBg}"/>`,
      `<line x1="0" y1="${fy}" x2="${width}" y2="${fy}" stroke="${palette.border}" stroke-width="1"/>`,
      `<text x="14" y="${fy + 20}" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="11" font-weight="500">${escapeXml(options.footerLabel)}</text>`,
      `<text x="${width - 14}" y="${fy + 20}" text-anchor="end" fill="${palette.fgMuted}" font-family="${FONT_STACK}" font-size="10.5">${width}×${height}</text>`,
    );
  }

  out.push(`</svg>`);

  // Filter legend to only elements visible inside the cropped viewport when scope !== overview
  const visibleLegend: Record<string, SnapshotLegendItem> = {};
  for (const [mark, item] of Object.entries(analysis.legend)) {
    if (item.kind === "control" && options.hideControl) continue;
    if ((options.scope ?? "overview") === "overview" || intersectsViewport(item.rect, wb)) {
      visibleLegend[mark] = item;
    }
  }

  return {
    svg: out.join("\n"),
    width,
    height,
    scale: Math.round(scale * 1000) / 1000,
    worldBounds: wb,
    rulerLeft,
    rulerTop,
    footerHeight,
    scopeLabel: frame.scopeLabel,
    legend: visibleLegend,
    diagnostics: analysis.diagnostics,
  };
}
