/**
 * Pure React Native sticky-note Markdown renderer (Web, Electron, iOS, Android).
 * Compact Freeform-tuned typography, interactive `- [ ]` / `- [x]` checkboxes,
 * code blocks, blockquotes, lists, links, and tables — strictly themed from `theme.colors`.
 */

import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useMemo } from "react";
import { Platform, Pressable, Text, View, type TextStyle } from "react-native";
import { parseMarkdownBlocks, parseMarkdownInline, type MdBlock, type MdInline } from "../shared/markdown";
import { withAlpha } from "./theme-tokens";
import { webCursor } from "./web";

const MONO_FONT = Platform.OS === "ios" ? "Menlo" : "monospace";

/** Safe React component detector that handles plain functions, React.memo, and React.forwardRef. */
export function isReactComponent(value: unknown): boolean {
  return typeof value === "function" || (typeof value === "object" && value !== null);
}

function renderInlineNodes(
  nodes: MdInline[],
  opts: {
    theme: PluginTheme;
    baseStyle: TextStyle;
    onOpenUrl?: (url: string) => void;
    keyPrefix: string;
  },
): React.ReactNode[] {
  const c = opts.theme.colors;
  return nodes.map((node, idx) => {
    const key = `${opts.keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return <Text key={key}>{node.text}</Text>;
      case "code":
        return (
          <Text
            key={key}
            style={{
              fontFamily: MONO_FONT,
              fontSize: Math.max(10.5, (opts.baseStyle.fontSize ?? 12.5) - 1),
              color: c.accent,
              backgroundColor: withAlpha(c.surface0, 0.85),
            }}
          >
            {` ${node.text} `}
          </Text>
        );
      case "strong":
        return (
          <Text key={key} style={{ fontWeight: "700" }}>
            {renderInlineNodes(node.children, { ...opts, keyPrefix: key })}
          </Text>
        );
      case "em":
        return (
          <Text key={key} style={{ fontStyle: "italic" }}>
            {renderInlineNodes(node.children, { ...opts, keyPrefix: key })}
          </Text>
        );
      case "strike":
        return (
          <Text key={key} style={{ textDecorationLine: "line-through", color: c.foregroundMuted }}>
            {renderInlineNodes(node.children, { ...opts, keyPrefix: key })}
          </Text>
        );
      case "link":
        return (
          <Text
            key={key}
            accessibilityRole="link"
            onPress={
              opts.onOpenUrl
                ? (e) => {
                    (e as { stopPropagation?: () => void }).stopPropagation?.();
                    opts.onOpenUrl?.(node.url);
                  }
                : undefined
            }
            style={[
              {
                color: c.accent,
                textDecorationLine: "underline",
              },
              opts.onOpenUrl ? (webCursor("pointer") as TextStyle) : null,
            ]}
          >
            {node.label}
          </Text>
        );
    }
  });
}

function InlineText({
  text,
  theme,
  style,
  onOpenUrl,
  numberOfLines,
}: {
  text: string;
  theme: PluginTheme;
  style: TextStyle;
  onOpenUrl?: (url: string) => void;
  numberOfLines?: number;
}) {
  const nodes = useMemo(() => parseMarkdownInline(text), [text]);
  return (
    <Text numberOfLines={numberOfLines} style={style}>
      {renderInlineNodes(nodes, { theme, baseStyle: style, onOpenUrl, keyPrefix: "in" })}
    </Text>
  );
}

const HEADING_STYLE: Record<1 | 2 | 3 | 4, { fontSize: number; lineHeight: number; fontWeight: "700" | "600" }> = {
  1: { fontSize: 15.5, lineHeight: 21, fontWeight: "700" },
  2: { fontSize: 14, lineHeight: 19.5, fontWeight: "700" },
  3: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  4: { fontSize: 12.5, lineHeight: 17.5, fontWeight: "600" },
};

export const NoteMarkdown = memo(function NoteMarkdown({
  theme,
  text,
  accentColor,
  compact = false,
  onOpenUrl,
  onToggleTask,
}: {
  theme: PluginTheme;
  text: string;
  accentColor?: string;
  compact?: boolean;
  onOpenUrl?(url: string): void;
  onToggleTask?(lineIndex: number): void;
}) {
  const c = theme.colors;
  const accent = accentColor ?? c.accent;
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  const bodySize = compact ? 12 : 12.5;
  const bodyLineHeight = compact ? 17 : 18;
  const baseTextStyle: TextStyle = { color: c.foreground, fontSize: bodySize, lineHeight: bodyLineHeight };

  if (!blocks.length) return null;

  const renderBlock = (block: MdBlock, idx: number) => {
    switch (block.type) {
      case "heading": {
        const hs = HEADING_STYLE[block.level];
        const scale = compact ? 0.92 : 1;
        return (
          <InlineText
            key={idx}
            text={block.text}
            theme={theme}
            onOpenUrl={onOpenUrl}
            style={{
              color: c.foreground,
              fontSize: Math.round(hs.fontSize * scale * 2) / 2,
              lineHeight: Math.round(hs.lineHeight * scale),
              fontWeight: hs.fontWeight,
              marginTop: idx === 0 ? 0 : 2,
            }}
          />
        );
      }

      case "paragraph":
        return (
          <View key={idx} style={{ gap: 2 }}>
            {block.lines.map((line, li) => (
              <InlineText key={li} text={line} theme={theme} style={baseTextStyle} onOpenUrl={onOpenUrl} />
            ))}
          </View>
        );

      case "hr":
        return (
          <View
            key={idx}
            style={{
              height: 1,
              backgroundColor: withAlpha(c.border, 0.8),
              marginVertical: 3,
            }}
          />
        );

      case "blockquote":
        return (
          <View
            key={idx}
            style={{
              borderLeftWidth: 2.5,
              borderLeftColor: withAlpha(accent, 0.78),
              backgroundColor: withAlpha(c.surface0, 0.42),
              paddingLeft: 8,
              paddingRight: 6,
              paddingVertical: 4,
              borderTopRightRadius: 6,
              borderBottomRightRadius: 6,
              gap: 2,
            }}
          >
            {block.lines.map((line, li) => (
              <InlineText
                key={li}
                text={line}
                theme={theme}
                onOpenUrl={onOpenUrl}
                style={{ color: c.foregroundMuted, fontSize: bodySize - 0.5, lineHeight: bodyLineHeight - 1, fontStyle: "italic" }}
              />
            ))}
          </View>
        );

      case "code":
        return (
          <View
            key={idx}
            style={{
              borderRadius: 7,
              borderWidth: 1,
              borderColor: withAlpha(c.border, 0.75),
              backgroundColor: withAlpha(c.surface0, 0.78),
              paddingHorizontal: 8,
              paddingVertical: 6,
              gap: 3,
            }}
          >
            {block.lang ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 9.5, fontFamily: MONO_FONT, fontWeight: "600" }}>
                {block.lang}
              </Text>
            ) : null}
            <Text style={{ color: c.foreground, fontSize: 11, lineHeight: 15.5, fontFamily: MONO_FONT }}>
              {block.code}
            </Text>
          </View>
        );

      case "list":
        return (
          <View key={idx} style={{ gap: 3 }}>
            {block.items.map((item, li) => {
              const padLeft = item.indent * 12;
              if (item.kind === "task") {
                const checked = Boolean(item.checked);
                const box = (
                  <View
                    style={{
                      width: 14,
                      height: 14,
                      marginTop: 2,
                      borderRadius: 4,
                      borderWidth: 1.5,
                      borderColor: checked ? c.statusSuccess : c.foregroundMuted,
                      backgroundColor: checked ? c.statusSuccess : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {checked ? <Icon name="Check" size={9} color={c.accentForeground} /> : null}
                  </View>
                );
                return (
                  <View key={li} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, paddingLeft: padLeft }}>
                    {onToggleTask ? (
                      <Pressable
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked }}
                        hitSlop={6}
                        onPress={(e) => {
                          (e as { stopPropagation?: () => void }).stopPropagation?.();
                          onToggleTask(item.lineIndex);
                        }}
                        style={webCursor("pointer")}
                      >
                        {box}
                      </Pressable>
                    ) : (
                      box
                    )}
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <InlineText
                        text={item.text}
                        theme={theme}
                        onOpenUrl={onOpenUrl}
                        style={{
                          ...baseTextStyle,
                          color: checked ? c.foregroundMuted : c.foreground,
                          textDecorationLine: checked ? "line-through" : "none",
                        }}
                      />
                    </View>
                  </View>
                );
              }

              const marker = item.kind === "ordered" ? item.marker ?? `${li + 1}.` : item.indent > 0 ? "◦" : "•";
              return (
                <View key={li} style={{ flexDirection: "row", alignItems: "flex-start", gap: 5, paddingLeft: padLeft }}>
                  <Text
                    style={{
                      color: item.kind === "ordered" ? c.foregroundMuted : accent,
                      fontSize: bodySize,
                      lineHeight: bodyLineHeight,
                      minWidth: item.kind === "ordered" ? 16 : 9,
                      fontWeight: item.kind === "ordered" ? "500" : "700",
                    }}
                  >
                    {marker}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <InlineText text={item.text} theme={theme} style={baseTextStyle} onOpenUrl={onOpenUrl} />
                  </View>
                </View>
              );
            })}
          </View>
        );

      case "table":
        return (
          <View
            key={idx}
            style={{
              borderRadius: 7,
              borderWidth: 1,
              borderColor: withAlpha(c.border, 0.8),
              backgroundColor: withAlpha(c.surface0, 0.55),
              overflow: "hidden",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                backgroundColor: withAlpha(c.surface2, 0.7),
                borderBottomWidth: 1,
                borderBottomColor: withAlpha(c.border, 0.8),
              }}
            >
              {block.headers.map((h, ci) => (
                <View key={ci} style={{ flex: 1, paddingHorizontal: 6, paddingVertical: 4, minWidth: 0 }}>
                  <InlineText
                    text={h}
                    theme={theme}
                    onOpenUrl={onOpenUrl}
                    style={{ color: c.foreground, fontSize: 11, lineHeight: 15, fontWeight: "600" }}
                  />
                </View>
              ))}
            </View>
            {block.rows.map((row, ri) => (
              <View
                key={ri}
                style={{
                  flexDirection: "row",
                  borderTopWidth: ri === 0 ? 0 : 1,
                  borderTopColor: withAlpha(c.border, 0.45),
                }}
              >
                {row.map((cell, ci) => (
                  <View key={ci} style={{ flex: 1, paddingHorizontal: 6, paddingVertical: 3.5, minWidth: 0 }}>
                    <InlineText
                      text={cell}
                      theme={theme}
                      onOpenUrl={onOpenUrl}
                      style={{ color: c.foreground, fontSize: 11, lineHeight: 15 }}
                    />
                  </View>
                ))}
              </View>
            ))}
          </View>
        );
    }
  };

  return <View style={{ gap: compact ? 4 : 5 }}>{blocks.map(renderBlock)}</View>;
});
