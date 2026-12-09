/// <reference types="node" />
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  analyzeCanvasLayout,
  renderCanvasSvg,
  resolveSnapshotViewport,
  type LayoutDiagnostics,
  type SnapshotDetail,
  type SnapshotLegendItem,
  type SnapshotScope,
  type SnapshotTheme,
} from "../shared/canvas-render";
import type { SnapshotJobDomPayload } from "../shared/contracts";
import { toDataUri } from "../shared/images";
import { computeLayout, type Rect } from "../shared/layout";
import type { Board, Snapshot } from "../shared/model";
import { emitProjectEvent, hasProjectSubscribers } from "./events";
import { readProjectImage } from "./images";
import { projectStorageKey } from "./store";

const execFileAsync = promisify(execFile);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CLIENT_RASTER_TIMEOUT_MS = 2500;
const HEADLESS_RASTER_TIMEOUT_MS = 9000;
const MAX_SNAPSHOT_FILES_PER_PROJECT = 24;
const MAX_INLINE_IMAGE_CARDS = 8;

export type SnapshotRasterizer = "client-dom" | "client-svg" | "rsvg-convert" | "imagemagick" | "inkscape" | "svg_only" | "skipped";
export type SnapshotCaptureMode = "live_ui_dom" | "client_vector" | "headless_vector" | "svg_only" | "skipped";

export interface CaptureCanvasSnapshotOptions {
  scope?: SnapshotScope;
  sectionId?: string;
  workspaceId?: string;
  rect?: Rect;
  annotate?: boolean;
  theme?: SnapshotTheme;
  detail?: SnapshotDetail;
  showGrid?: boolean;
  showWires?: boolean;
  hideControl?: boolean;
  redact?: boolean;
  isZh?: boolean;
  /** Default true. Set false to skip SVG/PNG rendering and return instant geometry + diagnostics only. */
  render?: boolean;
}

export interface CaptureCanvasSnapshotResult {
  imagePath: string | null;
  pngPath: string | null;
  svgPath: string | null;
  mimeType: "image/png" | "image/svg+xml" | null;
  captureMode: SnapshotCaptureMode;
  rasterizer: SnapshotRasterizer;
  width: number;
  height: number;
  scale: number;
  worldBounds: Rect;
  revision: number;
  scope: SnapshotScope;
  scopeLabel: string;
  annotated: boolean;
  legend: Record<string, SnapshotLegendItem>;
  diagnostics: LayoutDiagnostics;
  hint: string;
}

function isPngBuffer(buf: Buffer): boolean {
  return buf.length > 64 && buf.subarray(0, 8).equals(PNG_MAGIC);
}

// ---------- Live Client Rasterization Bridge (Tier 1) ----------

interface ClientRasterResult {
  png: Buffer;
  mode: "client_dom" | "client_svg";
}

interface PendingSnapshotJob {
  svg: string;
  width: number;
  height: number;
  dom: SnapshotJobDomPayload;
  resolve: (result: ClientRasterResult | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pendingJobs = new Map<string, PendingSnapshotJob>();

export function getSnapshotJob(requestId: string): {
  found: boolean;
  svg?: string;
  width?: number;
  height?: number;
  dom?: SnapshotJobDomPayload;
} {
  const job = pendingJobs.get(requestId);
  if (!job) return { found: false };
  return { found: true, svg: job.svg, width: job.width, height: job.height, dom: job.dom };
}

export function submitSnapshotJob(requestId: string, pngBase64: string, mode: "client_dom" | "client_svg" = "client_dom"): boolean {
  const job = pendingJobs.get(requestId);
  if (!job) return false;
  const clean = pngBase64.replace(/^data:image\/png;base64,/i, "").trim();
  const buf = Buffer.from(clean, "base64");
  if (!isPngBuffer(buf)) return false;
  pendingJobs.delete(requestId);
  clearTimeout(job.timer);
  job.resolve({ png: buf, mode });
  return true;
}

export function disposeSnapshotJobs(): void {
  for (const [, job] of pendingJobs) {
    clearTimeout(job.timer);
    job.resolve(null);
  }
  pendingJobs.clear();
}

async function tryClientRasterize(
  projectId: string,
  svg: string,
  width: number,
  height: number,
  dom: SnapshotJobDomPayload,
): Promise<ClientRasterResult | null> {
  if (!hasProjectSubscribers(projectId)) return null;
  const requestId = `snap_${randomUUID()}`;
  return new Promise<ClientRasterResult | null>((resolve) => {
    const timer = setTimeout(() => {
      pendingJobs.delete(requestId);
      resolve(null);
    }, CLIENT_RASTER_TIMEOUT_MS);
    pendingJobs.set(requestId, { svg, width, height, dom, resolve, timer });
    emitProjectEvent(projectId, "snapshot_request", undefined, { requestId });
  });
}

// ---------- Headless Server Rasterizer Fallback Chain (Tier 2) ----------

let cachedCjkFont: string | null | undefined;

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function discoverSystemCjkFont(): Promise<string | null> {
  if (cachedCjkFont !== undefined) return cachedCjkFont;
  const candidates: string[] = [];
  if (process.platform === "darwin") {
    candidates.push(
      "/System/Library/Fonts/PingFang.ttc",
      "/System/Library/Fonts/STHeiti Light.ttc",
      "/System/Library/Fonts/Hiragino Sans GB.ttc",
      "/Library/Fonts/Arial Unicode.ttf",
    );
  } else if (process.platform === "win32") {
    candidates.push("C:\\Windows\\Fonts\\msyh.ttc", "C:\\Windows\\Fonts\\simhei.ttf");
  } else {
    try {
      const { stdout } = await execFileAsync("fc-match", ["-f", "%{file}", "sans-serif:lang=zh"], { timeout: 2000 });
      const matched = stdout.trim();
      if (matched) candidates.push(matched);
    } catch {
      // fontconfig unavailable; fall through to standard Linux paths.
    }
    candidates.push(
      "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
      "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
      "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
    );
  }
  for (const path of candidates) {
    if (await fileExists(path)) {
      cachedCjkFont = path;
      return path;
    }
  }
  cachedCjkFont = null;
  return null;
}

async function runRasterCommand(cmd: string, args: string[], pngPath: string): Promise<boolean> {
  try {
    await execFileAsync(cmd, args, { timeout: HEADLESS_RASTER_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 });
    const buf = await readFile(pngPath);
    return isPngBuffer(buf);
  } catch {
    return false;
  }
}

async function rasterizeSvgHeadless(svgPath: string, pngPath: string, width: number, height: number): Promise<SnapshotRasterizer | null> {
  // 1. librsvg (fast, native fontconfig CJK support)
  if (await runRasterCommand("rsvg-convert", ["-w", String(width), "-h", String(height), "-f", "png", "-o", pngPath, svgPath], pngPath)) {
    return "rsvg-convert";
  }

  // 2. ImageMagick (`magick` on v7, `convert` on v6) with explicit CJK font to prevent blank Chinese glyphs
  const cjkFont = await discoverSystemCjkFont();
  const fontArgs = cjkFont ? ["-font", cjkFont] : [];
  for (const bin of ["magick", "convert"]) {
    if (await runRasterCommand(bin, [...fontArgs, "-background", "none", svgPath, pngPath], pngPath)) {
      return "imagemagick";
    }
  }

  // 3. Inkscape CLI
  if (
    await runRasterCommand(
      "inkscape",
      ["--export-type=png", `--export-filename=${pngPath}`, "-w", String(width), "-h", String(height), svgPath],
      pngPath,
    )
  ) {
    return "inkscape";
  }

  return null;
}

// ---------- Snapshot Directory & Cleanup ----------

function snapshotProjectDir(projectId: string): string {
  const base = process.env.INFINIPANEL_SNAPSHOT_DIR?.trim() || join(tmpdir(), "infinipanel-snapshots");
  return join(base, projectStorageKey(projectId));
}

async function pruneOldSnapshots(dir: string): Promise<void> {
  try {
    const names = await readdir(dir);
    const snapshotFiles = names.filter((n) => n.endsWith(".png") || n.endsWith(".svg"));
    if (snapshotFiles.length <= MAX_SNAPSHOT_FILES_PER_PROJECT) return;
    const withTime = await Promise.all(
      snapshotFiles.map(async (name) => {
        const full = join(dir, name);
        const st = await stat(full).catch(() => null);
        return { full, mtime: st?.mtimeMs ?? 0 };
      }),
    );
    withTime.sort((a, b) => b.mtime - a.mtime);
    for (const old of withTime.slice(MAX_SNAPSHOT_FILES_PER_PROJECT)) {
      await rm(old.full, { force: true }).catch(() => undefined);
    }
  } catch {
    // Best-effort cleanup only.
  }
}

async function hydrateImageCards(projectId: string, board: Board): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const imageIds: string[] = [];
  for (const c of board.cards) {
    if (c.kind === "image" && c.imageId && !imageIds.includes(c.imageId)) {
      imageIds.push(c.imageId);
      if (imageIds.length >= MAX_INLINE_IMAGE_CARDS) break;
    }
  }
  await Promise.all(
    imageIds.map(async (imageId) => {
      try {
        const asset = await readProjectImage({ projectId, imageId });
        map.set(imageId, toDataUri(asset.mimeType, asset.dataBase64));
      } catch {
        // Ignore missing/unreadable image assets; renderer draws clean placeholder box.
      }
    }),
  );
  return map;
}

function safeTag(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "view";
}

/**
 * Generates a canvas snapshot (PNG + SVG) and spatial diagnostics for AI inspection.
 * Uses connected client `<canvas>` rasterization first, falling back seamlessly to headless CLI rasterizers.
 */
export async function captureCanvasSnapshot(
  input: { projectId: string; board: Board; snapshot: Snapshot; revision: number },
  options: CaptureCanvasSnapshotOptions = {},
): Promise<CaptureCanvasSnapshotResult> {
  const { projectId, board, snapshot, revision } = input;
  const scope: SnapshotScope = options.scope ?? "overview";
  const annotate = options.annotate ?? true;
  const shouldRender = options.render ?? true;
  const layout = computeLayout(board, snapshot);

  if (!shouldRender) {
    const analysis = analyzeCanvasLayout(layout, board, snapshot);
    const frame = resolveSnapshotViewport(layout, { ...options, scope, annotate });
    return {
      imagePath: null,
      pngPath: null,
      svgPath: null,
      mimeType: null,
      captureMode: "skipped",
      rasterizer: "skipped",
      width: frame.width,
      height: frame.height,
      scale: Math.round(frame.scale * 1000) / 1000,
      worldBounds: frame.worldBounds,
      revision,
      scope,
      scopeLabel: frame.scopeLabel,
      annotated: annotate,
      legend: analysis.legend,
      diagnostics: analysis.diagnostics,
      hint: "Diagnostics-only mode (render=false). Pass render=true to save a PNG snapshot you can inspect visually.",
    };
  }

  const requestedTheme: SnapshotTheme = options.theme ?? "auto";
  const imageDataUris = options.redact ? undefined : await hydrateImageCards(projectId, board);
  const rendered = renderCanvasSvg(layout, board, snapshot, {
    ...options,
    theme: requestedTheme,
    scope,
    annotate,
    isZh: options.isZh ?? true,
    showGrid: options.showGrid ?? true,
    showWires: options.showWires ?? true,
    imageDataUris,
  });

  const dir = snapshotProjectDir(projectId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = `${safeTag(scope)}-r${revision}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  const svgPath = join(dir, `${stamp}.svg`);
  const pngPath = join(dir, `${stamp}.png`);
  await writeFile(svgPath, rendered.svg, { encoding: "utf8", mode: 0o600 });

  let captureMode: SnapshotCaptureMode = "svg_only";
  let rasterizer: SnapshotRasterizer = "svg_only";
  let finalPngPath: string | null = null;

  const domLegend: SnapshotJobDomPayload["legend"] = {};
  for (const [k, v] of Object.entries(rendered.legend)) {
    domLegend[k] = { mark: v.mark, kind: v.kind, rect: v.rect };
  }
  const domPayload: SnapshotJobDomPayload = {
    worldBounds: rendered.worldBounds,
    scale: rendered.scale,
    scope,
    theme: requestedTheme,
    annotate,
    showGrid: options.showGrid ?? true,
    hideControl: Boolean(options.hideControl),
    redact: Boolean(options.redact),
    rulerLeft: rendered.rulerLeft,
    rulerTop: rendered.rulerTop,
    legend: domLegend,
    overlaps: rendered.diagnostics.overlaps.map((o) => ({ a: o.a, b: o.b, rect: o.rect })),
  };

  // Tier 1: Live connected Paseo Web/Electron client (WYSIWYG live UI DOM preferred, falls back to client SVG)
  const clientRes = await tryClientRasterize(projectId, rendered.svg, rendered.width, rendered.height, domPayload);
  if (clientRes) {
    await writeFile(pngPath, clientRes.png, { mode: 0o600 });
    finalPngPath = pngPath;
    if (clientRes.mode === "client_dom") {
      captureMode = "live_ui_dom";
      rasterizer = "client-dom";
    } else {
      captureMode = "client_vector";
      rasterizer = "client-svg";
    }
  } else {
    // Tier 2: Headless server vector rasterizer fallback chain (when no UI window is open)
    const headless = await rasterizeSvgHeadless(svgPath, pngPath, rendered.width, rendered.height);
    if (headless) {
      finalPngPath = pngPath;
      captureMode = "headless_vector";
      rasterizer = headless;
    } else {
      await rm(pngPath, { force: true }).catch(() => undefined);
    }
  }

  void pruneOldSnapshots(dir);

  const imagePath = finalPngPath ?? svgPath;
  const mimeType: "image/png" | "image/svg+xml" = finalPngPath ? "image/png" : "image/svg+xml";
  const overlapNote =
    rendered.diagnostics.overlaps.length > 0
      ? ` Detected ${rendered.diagnostics.overlaps.length} overlap(s) highlighted in red.`
      : " No bounding-box overlaps detected.";
  const sourceNote =
    captureMode === "live_ui_dom"
      ? "Captured WYSIWYG directly from the live open UI canvas."
      : captureMode === "headless_vector"
        ? "No live UI window open; rendered via headless vector fallback."
        : captureMode === "client_vector"
          ? "Rendered via client vector fallback (viewport not mounted)."
          : "PNG rasterizer unavailable; saved vector SVG.";

  return {
    imagePath,
    pngPath: finalPngPath,
    svgPath,
    mimeType,
    captureMode,
    rasterizer,
    width: rendered.width,
    height: rendered.height,
    scale: rendered.scale,
    worldBounds: rendered.worldBounds,
    revision,
    scope,
    scopeLabel: rendered.scopeLabel,
    annotated: annotate,
    legend: rendered.legend,
    diagnostics: rendered.diagnostics,
    hint: finalPngPath
      ? `${sourceNote} Call your image/file reader on "${finalPngPath}" to inspect visually. Badges like [W1], [S1], [C1], [CTRL] map directly to IDs and rects in legend.${overlapNote}`
      : `${sourceNote} SVG saved to "${svgPath}". Use legend and diagnostics for exact geometry.${overlapNote}`,
  };
}
