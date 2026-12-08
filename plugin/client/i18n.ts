/**
 * Bilingual i18n helper (English default + Simplified Chinese `zh-CN`) backed by
 * Paseo's official `defineTranslations` / `useTranslation` runtime.
 * Switching Settings -> Language in Paseo updates every mounted InfiniPanel view live.
 */

import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import type { CardColor, CardKind, WorkspaceStatus } from "../shared/model";

export const messages = defineTranslations({
  resources: {
    en: {
      appName: "InfiniPanel",
      boardTitle: "InfiniPanel Canvas",
      boardTitleProject: "{{name}} · Canvas",
      openCommand: "Open InfiniPanel",
      openProjectCommand: "Open current project in InfiniPanel",
    },
    "zh-CN": {
      appName: "InfiniPanel",
      boardTitle: "InfiniPanel 画布",
      boardTitleProject: "{{name}} · 画布",
      openCommand: "打开 InfiniPanel",
      openProjectCommand: "在画布中查看当前项目",
    },
  },
});

export function useLang(): { locale: string; isZh: boolean; L: <T>(en: T, zh: T) => T } {
  const { locale } = useTranslation(messages);
  const isZh = locale.toLowerCase().startsWith("zh");
  return {
    locale,
    isZh,
    L: <T,>(en: T, zh: T): T => (isZh ? zh : en),
  };
}

export function bucketLabel(status: WorkspaceStatus, isZh: boolean): string {
  switch (status) {
    case "needs_input":
      return isZh ? "需要介入" : "Needs input";
    case "failed":
      return isZh ? "失败" : "Failed";
    case "running":
      return isZh ? "运行中" : "Running";
    case "attention":
      return isZh ? "待查看" : "Needs review";
    case "done":
      return isZh ? "已完成" : "Done";
  }
}

export function cardKindMeta(kind: CardKind, isZh: boolean): { label: string; icon: string; placeholder: string } {
  switch (kind) {
    case "note":
      return {
        label: isZh ? "便签" : "Note",
        icon: "StickyNote",
        placeholder: isZh
          ? "支持 Markdown：# 标题、**加粗**、- [ ] 待办、`代码`…"
          : "Markdown supported: # Heading, **bold**, - [ ] task, `code`…",
      };
    case "todo":
      return {
        label: isZh ? "待办" : "Todo",
        icon: "CheckSquare",
        placeholder: isZh ? "要跟进的事项…" : "Task to follow up on…",
      };
    case "link":
      return {
        label: isZh ? "链接" : "Link",
        icon: "Link2",
        placeholder: isZh ? "链接标题或说明…" : "Link title or description…",
      };
    case "file":
      return {
        label: isZh ? "文件" : "File",
        icon: "FileText",
        placeholder: isZh ? "文件说明或关注点…" : "File notes or focus…",
      };
    case "image":
      return {
        label: isZh ? "图片" : "Image",
        icon: "Image",
        placeholder: isZh ? "图片备注或说明（可选）…" : "Image caption or notes (optional)…",
      };
  }
}

export function swatchLabel(color: CardColor, isZh: boolean): string {
  switch (color) {
    case "amber":
      return isZh ? "暖黄" : "Amber";
    case "blue":
      return isZh ? "海蓝" : "Blue";
    case "green":
      return isZh ? "青绿" : "Green";
    case "rose":
      return isZh ? "玫红" : "Rose";
    case "purple":
      return isZh ? "靛紫" : "Purple";
    default:
      return isZh ? "中性" : "Neutral";
  }
}
