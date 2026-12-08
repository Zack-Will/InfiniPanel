import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PendingPermissionAction, PendingPermissionView } from "../shared/model";
import { useLang } from "./i18n";
import { withAlpha } from "./theme-tokens";
import { webCursor } from "./web";

export interface PermissionRespondHandler {
  (input: {
    agentId: string;
    requestId: string;
    behavior: "allow" | "deny";
    selectedActionId?: string;
  }): Promise<void> | void;
}

export function PermissionActionRow({
  theme,
  agentId,
  requestId,
  actions,
  onRespond,
}: {
  theme: PluginTheme;
  agentId: string;
  requestId: string;
  actions?: readonly PendingPermissionAction[];
  onRespond: PermissionRespondHandler;
}) {
  const c = theme.colors;
  const { L } = useLang();
  const [busy, setBusy] = useState(false);
  const defaultActions: readonly PendingPermissionAction[] = [
    { id: "allow", label: L("Approve", "批准"), behavior: "allow", variant: "primary" },
    { id: "deny", label: L("Deny", "拒绝"), behavior: "deny", variant: "danger" },
  ];
  const buttons = actions && actions.length > 0 ? actions.slice(0, 3) : defaultActions;

  const fire = (act: PendingPermissionAction) => {
    if (busy) return;
    setBusy(true);
    Promise.resolve(
      onRespond({
        agentId,
        requestId,
        behavior: act.behavior,
        selectedActionId: actions && actions.length > 0 ? act.id : undefined,
      }),
    ).finally(() => setBusy(false));
  };

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, opacity: busy ? 0.55 : 1 }}>
      {buttons.map((act) => {
        const isAllow = act.behavior === "allow";
        const isPrimary = act.variant === "primary" || (isAllow && act.variant !== "secondary");
        const isDanger = act.variant === "danger" || (!isAllow && act.variant !== "secondary");
        const borderColor = isDanger ? withAlpha(c.statusDanger, 0.55) : isPrimary ? c.statusSuccess : c.border;
        const backgroundColor = isDanger
          ? withAlpha(c.statusDanger, 0.14)
          : isPrimary
            ? c.statusSuccess
            : c.surface1;
        const textColor = isDanger ? c.statusDanger : isPrimary ? c.accentForeground : c.foreground;
        return (
          <Pressable
            key={act.id}
            accessibilityRole="button"
            disabled={busy}
            onPress={(e) => {
              (e as { stopPropagation?: () => void }).stopPropagation?.();
              fire(act);
            }}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 7,
                borderWidth: 1,
                borderColor,
                backgroundColor,
              },
              webCursor(busy ? "default" : "pointer"),
            ]}
          >
            <Icon name={isAllow ? "Check" : "X"} size={11} color={textColor} />
            <Text style={{ color: textColor, fontSize: 11.5, fontWeight: "600" }}>{act.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function PermissionBanner({
  theme,
  agentId,
  permissions,
  onRespond,
}: {
  theme: PluginTheme;
  agentId: string;
  permissions: readonly PendingPermissionView[];
  onRespond: PermissionRespondHandler;
}) {
  const { L } = useLang();
  if (!permissions.length) return null;
  const c = theme.colors;
  const first = permissions[0];
  return (
    <View
      style={{
        padding: 10,
        borderRadius: 11,
        borderWidth: 1,
        borderColor: withAlpha(c.statusWarning, 0.55),
        backgroundColor: withAlpha(c.statusWarning, 0.12),
        gap: 7,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name="AlertTriangle" size={14} color={c.statusWarning} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>
            {first.title || first.name}
            {permissions.length > 1 ? L(` (${permissions.length} pending)`, `（共 ${permissions.length} 项待审批）`) : ""}
          </Text>
          {first.description ? (
            <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>
              {first.description}
            </Text>
          ) : null}
        </View>
      </View>
      <PermissionActionRow
        theme={theme}
        agentId={agentId}
        requestId={first.id}
        actions={first.actions}
        onRespond={onRespond}
      />
    </View>
  );
}
