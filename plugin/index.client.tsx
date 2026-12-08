import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { createBoardScreen } from "./client/board-screen";
import { createHomeScreen } from "./client/home-screen";
import { messages } from "./client/i18n";
import { InfiniPanelSettingsScreen } from "./client/settings-screen";
import { prefsGetRpc } from "./shared/model";

export default function contribute(client: PluginClientContext) {
  const openScreen = client.openScreen.bind(client);
  const openGlobalSettings = () => {
    if (typeof client.openSettings === "function") {
      client.openSettings("infinipanel-settings");
    }
  };

  function InfiniPanelItem({ currentScreen, openScreen: open }: PluginSidebarItemProps) {
    const getPrefs = useRpc(prefsGetRpc);
    // Reopen the last canvas; the project list is one tap away from the canvas top bar.
    const onPress = () =>
      getPrefs({})
        .then((prefs) => open(prefs.lastProjectId ? { screenId: "board", params: { projectId: prefs.lastProjectId } } : { screenId: "home" }))
        .catch(() => open({ screenId: "home" }));
    return <SidebarRow icon="LayoutDashboard" active={currentScreen !== null} onPress={onPress} />;
  }

  const cleanups = [
    client.addScreen({ id: "home", title: messages.message("appName"), Component: createHomeScreen(openScreen, openGlobalSettings) }),
    client.addScreen({
      id: "board",
      title: (params) => (params.name ? messages.message("boardTitleProject", { name: params.name }) : messages.message("boardTitle")),
      Component: createBoardScreen(openScreen, openGlobalSettings),
    }),
    client.addSettingsScreen({
      id: "infinipanel-settings",
      title: messages.message("appName"),
      icon: "LayoutDashboard",
      Component: InfiniPanelSettingsScreen,
    }),
    client.addSidebarHeaderItem({ id: "infinipanel", title: messages.message("appName"), Component: InfiniPanelItem }),
    client.addCommandCenterItem({
      id: "open",
      title: messages.message("openCommand"),
      icon: "LayoutDashboard",
      keywords: ["canvas", "画布", "infinipanel", "freeform", "无边记"],
      context: "global",
      onSelect: (ctx) => ctx.openScreen({ screenId: "home" }),
    }),
    client.addCommandCenterItem({
      id: "open-project",
      title: messages.message("openProjectCommand"),
      icon: "LayoutDashboard",
      keywords: ["canvas", "画布", "infinipanel"],
      context: "workspace",
      onSelect: (ctx) =>
        ctx.openScreen({
          screenId: "board",
          params: { projectId: ctx.workspace.projectId, name: ctx.workspace.projectDisplayName },
        }),
    }),
    client.addCommandCenterItem({
      id: "open-settings",
      title: messages.message("openSettingsCommand"),
      icon: "Settings",
      keywords: ["settings", "设置", "全局设置", "infinipanel", "sidecar", "master"],
      context: "global",
      onSelect: (ctx) => ctx.openSettings("infinipanel-settings"),
    }),
  ];
  return () => {
    for (const cleanup of cleanups) void cleanup();
  };
}
