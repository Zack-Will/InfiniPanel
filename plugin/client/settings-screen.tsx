import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  Modal,
  ScrollView,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  effectiveProjectOrchestration,
  LEVEL_META,
  levelAtLeast,
  LEVELS,
  orchestrationSettings,
  type Level,
  type OrchestrationSettings,
  type SidecarLookback,
  type SidecarScope,
  type SidecarTrigger,
  type UiLanguage,
  type UnmanagedAgentPolicy,
  type WheelMode,
} from "../shared/orchestration";
import { setUiLanguageLocal, useLang } from "./i18n";
import { setWheelModeLocal } from "./preferences";
import { withAlpha } from "./theme-tokens";
import { webCursor } from "./web";

function localizedLevelMeta(lv: Level, isZh: boolean): { label: string; short: string; summary: string; danger?: boolean } {
  const zh = LEVEL_META[lv];
  if (isZh) return zh;
  switch (lv) {
    case "L0":
      return {
        label: "L0 · Read-only",
        short: "Read-only",
        summary: "Read canvas, workspaces, agents, and conversation summaries",
      };
    case "L1":
      return {
        label: "L1 · Canvas Edit",
        short: "Canvas Edit",
        summary: "Create/edit note, todo, and link cards; collapse, expand, or pin unpinned workspaces",
      };
    case "L2":
      return {
        label: "L2 · Orchestrate",
        short: "Orchestrate",
        summary: "Create workspaces, dispatch Main tasks, and message project agents (recommended default)",
      };
    case "L3":
      return {
        label: "L3 · Manage",
        short: "Manage",
        summary: "Move/unpin user-pinned elements, delete user cards, and archive agents",
      };
    case "L4":
      return {
        label: "L4 · Auto-approve",
        short: "Approve",
        summary: "Reserved high-risk level: allow Master to approve low-risk permission requests",
        danger: true,
      };
  }
}

function PermissionMatrix({
  theme,
  level,
  overridden,
  onSelect,
}: {
  theme: PluginTheme;
  level: Level;
  overridden?: boolean;
  onSelect(level: Level): void;
}) {
  const c = theme.colors;
  const { isZh, L } = useLang();
  const currentMeta = localizedLevelMeta(level, isZh);
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        {LEVELS.map((lv) => {
          const meta = localizedLevelMeta(lv, isZh);
          const included = levelAtLeast(level, lv);
          const current = level === lv;
          const tint = meta.danger ? c.statusDanger : c.accent;
          return (
            <Pressable
              key={lv}
              accessibilityRole="button"
              accessibilityState={{ selected: current }}
              onPress={() => onSelect(lv)}
              style={[
                {
                  flex: 1,
                  minWidth: 58,
                  alignItems: "center",
                  paddingVertical: 8,
                  paddingHorizontal: 6,
                  borderRadius: 10,
                  borderWidth: current ? 1.5 : 1,
                  borderColor: current ? tint : included ? withAlpha(tint, 0.45) : c.border,
                  backgroundColor: current ? tint : included ? withAlpha(tint, 0.14) : c.surface0,
                  gap: 2,
                },
                webCursor("pointer"),
              ]}
            >
              <Text style={{ color: current ? c.accentForeground : included ? c.foreground : c.foregroundMuted, fontSize: 12.5, fontWeight: "700" }}>
                {lv}
              </Text>
              <Text style={{ color: current ? c.accentForeground : c.foregroundMuted, fontSize: 10.5 }}>{meta.short}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={{ padding: 10, borderRadius: 10, backgroundColor: c.surface0, borderWidth: 1, borderColor: overridden ? withAlpha(c.statusWarning, 0.55) : c.border, gap: 4 }}>
        <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{currentMeta.label}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{currentMeta.summary}</Text>
        {overridden ? (
          <Text style={{ color: c.statusWarning, fontSize: 11.5, fontWeight: "500" }}>
            {L("Overridden for this project", "当前项目已覆盖全局默认值")}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

// ---------- Host-level Plugin Settings Screen (Settings > Plugins > InfiniPanel) ----------

export function InfiniPanelSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const c = theme.colors;
  const { L } = useLang();
  const toast = useToast();
  const state = useSettings(orchestrationSettings);
  const [promptDraft, setPromptDraft] = useState("");
  const [modelDraft, setModelDraft] = useState("");
  const [webhookDraft, setWebhookDraft] = useState("");

  const readyValues = state.status === "ready" ? state.values : null;

  useEffect(() => {
    if (!readyValues) return;
    setUiLanguageLocal(readyValues.language);
    setWheelModeLocal(readyValues.wheelMode);
    setPromptDraft(readyValues.sidecar.promptTemplate);
    setModelDraft(readyValues.sidecar.model);
    setWebhookDraft(readyValues.sidecar.outputs.webhookUrl);
  }, [readyValues]);

  if (state.status === "loading") return <Loading />;
  if (state.status === "error" || state.status === "invalid") {
    return (
      <View style={{ flex: 1, backgroundColor: c.surface0, padding: 24, gap: 12 }}>
        <Text style={{ color: c.statusDanger, fontSize: 14, fontWeight: "600" }}>
          {L(`Invalid orchestration settings file: ${state.error}`, `编排设置文件无效：${state.error}`)}
        </Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>
          {L("For safety, Master has automatically fallen back to read-only (L0).", "出于安全考虑，Master 当前已自动降级为只读（L0）。")}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void state.reset()}
          style={[{ alignSelf: "flex-start", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 9, backgroundColor: c.accent }, webCursor("pointer")]}
        >
          <Text style={{ color: c.accentForeground, fontSize: 13, fontWeight: "600" }}>{L("Reset to defaults", "重置为默认设置")}</Text>
        </Pressable>
      </View>
    );
  }

  const values = state.values;
  const revision = state.revision;

  const commit = async (next: OrchestrationSettings, message?: string) => {
    const ok = await state.save(next, revision);
    if (ok && message) toast.show(message, { variant: "success" });
    else if (!ok && state.saveError) toast.error(state.saveError);
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 14 : 24, gap: 18, maxWidth: 820 }}
    >
      <SettingsSection title={L("Display & Interaction", "界面与交互")}>
        <SettingsCard>
          <SettingsSelect<UiLanguage>
            label={L("InfiniPanel Language", "InfiniPanel 语言")}
            hint={L("Switch between Simplified Chinese and English without changing Paseo's global locale", "在简体中文与英文之间一键切换，无需修改 Paseo 全局语言")}
            value={values.language}
            options={[
              { label: L("Follow Paseo (Auto)", "跟随 Paseo（自动）"), value: "auto" },
              { label: "简体中文 (Chinese)", value: "zh-CN" },
              { label: "English", value: "en" },
            ]}
            onValueChange={(language) => {
              setUiLanguageLocal(language);
              void commit(
                { ...values, language },
                language === "zh-CN"
                  ? "界面语言已切换为简体中文"
                  : language === "en"
                    ? "Language switched to English"
                    : L("Following Paseo language", "已恢复跟随 Paseo 语言"),
              );
            }}
          />
          <SettingsSelect<WheelMode>
            label={L("Mouse Wheel Behavior", "画布滚轮行为")}
            hint={L(
              "Choose whether scrolling the mouse wheel pans or zooms the canvas (trackpad pinch always zooms)",
              "选择鼠标滚轮默认用于滚动平移还是缩放画布（触控板双指捏合始终缩放）",
            )}
            value={values.wheelMode}
            options={[
              { label: L("Scroll / Pan canvas (Ctrl/Cmd + wheel zooms)", "滚动平移画布（Ctrl/Cmd + 滚轮缩放）"), value: "pan" },
              { label: L("Zoom canvas (Shift + wheel or drag pans)", "缩放画布（Shift + 滚轮或拖拽平移）"), value: "zoom" },
            ]}
            onValueChange={(wheelMode) => {
              setWheelModeLocal(wheelMode);
              void commit(
                { ...values, wheelMode },
                wheelMode === "zoom"
                  ? L("Mouse wheel switched to Zoom mode", "滚轮模式已切换为：缩放画布")
                  : L("Mouse wheel switched to Scroll / Pan mode", "滚轮模式已切换为：滚动平移"),
              );
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={L("Global Master Permissions", "Master 全局权限")}
        info={
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {L("Each project can also override this via the gear icon in the canvas Control Zone", "每个项目也可在画布控制区的齿轮中单独覆盖")}
          </Text>
        }
      >
        <SettingsCard>
          <View style={{ padding: 14, gap: 10 }}>
            <PermissionMatrix
              theme={theme}
              level={values.masterLevel}
              onSelect={(masterLevel) =>
                void commit({ ...values, masterLevel }, L(`Global Master permission set to ${masterLevel}`, `Master 全局权限已设为 ${masterLevel}`))
              }
            />
          </View>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={L("Role Collaboration Policies", "角色协作策略")}>
        <SettingsCard>
          <SettingsSelect
            label={L("Max Subagent Depth", "Sub 层级上限")}
            hint={L("Maximum depth for Main agents recursively dispatching Subagents", "控制 Main 递归派发 Sub 的最大深度")}
            value={String(values.roles.subagentMaxDepth)}
            options={[
              { label: L("1 level", "1 层"), value: "1" },
              { label: L("2 levels (recommended)", "2 层（推荐）"), value: "2" },
              { label: L("3 levels", "3 层"), value: "3" },
              { label: L("4 levels", "4 层"), value: "4" },
            ]}
            onValueChange={(v) => void commit({ ...values, roles: { ...values.roles, subagentMaxDepth: Number(v) } })}
          />
          <SettingsSelect<UnmanagedAgentPolicy>
            label={L("Unmanaged Agents", "未经派发的 agent")}
            hint={L("How to classify agents started manually in Paseo's native UI", "用户在 Paseo 原生界面手动开启的 agent 归类策略")}
            value={values.roles.unmanagedAgentPolicy}
            options={[
              { label: L('Treat as Main and tag "Manual"', "自动当 Main 并标记「手动」"), value: "auto_main_manual" },
              { label: L("Send to unsorted tray first", "先进入待归类区"), value: "inbox_tray" },
            ]}
            onValueChange={(unmanagedAgentPolicy) => void commit({ ...values, roles: { ...values.roles, unmanagedAgentPolicy } })}
          />
          <SettingsSwitch
            label={L("Allow Main to edit workspace cards", "允许 Main 读写所属工作区卡片")}
            hint={L("Grants card editing within its workspace on top of L0", "L0 基础上额外开放工作区内卡片编辑")}
            value={values.roles.mainCanEditRegionCards}
            onValueChange={(mainCanEditRegionCards) => void commit({ ...values, roles: { ...values.roles, mainCanEditRegionCards } })}
          />
          <SettingsSwitch
            label={L("Allow Sub to edit workspace cards", "允许 Sub 读写所属工作区卡片")}
            value={values.roles.subCanEditRegionCards}
            onValueChange={(subCanEditRegionCards) => void commit({ ...values, roles: { ...values.roles, subCanEditRegionCards } })}
          />
          <SettingsSwitch
            label={L("Allow Sidecar to write Todos & Inbox", "允许 Sidecar 写 Todo 与 Inbox")}
            value={values.roles.sidecarCanWriteTodoAndInbox}
            onValueChange={(sidecarCanWriteTodoAndInbox) => void commit({ ...values, roles: { ...values.roles, sidecarCanWriteTodoAndInbox } })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={L("Sidecar Patrol", "Sidecar 巡检配置")}
        info={
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {L("Saved immediately; takes effect automatically when the patrol runner is active", "配置会立即持久化；后端巡检执行引擎接入后自动生效")}
          </Text>
        }
      >
        <SettingsCard>
          <SettingsSwitch
            label={L("Enable Sidecar patrol", "启用 Sidecar 巡检")}
            hint={L("Periodically check workspaces for missed todos and open items", "定期检查各工作区遗漏的待办与未闭环事项")}
            value={values.sidecar.enabled}
            onValueChange={(enabled) => void commit({ ...values, sidecar: { ...values.sidecar, enabled } })}
          />
          <SettingsSelect<SidecarTrigger>
            label={L("Trigger", "触发方式")}
            value={values.sidecar.trigger}
            options={[
              { label: L("On activity (debounced)", "有活动时（防抖）"), value: "activity_debounce" },
              { label: L("Fixed interval", "固定间隔"), value: "interval" },
              { label: L("Manual only", "仅手动触发"), value: "manual" },
            ]}
            onValueChange={(trigger) => void commit({ ...values, sidecar: { ...values.sidecar, trigger } })}
          />
          <SettingsSelect
            label={values.sidecar.trigger === "interval" ? L("Interval", "固定间隔") : L("Debounce delay", "防抖时长")}
            value={String(values.sidecar.trigger === "interval" ? values.sidecar.intervalMinutes : values.sidecar.debounceMinutes)}
            options={[
              { label: L("5 min", "5 分钟"), value: "5" },
              { label: L("10 min", "10 分钟"), value: "10" },
              { label: L("15 min", "15 分钟"), value: "15" },
              { label: L("30 min", "30 分钟"), value: "30" },
              { label: L("60 min", "60 分钟"), value: "60" },
            ]}
            onValueChange={(v) =>
              void commit({
                ...values,
                sidecar:
                  values.sidecar.trigger === "interval"
                    ? { ...values.sidecar, intervalMinutes: Number(v) }
                    : { ...values.sidecar, debounceMinutes: Number(v) },
              })
            }
          />
          <SettingsSelect<SidecarLookback>
            label={L("Lookback window", "回看范围")}
            value={values.sidecar.lookbackMode}
            options={[
              { label: L("Since last patrol", "上次巡检之后"), value: "since_last" },
              { label: L("Last N hours", "最近 N 小时"), value: "hours" },
            ]}
            onValueChange={(lookbackMode) => void commit({ ...values, sidecar: { ...values.sidecar, lookbackMode } })}
          />
          <SettingsSelect<SidecarScope>
            label={L("Patrol scope", "巡检范围")}
            value={values.sidecar.scope}
            options={[
              { label: L("Running + recently finished", "运行中 + 最近完成"), value: "active_and_recent" },
              { label: L("All canvas workspaces", "全部画布工作区"), value: "all" },
              { label: L("Selected sections", "指定分区"), value: "selected_sections" },
            ]}
            onValueChange={(scope) => void commit({ ...values, sidecar: { ...values.sidecar, scope } })}
          />
          <SettingsRow label={L("Patrol model", "巡检模型")} hint={L("Format: provider/model", "格式为 provider/model")}>
            <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
              <TextInput
                value={modelDraft}
                onChangeText={setModelDraft}
                onBlur={() => {
                  const trimmed = modelDraft.trim();
                  if (trimmed && trimmed !== values.sidecar.model) {
                    void commit({ ...values, sidecar: { ...values.sidecar, model: trimmed } }, L("Patrol model updated", "已更新巡检模型"));
                  }
                }}
                style={{
                  minWidth: 190,
                  borderWidth: 1,
                  borderColor: c.border,
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  color: c.foreground,
                  fontSize: 12.5,
                  backgroundColor: c.surface0,
                }}
              />
            </View>
          </SettingsRow>
          <SettingsSelect
            label={L("Per-run limit", "单次上限")}
            hint={L("Prevents runaway patrol token usage", "防止巡检 token 消耗失控")}
            value={`${values.sidecar.maxAgentsPerRun}x${values.sidecar.maxTurnsPerAgent}`}
            options={[
              { label: L("5 agents × 3 turns", "5 个 agent × 3 轮"), value: "5x3" },
              { label: L("10 agents × 5 turns (recommended)", "10 个 agent × 5 轮（推荐）"), value: "10x5" },
              { label: L("20 agents × 8 turns", "20 个 agent × 8 轮"), value: "20x8" },
            ]}
            onValueChange={(v) => {
              const [a, t] = v.split("x").map(Number);
              void commit({ ...values, sidecar: { ...values.sidecar, maxAgentsPerRun: a, maxTurnsPerAgent: t } });
            }}
          />
          <SettingsRow label={L("Prompt template", "Prompt 模板")} hint={L("Supports {{todos}}, {{timelines}}, {{since}}, {{board}}", "支持 {{todos}}、{{timelines}}、{{since}}、{{board}}")}>
            <View style={{ width: "100%", gap: 6 }}>
              <TextInput
                multiline
                value={promptDraft}
                onChangeText={setPromptDraft}
                onBlur={() => {
                  if (promptDraft !== values.sidecar.promptTemplate) {
                    void commit({ ...values, sidecar: { ...values.sidecar, promptTemplate: promptDraft } }, L("Patrol prompt template saved", "已保存巡检模板"));
                  }
                }}
                style={{
                  minHeight: 74,
                  borderWidth: 1,
                  borderColor: c.border,
                  borderRadius: 8,
                  padding: 10,
                  color: c.foreground,
                  fontSize: 12,
                  backgroundColor: c.surface0,
                  textAlignVertical: "top",
                }}
              />
            </View>
          </SettingsRow>
          <SettingsSwitch
            label={L("Send findings to Inbox", "结果发送到 Inbox")}
            value={values.sidecar.outputs.inbox}
            onValueChange={(inbox) => void commit({ ...values, sidecar: { ...values.sidecar, outputs: { ...values.sidecar.outputs, inbox } } })}
          />
          <SettingsSwitch
            label={L("Auto-create Todo cards", "自动生成 Todo 卡片")}
            value={values.sidecar.outputs.todo}
            onValueChange={(todo) => void commit({ ...values, sidecar: { ...values.sidecar, outputs: { ...values.sidecar.outputs, todo } } })}
          />
          <SettingsSwitch
            label={L("Also notify Master", "同步发送给 Master")}
            value={values.sidecar.outputs.notifyMaster}
            onValueChange={(notifyMaster) => void commit({ ...values, sidecar: { ...values.sidecar, outputs: { ...values.sidecar.outputs, notifyMaster } } })}
          />
          <SettingsSwitch
            label={L("Push to Webhook", "推送到 Webhook")}
            value={values.sidecar.outputs.webhook}
            onValueChange={(webhook) => void commit({ ...values, sidecar: { ...values.sidecar, outputs: { ...values.sidecar.outputs, webhook } } })}
          />
          {values.sidecar.outputs.webhook ? (
            <SettingsRow label="Webhook URL">
              <TextInput
                value={webhookDraft}
                onChangeText={setWebhookDraft}
                placeholder="https://"
                placeholderTextColor={c.foregroundMuted}
                onBlur={() => {
                  if (webhookDraft !== values.sidecar.outputs.webhookUrl) {
                    void commit({ ...values, sidecar: { ...values.sidecar, outputs: { ...values.sidecar.outputs, webhookUrl: webhookDraft.trim() } } });
                  }
                }}
                style={{
                  minWidth: 220,
                  borderWidth: 1,
                  borderColor: c.border,
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  color: c.foreground,
                  fontSize: 12,
                  backgroundColor: c.surface0,
                }}
              />
            </SettingsRow>
          ) : null}
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}

// ---------- Per-Project Override Modal (opened from Control Zone / Top-Right Gear) ----------

export function ProjectSettingsModal({
  open,
  theme,
  projectId,
  projectName,
  onClose,
  onChanged,
  onOpenGlobalSettings,
}: {
  open: boolean;
  theme: PluginTheme;
  projectId: string;
  projectName: string;
  onClose(): void;
  onChanged?(): void;
  onOpenGlobalSettings?(): void;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const toast = useToast();
  const state = useSettings(orchestrationSettings);

  if (!open) return null;

  const ready = state.status === "ready";
  const effective = effectiveProjectOrchestration(ready ? state.values : null, projectId);
  const currentOverride = ready ? state.values.projectOverrides?.[projectId] : undefined;

  const updateOverride = async (
    patch: (base: OrchestrationSettings) => OrchestrationSettings,
    msg?: string,
  ) => {
    if (!ready) return;
    const ok = await state.save(patch(state.values), state.revision);
    if (ok) {
      if (msg) toast.show(msg, { variant: "success" });
      onChanged?.();
    } else if (state.saveError) {
      toast.error(state.saveError);
    }
  };

  const clearOverrides = () =>
    void updateOverride((base) => {
      const { [projectId]: _a, ...restOverrides } = base.projectOverrides ?? {};
      const { [projectId]: _b, ...restLevels } = base.projectMasterLevels ?? {};
      return { ...base, projectOverrides: restOverrides, projectMasterLevels: restLevels };
    }, L("Restored global defaults", "已恢复为全局默认设置"));

  return (
    <Modal title={L(`${projectName} · Orchestration & Permissions`, `${projectName} · 编排与权限设置`)} open={open} onOpenChange={(o) => !o && onClose()}>
      <Modal.Content contentContainerStyle={{ padding: 18, gap: 16 }}>
        {!ready ? (
          state.status === "loading" ? (
            <Loading />
          ) : (
            <Text style={{ color: c.statusDanger, fontSize: 13 }}>{L(`Failed to load settings: ${state.error}`, `设置读取失败：${state.error}`)}</Text>
          )
        ) : (
          <>
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{L("Master Permission Level", "Master 权限级别")}</Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{L(`Global default: ${state.values.masterLevel}`, `全局默认：${state.values.masterLevel}`)}</Text>
              </View>
              <PermissionMatrix
                theme={theme}
                level={effective.masterLevel}
                overridden={effective.masterLevelOverridden}
                onSelect={(lv) =>
                  void updateOverride(
                    (base) => ({
                      ...base,
                      projectMasterLevels: { ...base.projectMasterLevels, [projectId]: lv },
                      projectOverrides: {
                        ...base.projectOverrides,
                        [projectId]: { ...(base.projectOverrides?.[projectId] ?? {}), masterLevel: lv },
                      },
                    }),
                    L(`Project Master permission set to ${lv}`, `本项目 Master 权限已设为 ${lv}`),
                  )
                }
              />
            </View>

            <View style={{ height: 1, backgroundColor: c.border }} />

            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Icon name="Activity" size={14} color={c.accent} />
                  <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{L("Project Sidecar Patrol", "本项目 Sidecar 巡检")}</Text>
                </View>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityState={{ checked: effective.sidecar.enabled }}
                  onPress={() =>
                    void updateOverride((base) => ({
                      ...base,
                      projectOverrides: {
                        ...base.projectOverrides,
                        [projectId]: {
                          ...(base.projectOverrides?.[projectId] ?? {}),
                          sidecar: { ...(base.projectOverrides?.[projectId]?.sidecar ?? {}), enabled: !effective.sidecar.enabled },
                        },
                      },
                    }))
                  }
                  style={[
                    {
                      width: 40,
                      height: 22,
                      borderRadius: 11,
                      padding: 2,
                      justifyContent: "center",
                      alignItems: effective.sidecar.enabled ? "flex-end" : "flex-start",
                      backgroundColor: effective.sidecar.enabled ? c.accent : c.surface2,
                      borderWidth: 1,
                      borderColor: effective.sidecar.enabled ? c.accent : c.border,
                    },
                    webCursor("pointer"),
                  ]}
                >
                  <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: c.accentForeground }} />
                </Pressable>
              </View>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {(
                  [
                    { key: "inbox", label: L("Send to Inbox", "发到 Inbox") },
                    { key: "todo", label: L("Create Todo", "生成 Todo") },
                    { key: "notifyMaster", label: L("Notify Master", "发给 Master") },
                  ] as const
                ).map((out) => {
                  const on = effective.sidecar.outputs[out.key];
                  const isOver = currentOverride?.sidecar?.outputs?.[out.key] !== undefined;
                  return (
                    <Pressable
                      key={out.key}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      onPress={() =>
                        void updateOverride((base) => ({
                          ...base,
                          projectOverrides: {
                            ...base.projectOverrides,
                            [projectId]: {
                              ...(base.projectOverrides?.[projectId] ?? {}),
                              sidecar: {
                                ...(base.projectOverrides?.[projectId]?.sidecar ?? {}),
                                outputs: {
                                  ...(base.projectOverrides?.[projectId]?.sidecar?.outputs ?? {}),
                                  [out.key]: !on,
                                },
                              },
                            },
                          },
                        }))
                      }
                      style={[
                        {
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 5,
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: isOver ? c.statusWarning : on ? c.accent : c.border,
                          backgroundColor: on ? withAlpha(isOver ? c.statusWarning : c.accent, 0.14) : c.surface0,
                        },
                        webCursor("pointer"),
                      ]}
                    >
                      <Icon name={on ? "Check" : "Plus"} size={12} color={isOver ? c.statusWarning : on ? c.accent : c.foregroundMuted} />
                      <Text style={{ color: c.foreground, fontSize: 12 }}>{out.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  padding: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: c.border,
                  backgroundColor: c.surface0,
                }}
              >
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, flex: 1 }}>
                  {L(
                    "Full patrol trigger policies, prompt templates, and webhooks live in Global Plugin Settings.",
                    "更完整的巡检触发策略、Prompt 模板与 Webhook 位于全局插件设置。",
                  )}
                </Text>
                {onOpenGlobalSettings ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      onClose();
                      onOpenGlobalSettings();
                    }}
                    style={(state) => {
                      const hovered = (state as { hovered?: boolean }).hovered === true;
                      return [
                        {
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: withAlpha(c.accent, 0.55),
                          backgroundColor: hovered ? withAlpha(c.accent, 0.2) : withAlpha(c.accent, 0.12),
                        },
                        webCursor("pointer"),
                      ];
                    }}
                  >
                    <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{L("Global settings", "打开全局设置")}</Text>
                    <Icon name="ArrowUpRight" size={12.5} color={c.accent} />
                  </Pressable>
                ) : null}
              </View>
            </View>

            <View style={{ height: 1, backgroundColor: c.border }} />

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Icon name="Globe" size={14} color={c.accent} />
                <Text style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600" }}>{L("Display Language", "界面语言")}</Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 2,
                  borderRadius: 8,
                  backgroundColor: c.surface0,
                  borderWidth: 1,
                  borderColor: c.border,
                  gap: 2,
                }}
              >
                {(
                  [
                    { value: "auto", label: L("Auto", "跟随") },
                    { value: "zh-CN", label: "中文" },
                    { value: "en", label: "EN" },
                  ] as const
                ).map((opt) => {
                  const active = state.values.language === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="button"
                      onPress={() => {
                        setUiLanguageLocal(opt.value);
                        void updateOverride((base) => ({ ...base, language: opt.value }));
                      }}
                      style={[
                        {
                          paddingHorizontal: 9,
                          paddingVertical: 4,
                          borderRadius: 6,
                          backgroundColor: active ? c.accent : "transparent",
                        },
                        webCursor("pointer"),
                      ]}
                    >
                      <Text style={{ color: active ? c.accentForeground : c.foregroundMuted, fontSize: 11.5, fontWeight: active ? "600" : "500" }}>
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Icon name={state.values.wheelMode === "zoom" ? "ZoomIn" : "Move"} size={14} color={c.accent} />
                <Text style={{ color: c.foreground, fontSize: 13.5, fontWeight: "600" }}>{L("Mouse Wheel", "画布滚轮")}</Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 2,
                  borderRadius: 8,
                  backgroundColor: c.surface0,
                  borderWidth: 1,
                  borderColor: c.border,
                  gap: 2,
                }}
              >
                {(
                  [
                    { value: "pan", label: L("Scroll", "滚动") },
                    { value: "zoom", label: L("Zoom", "缩放") },
                  ] as const
                ).map((opt) => {
                  const active = state.values.wheelMode === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="button"
                      onPress={() => {
                        setWheelModeLocal(opt.value);
                        void updateOverride((base) => ({ ...base, wheelMode: opt.value }));
                      }}
                      style={[
                        {
                          paddingHorizontal: 9,
                          paddingVertical: 4,
                          borderRadius: 6,
                          backgroundColor: active ? c.accent : "transparent",
                        },
                        webCursor("pointer"),
                      ]}
                    >
                      <Text style={{ color: active ? c.accentForeground : c.foregroundMuted, fontSize: 11.5, fontWeight: active ? "600" : "500" }}>
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
              {effective.overriddenFields.length > 0 ? (
                <Pressable accessibilityRole="button" onPress={clearOverrides} style={webCursor("pointer")}>
                  <Text style={{ color: c.statusWarning, fontSize: 12.5, fontWeight: "500" }}>{L("Restore global defaults", "恢复全局默认")}</Text>
                </Pressable>
              ) : (
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{L("Following all global defaults", "当前全部遵循全局默认")}</Text>
              )}
              <Pressable
                accessibilityRole="button"
                onPress={onClose}
                style={[{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8, backgroundColor: c.accent }, webCursor("pointer")]}
              >
                <Text style={{ color: c.accentForeground, fontSize: 12.5, fontWeight: "600" }}>{L("Done", "完成")}</Text>
              </Pressable>
            </View>
          </>
        )}
      </Modal.Content>
    </Modal>
  );
}
