import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Image, Platform, Pressable, Text, View } from "react-native";
import {
  DARK_PALETTE,
  LIGHT_PALETTE,
  paletteFromThemeColors,
  renderCanvasSvg,
  type RenderedCanvasSnapshot,
} from "../shared/canvas-render";
import type { CanvasLayout, Rect } from "../shared/layout";
import type { Board, Snapshot } from "../shared/model";
import { useLang } from "./i18n";
import { getCachedImageUri } from "./image-cache";
import { withAlpha } from "./theme-tokens";
import {
  captureLiveCanvasDomWeb,
  copyPngDataUrlToClipboardWeb,
  downloadSnapshotFileWeb,
  rasterizeSvgToPngWeb,
  webCursor,
} from "./web";

export type ExportScopeChoice = "overview" | "view" | "section" | "workspace";

export interface ExportTargetPreset {
  scope: ExportScopeChoice;
  sectionId?: string;
  workspaceId?: string;
}

function sanitizeFilename(raw: string): string {
  return raw
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "canvas";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ExportSnapshotModal({
  open,
  onClose,
  theme,
  projectId,
  projectName,
  board,
  snapshot,
  layout,
  showWires,
  currentViewWorldRect,
  getWorldNode,
  initialTarget,
}: {
  open: boolean;
  onClose(): void;
  theme: PluginTheme;
  projectId: string;
  projectName: string;
  board: Board;
  snapshot: Snapshot;
  layout: CanvasLayout;
  showWires: boolean;
  currentViewWorldRect?: Rect | null;
  getWorldNode?(): unknown;
  initialTarget?: ExportTargetPreset | null;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const toast = useToast();

  const [scope, setScope] = useState<ExportScopeChoice>("overview");
  const [sectionId, setSectionId] = useState<string>("");
  const [workspaceId, setWorkspaceId] = useState<string>("");
  const [themeChoice, setThemeChoice] = useState<"current" | "dark" | "light">("current");
  const [pixelRatio, setPixelRatio] = useState<1 | 2>(2);
  const [showGrid, setShowGrid] = useState(true);
  const [hideControl, setHideControl] = useState(false);
  const [redact, setRedact] = useState(false);
  const [annotate, setAnnotate] = useState(false);
  const [includeFooter, setIncludeFooter] = useState(true);

  const [pngPreview, setPngPreview] = useState<{
    dataUrl: string;
    bytes: number;
    width: number;
    height: number;
    mode: "wysiwyg" | "vector";
  } | null>(null);
  const [rendering, setRendering] = useState(false);
  const [copying, setCopying] = useState(false);

  // Apply initial preset whenever modal opens
  useEffect(() => {
    if (!open) return;
    const nextScope = initialTarget?.scope ?? "overview";
    setScope(nextScope);
    setSectionId(initialTarget?.sectionId ?? layout.sections[0]?.section.id ?? "");
    setWorkspaceId(initialTarget?.workspaceId ?? layout.regions[0]?.workspace.id ?? "");
  }, [open, initialTarget, layout.sections, layout.regions]);

  const effectiveScope: ExportScopeChoice = useMemo(() => {
    if (scope === "section" && !layout.sections.length) return "overview";
    if (scope === "workspace" && !layout.regions.length) return "overview";
    if (scope === "view" && !currentViewWorldRect) return "overview";
    return scope;
  }, [scope, layout.sections.length, layout.regions.length, currentViewWorldRect]);

  const activeSectionId = useMemo(() => {
    if (layout.sections.some((s) => s.section.id === sectionId)) return sectionId;
    return layout.sections[0]?.section.id ?? "";
  }, [layout.sections, sectionId]);

  const activeWorkspaceId = useMemo(() => {
    if (layout.regions.some((r) => r.workspace.id === workspaceId)) return workspaceId;
    return layout.regions[0]?.workspace.id ?? "";
  }, [layout.regions, workspaceId]);

  const currentPalette = useMemo(() => paletteFromThemeColors(theme.colors), [theme.colors]);
  const footerText = useMemo(() => {
    if (!includeFooter) return null;
    const today = new Date().toISOString().slice(0, 10);
    return `InfiniPanel · ${projectName} · ${today}`;
  }, [includeFooter, projectName]);

  const rendered: RenderedCanvasSnapshot | null = useMemo(() => {
    if (!open) return null;
    const palette =
      themeChoice === "dark"
        ? DARK_PALETTE
        : themeChoice === "light"
          ? LIGHT_PALETTE
          : currentPalette;
    const imageDataUris = new Map<string, string>();
    for (const card of board.cards) {
      if (card.kind === "image" && card.imageId) {
        const uri = getCachedImageUri(projectId, card.imageId);
        if (uri) imageDataUris.set(card.imageId, uri);
      }
    }
    try {
      const renderScope = effectiveScope === "view" ? "rect" : effectiveScope;
      return renderCanvasSvg(layout, board, snapshot, {
        scope: renderScope,
        sectionId: renderScope === "section" ? activeSectionId : undefined,
        workspaceId: renderScope === "workspace" ? activeWorkspaceId : undefined,
        rect: renderScope === "rect" ? (currentViewWorldRect ?? undefined) : undefined,
        palette,
        pixelRatio,
        detail: "standard",
        showGrid,
        showWires,
        hideControl,
        redact,
        annotate,
        isZh,
        footerLabel: footerText,
        imageDataUris,
      });
    } catch {
      return null;
    }
  }, [
    open,
    themeChoice,
    currentPalette,
    board,
    projectId,
    effectiveScope,
    activeSectionId,
    activeWorkspaceId,
    currentViewWorldRect,
    layout,
    snapshot,
    pixelRatio,
    showGrid,
    showWires,
    hideControl,
    redact,
    annotate,
    isZh,
    footerText,
  ]);

  useEffect(() => {
    if (!open || !rendered) {
      setPngPreview(null);
      setRendering(false);
      return;
    }
    if (Platform.OS !== "web") {
      setPngPreview(null);
      setRendering(false);
      return;
    }
    let canceled = false;
    setRendering(true);

    const run = async () => {
      const worldNode = getWorldNode?.() ?? null;
      const themeMatchesLive =
        themeChoice === "current" ||
        (themeChoice === "light" && currentPalette.isLight) ||
        (themeChoice === "dark" && !currentPalette.isLight);

      if (worldNode && themeMatchesLive) {
        const livePng = await captureLiveCanvasDomWeb(worldNode, {
          worldBounds: rendered.worldBounds,
          width: rendered.width,
          height: rendered.height,
          scale: rendered.scale,
          backgroundColor: c.surface0,
          dotColor: withAlpha(c.foregroundMuted, 0.24),
          showGrid,
          hideControl,
          hideSections: effectiveScope === "workspace",
          redact,
          rulerLeft: rendered.rulerLeft,
          rulerTop: rendered.rulerTop,
          footerHeight: rendered.footerHeight,
          footerLabel: footerText,
          annotate,
          legend: rendered.legend,
          overlaps: rendered.diagnostics.overlaps,
          palette: currentPalette,
        });
        if (!canceled && livePng) {
          setRendering(false);
          setPngPreview({ dataUrl: livePng.dataUrl, bytes: livePng.bytes, width: rendered.width, height: rendered.height, mode: "wysiwyg" });
          return;
        }
      }

      const fallback = await rasterizeSvgToPngWeb(rendered.svg, rendered.width, rendered.height);
      if (canceled) return;
      setRendering(false);
      if (fallback) {
        setPngPreview({ dataUrl: fallback.dataUrl, bytes: fallback.bytes, width: rendered.width, height: rendered.height, mode: "vector" });
      } else {
        setPngPreview(null);
      }
    };

    void run();
    return () => {
      canceled = true;
    };
  }, [
    open,
    rendered,
    getWorldNode,
    themeChoice,
    currentPalette,
    c.surface0,
    c.foregroundMuted,
    showGrid,
    hideControl,
    effectiveScope,
    redact,
    footerText,
    annotate,
  ]);

  const filenameBase = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const scopePart = rendered ? sanitizeFilename(rendered.scopeLabel) : effectiveScope;
    return `infinipanel-${sanitizeFilename(projectName)}-${scopePart}-${today}`;
  }, [projectName, rendered, effectiveScope]);

  const handleCopyPng = async () => {
    if (!pngPreview) return;
    setCopying(true);
    try {
      const ok = await copyPngDataUrlToClipboardWeb(pngPreview.dataUrl);
      if (ok) toast.show(L("Canvas PNG copied to clipboard", "画布 PNG 截图已复制到剪贴板"), { variant: "success" });
      else toast.error(L("Clipboard image copy unavailable in this browser — use Download PNG", "当前浏览器不支持图片剪贴板写入，请使用下载 PNG"));
    } finally {
      setCopying(false);
    }
  };

  const handleDownloadPng = () => {
    if (!pngPreview) return;
    const ok = downloadSnapshotFileWeb({ kind: "png", dataUrl: pngPreview.dataUrl }, `${filenameBase}.png`);
    if (ok) toast.show(L(`Saved ${filenameBase}.png`, `已导出 ${filenameBase}.png`), { variant: "success" });
  };

  const handleDownloadSvg = () => {
    if (!rendered) return;
    const ok = downloadSnapshotFileWeb({ kind: "svg", svg: rendered.svg }, `${filenameBase}.svg`);
    if (ok) toast.show(L(`Saved ${filenameBase}.svg`, `已导出 ${filenameBase}.svg`), { variant: "success" });
  };

  const chip = (label: string, active: boolean, onPress: () => void, disabled?: boolean) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        {
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: active ? c.accent : c.border,
          backgroundColor: active ? withAlpha(c.accent, 0.16) : c.surface0,
          opacity: disabled ? 0.42 : 1,
        },
        webCursor(disabled ? "default" : "pointer"),
      ]}
    >
      <Text style={{ color: active ? c.accent : c.foreground, fontSize: 12, fontWeight: active ? "600" : "500" }}>{label}</Text>
    </Pressable>
  );

  const toggleChip = (icon: string, label: string, active: boolean, onPress: () => void) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      onPress={onPress}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 9,
          paddingVertical: 5,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: active ? withAlpha(c.accent, 0.65) : c.border,
          backgroundColor: active ? withAlpha(c.accent, 0.14) : c.surface0,
        },
        webCursor("pointer"),
      ]}
    >
      <Icon name={icon} size={12.5} color={active ? c.accent : c.foregroundMuted} />
      <Text style={{ color: active ? c.accent : c.foreground, fontSize: 12, fontWeight: active ? "600" : "500" }}>{label}</Text>
    </Pressable>
  );

  const previewUri = pngPreview?.dataUrl ?? (rendered ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rendered.svg)}` : null);

  return (
    <Modal open={open} onOpenChange={(v) => !v && onClose()} title={L("Export & Share Canvas", "截图与分享画布")}>
      <Modal.Content contentContainerStyle={{ padding: 18, gap: 14 }}>
        {/* Live Preview Frame */}
        <View
          style={{
            borderRadius: 12,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.surface0,
            overflow: "hidden",
            alignItems: "center",
            justifyContent: "center",
            height: 250,
            padding: 10,
          }}
        >
          {previewUri ? (
            <Image
              source={{ uri: previewUri }}
              resizeMode="contain"
              style={{ width: "100%", height: "100%" }}
            />
          ) : (
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>{L("Preparing preview…", "正在生成预览…")}</Text>
          )}
          {pngPreview ? (
            <View
              style={{
                position: "absolute",
                left: 10,
                top: 10,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 8,
                paddingVertical: 3.5,
                borderRadius: 7,
                backgroundColor: withAlpha(c.surface1, 0.92),
                borderWidth: 1,
                borderColor: pngPreview.mode === "wysiwyg" ? withAlpha(c.statusSuccess, 0.5) : c.border,
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: pngPreview.mode === "wysiwyg" ? c.statusSuccess : c.foregroundMuted,
                }}
              />
              <Text
                style={{
                  color: pngPreview.mode === "wysiwyg" ? c.statusSuccess : c.foregroundMuted,
                  fontSize: 10.5,
                  fontWeight: "600",
                }}
              >
                {pngPreview.mode === "wysiwyg"
                  ? L("WYSIWYG · Live UI", "所见即所得 · 真实 UI")
                  : L("Vector · Alt theme", "向量重绘 · 异色主题")}
              </Text>
            </View>
          ) : null}
          {rendered ? (
            <View
              style={{
                position: "absolute",
                right: 10,
                bottom: 10,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 8,
                paddingVertical: 3.5,
                borderRadius: 7,
                backgroundColor: withAlpha(c.surface1, 0.92),
                borderWidth: 1,
                borderColor: c.border,
              }}
            >
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
                {rendered.width}×{rendered.height}
                {pngPreview ? ` · ${formatBytes(pngPreview.bytes)}` : rendering ? ` · ${L("rendering…", "渲染中…")}` : ""}
              </Text>
              {rendered.diagnostics.overlaps.length > 0 ? (
                <Text style={{ color: c.statusWarning, fontSize: 11, fontWeight: "600" }}>
                  · {L(`${rendered.diagnostics.overlaps.length} overlap`, `${rendered.diagnostics.overlaps.length} 处重叠`)}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>

        {/* Scope Selector */}
        <View style={{ gap: 7 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}>{L("Capture Scope", "截图范围")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {chip(L("Full canvas", "全部画布"), effectiveScope === "overview", () => setScope("overview"))}
            {chip(L("Current view", "当前视野"), effectiveScope === "view", () => setScope("view"), !currentViewWorldRect)}
            {chip(L("Section", "单个分区"), effectiveScope === "section", () => setScope("section"), layout.sections.length === 0)}
            {chip(L("Workspace", "单个工作区"), effectiveScope === "workspace", () => setScope("workspace"), layout.regions.length === 0)}
          </View>
          {effectiveScope === "section" && layout.sections.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingTop: 2 }}>
              {layout.sections.map((s) => chip(s.section.title, activeSectionId === s.section.id, () => setSectionId(s.section.id)))}
            </ScrollView>
          ) : null}
          {effectiveScope === "workspace" && layout.regions.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingTop: 2 }}>
              {layout.regions.map((r) => chip(r.workspace.name, activeWorkspaceId === r.workspace.id, () => setWorkspaceId(r.workspace.id)))}
            </ScrollView>
          ) : null}
        </View>

        {/* Theme & Resolution */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
          <View style={{ gap: 6 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}>{L("Theme", "画布主题")}</Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              {chip(L("Current", "跟随当前"), themeChoice === "current", () => setThemeChoice("current"))}
              {chip(L("Dark", "深色"), themeChoice === "dark", () => setThemeChoice("dark"))}
              {chip(L("Light", "浅色"), themeChoice === "light", () => setThemeChoice("light"))}
            </View>
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}>{L("Resolution", "清晰度")}</Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              {chip("1×", pixelRatio === 1, () => setPixelRatio(1))}
              {chip(L("2× Crisp", "2× 高清"), pixelRatio === 2, () => setPixelRatio(2))}
            </View>
          </View>
        </View>

        {/* Privacy & Visual Toggles */}
        <View style={{ gap: 6 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}>{L("Options", "显示与脱敏选项")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {toggleChip("Layers", L("Dot grid", "点阵背景"), showGrid, () => setShowGrid((v) => !v))}
            {toggleChip("Eye", L("Hide control zone", "隐藏控制区"), hideControl, () => setHideControl((v) => !v))}
            {toggleChip("Lock", L("Redact card text", "隐私脱敏（隐藏正文）"), redact, () => setRedact((v) => !v))}
            {toggleChip("Compass", L("AI IDs & rulers", "叠加编号与坐标尺"), annotate, () => setAnnotate((v) => !v))}
            {toggleChip("StickyNote", L("Footer label", "底部标题栏"), includeFooter, () => setIncludeFooter((v) => !v))}
          </View>
        </View>

        {/* Actions */}
        {Platform.OS === "web" ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
            <Pressable
              accessibilityRole="button"
              disabled={!rendered}
              onPress={handleDownloadSvg}
              style={[
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: c.border,
                  backgroundColor: c.surface0,
                  opacity: rendered ? 1 : 0.45,
                },
                webCursor("pointer"),
              ]}
            >
              <Icon name="FileText" size={14} color={c.foreground} />
              <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>{L("Download SVG", "下载 SVG")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!pngPreview || rendering}
              onPress={handleDownloadPng}
              style={[
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: c.border,
                  backgroundColor: c.surface0,
                  opacity: pngPreview && !rendering ? 1 : 0.45,
                },
                webCursor("pointer"),
              ]}
            >
              <Icon name="ExternalLink" size={14} color={c.foreground} />
              <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>{L("Download PNG", "下载 PNG")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!pngPreview || rendering || copying}
              onPress={() => void handleCopyPng()}
              style={[
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 9,
                  backgroundColor: c.accent,
                  opacity: pngPreview && !rendering && !copying ? 1 : 0.5,
                },
                webCursor("pointer"),
              ]}
            >
              <Icon name="Image" size={14} color={c.accentForeground} />
              <Text style={{ color: c.accentForeground, fontSize: 12.5, fontWeight: "600" }}>
                {copying ? L("Copying…", "复制中…") : L("Copy PNG", "复制 PNG 到剪贴板")}
              </Text>
            </Pressable>
          </View>
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {L("PNG clipboard copy and file downloads are available on Paseo Desktop / Web.", "PNG 剪贴板复制与文件导出目前支持 Paseo 桌面端与 Web 端。")}
          </Text>
        )}
      </Modal.Content>
    </Modal>
  );
}
