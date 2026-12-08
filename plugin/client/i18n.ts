/**
 * Bilingual i18n helper (English default + Simplified Chinese `zh-CN`) backed by
 * Paseo's official `defineTranslations` / `useTranslation` runtime.
 * Switching Settings -> Language in Paseo updates every mounted InfiniPanel view live.
 */

import { defineTranslations, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { CardColor, CardKind, WorkspaceStatus } from "../shared/model";
import { orchestrationSettings, type UiLanguage } from "../shared/orchestration";

export type { UiLanguage };

let languagePreference: UiLanguage = "auto";
const languageListeners = new Set<() => void>();

export function getUiLanguage(): UiLanguage {
  return languagePreference;
}

export function setUiLanguageLocal(next: UiLanguage): void {
  if (languagePreference === next) return;
  languagePreference = next;
  for (const listener of languageListeners) listener();
}

export function subscribeUiLanguage(listener: () => void): () => void {
  languageListeners.add(listener);
  return () => languageListeners.delete(listener);
}

export const messages = defineTranslations({
  resources: {
    en: {
      appName: "InfiniPanel",
      boardTitle: "InfiniPanel Canvas",
      boardTitleProject: "{{name}} · Canvas",
      openCommand: "Open InfiniPanel",
      openProjectCommand: "Open current project in InfiniPanel",
      openSettingsCommand: "InfiniPanel: Open global settings",
    },
    "zh-CN": {
      appName: "InfiniPanel",
      boardTitle: "InfiniPanel 画布",
      boardTitleProject: "{{name}} · 画布",
      openCommand: "打开 InfiniPanel",
      openProjectCommand: "在画布中查看当前项目",
      openSettingsCommand: "InfiniPanel：打开全局设置",
    },
  },
});

/**
 * Resolves the active plugin language (`en` or `zh-CN`), preferring the user's explicit
 * InfiniPanel language setting and falling back to Paseo's host locale when set to `auto`.
 */
export function resolveIsZh(preference: UiLanguage, hostLocale: string): boolean {
  if (preference === "zh-CN") return true;
  if (preference === "en") return false;
  return hostLocale.toLowerCase().startsWith("zh");
}

export function useLang(): { locale: string; preference: UiLanguage; isZh: boolean; L: <T>(en: T, zh: T) => T } {
  const { locale: hostLocale } = useTranslation(messages);
  const preference = useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const isZh = resolveIsZh(preference, hostLocale);
  const locale = preference === "auto" ? hostLocale : preference;
  return {
    locale,
    preference,
    isZh,
    L: <T,>(en: T, zh: T): T => (isZh ? zh : en),
  };
}

/**
 * Syncs the in-memory UI language store with host-persisted `orchestrationSettings`
 * and returns a 0-latency setter that updates every mounted view immediately and persists to Paseo.
 */
export function useLanguageControl(): {
  preference: UiLanguage;
  setLanguage(next: UiLanguage): Promise<boolean>;
} {
  const settings = useSettings(orchestrationSettings);
  const preference = useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const savedLanguage = settings.status === "ready" ? settings.values.language : null;

  useEffect(() => {
    if (savedLanguage) setUiLanguageLocal(savedLanguage);
  }, [savedLanguage]);

  const setLanguage = useCallback(
    async (next: UiLanguage): Promise<boolean> => {
      setUiLanguageLocal(next);
      if (settings.status !== "ready") return true;
      if (settings.values.language === next) return true;
      return settings.save({ ...settings.values, language: next }, settings.revision);
    },
    [settings],
  );

  return { preference, setLanguage };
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
