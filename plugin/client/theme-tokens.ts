import type { PluginTheme } from "@getpaseo/plugin";
import type { CardColor, CardKind } from "../shared/model";

// ---------- Color math (strictly derived from theme.colors) ----------

function parseRgb(color: string): [number, number, number] | null {
  const s = color.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      return [parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16)];
    }
    if (hex.length === 6 || hex.length === 8) {
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
    }
    return null;
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
}

export function withAlpha(color: string, alpha: number): string {
  const parsed = parseRgb(color);
  if (!parsed) return color;
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${parsed[0]}, ${parsed[1]}, ${parsed[2]}, ${a.toFixed(3)})`;
}

export function mixColor(base: string, tint: string, weight: number): string {
  const a = parseRgb(base);
  const b = parseRgb(tint);
  if (!a || !b) return base;
  const w = Math.max(0, Math.min(1, weight));
  const r = Math.round(a[0] * (1 - w) + b[0] * w);
  const g = Math.round(a[1] * (1 - w) + b[1] * w);
  const bl = Math.round(a[2] * (1 - w) + b[2] * w);
  return `rgb(${r}, ${g}, ${bl})`;
}

export function isLightTheme(theme: PluginTheme): boolean {
  const rgb = parseRgb(theme.colors.surface0);
  if (!rgb) return false;
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return lum > 0.55;
}

// ---------- Freeform card swatch palette ----------

export const CARD_COLORS: readonly CardColor[] = ["default", "amber", "blue", "green", "rose", "purple"];

export interface SwatchTokens {
  label: string;
  bg: string;
  border: string;
  strip: string;
  swatch: string;
}

/**
 * Generates Freeform-style sticky note & section tints anchored to `theme.colors`,
 * adapting smoothly to both light and dark Paseo themes.
 */
export function cardSwatch(theme: PluginTheme, color: CardColor | null | undefined, kind?: CardKind): SwatchTokens {
  const c = theme.colors;
  const light = isLightTheme(theme);
  const resolved: CardColor = color ?? (kind === "note" ? "amber" : "default");

  // Derive purple by blending accent + statusDanger so every swatch stays harmonious with the active theme.
  const purple = mixColor(c.accent, c.statusDanger, 0.45);
  const bgWeight = light ? 0.12 : 0.15;
  const borderWeight = light ? 0.35 : 0.42;

  switch (resolved) {
    case "amber":
      return {
        label: "暖黄",
        bg: mixColor(c.surface1, c.statusWarning, bgWeight),
        border: withAlpha(c.statusWarning, borderWeight),
        strip: c.statusWarning,
        swatch: c.statusWarning,
      };
    case "blue":
      return {
        label: "海蓝",
        bg: mixColor(c.surface1, c.accent, bgWeight),
        border: withAlpha(c.accent, borderWeight),
        strip: c.accent,
        swatch: c.accent,
      };
    case "green":
      return {
        label: "青绿",
        bg: mixColor(c.surface1, c.statusSuccess, bgWeight),
        border: withAlpha(c.statusSuccess, borderWeight),
        strip: c.statusSuccess,
        swatch: c.statusSuccess,
      };
    case "rose":
      return {
        label: "玫红",
        bg: mixColor(c.surface1, c.statusDanger, bgWeight),
        border: withAlpha(c.statusDanger, borderWeight),
        strip: c.statusDanger,
        swatch: c.statusDanger,
      };
    case "purple":
      return {
        label: "靛紫",
        bg: mixColor(c.surface1, purple, bgWeight),
        border: withAlpha(purple, borderWeight),
        strip: purple,
        swatch: purple,
      };
    default:
      return {
        label: "中性",
        bg: c.surface1,
        border: c.border,
        strip: c.foregroundMuted,
        swatch: c.foregroundMuted,
      };
  }
}

export const CARD_KIND_META: Record<CardKind, { label: string; icon: string; placeholder: string }> = {
  note: { label: "便签", icon: "StickyNote", placeholder: "支持 Markdown：# 标题、**加粗**、- [ ] 待办、`代码`…" },
  todo: { label: "待办", icon: "CheckSquare", placeholder: "要跟进的事项…" },
  link: { label: "链接", icon: "Link2", placeholder: "链接标题或说明…" },
  file: { label: "文件", icon: "FileText", placeholder: "文件说明或关注点…" },
  image: { label: "图片", icon: "Image", placeholder: "图片备注或说明（可选）…" },
};

export function chromeSurface(theme: PluginTheme): { bg: string; border: string } {
  return {
    bg: withAlpha(theme.colors.surface1, isLightTheme(theme) ? 0.92 : 0.88),
    border: withAlpha(theme.colors.border, 0.9),
  };
}
