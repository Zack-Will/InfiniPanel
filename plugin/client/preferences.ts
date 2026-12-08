/**
 * Reactive host-persisted canvas UI preferences (language + mouse-wheel behavior).
 * Backed by `orchestrationSettings` (scope: "host") with an instant in-memory store
 * so toggling from the zoom pill, settings menu, or global settings updates every mounted view immediately.
 */

import { useSettings } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { orchestrationSettings, type UiLanguage, type WheelMode } from "../shared/orchestration";
import { getUiLanguage, setUiLanguageLocal, subscribeUiLanguage } from "./i18n";

let wheelModePreference: WheelMode = "pan";
const wheelModeListeners = new Set<() => void>();

export function getWheelMode(): WheelMode {
  return wheelModePreference;
}

export function setWheelModeLocal(next: WheelMode): void {
  if (wheelModePreference === next) return;
  wheelModePreference = next;
  for (const listener of wheelModeListeners) listener();
}

function subscribeWheelMode(listener: () => void): () => void {
  wheelModeListeners.add(listener);
  return () => wheelModeListeners.delete(listener);
}

/**
 * Syncs both `language` and `wheelMode` through a single `useSettings(orchestrationSettings)` subscription,
 * avoiding duplicate host settings hooks and stale-revision races when both toggles are used back-to-back.
 */
export function useCanvasPreferences(): {
  language: UiLanguage;
  setLanguage(next: UiLanguage): Promise<boolean>;
  wheelMode: WheelMode;
  setWheelMode(next: WheelMode): Promise<boolean>;
} {
  const settings = useSettings(orchestrationSettings);
  const language = useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const wheelMode = useSyncExternalStore(subscribeWheelMode, getWheelMode, getWheelMode);
  const savedLanguage = settings.status === "ready" ? settings.values.language : null;
  const savedWheelMode = settings.status === "ready" ? settings.values.wheelMode : null;

  useEffect(() => {
    if (savedLanguage) setUiLanguageLocal(savedLanguage);
  }, [savedLanguage]);

  useEffect(() => {
    if (savedWheelMode) setWheelModeLocal(savedWheelMode);
  }, [savedWheelMode]);

  const setLanguage = useCallback(
    async (next: UiLanguage): Promise<boolean> => {
      setUiLanguageLocal(next);
      if (settings.status !== "ready") return true;
      if (settings.values.language === next && settings.values.wheelMode === getWheelMode()) return true;
      return settings.save({ ...settings.values, language: next, wheelMode: getWheelMode() }, settings.revision);
    },
    [settings],
  );

  const setWheelMode = useCallback(
    async (next: WheelMode): Promise<boolean> => {
      setWheelModeLocal(next);
      if (settings.status !== "ready") return true;
      if (settings.values.wheelMode === next && settings.values.language === getUiLanguage()) return true;
      return settings.save({ ...settings.values, language: getUiLanguage(), wheelMode: next }, settings.revision);
    },
    [settings],
  );

  return {
    language,
    setLanguage,
    wheelMode,
    setWheelMode,
  };
}
