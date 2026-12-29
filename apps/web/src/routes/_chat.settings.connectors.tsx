import { createFileRoute } from "@tanstack/react-router";

import { ConnectorsSettingsPanel } from "../components/settings/ConnectorsSettings";
import { ToolsSettingsPanel } from "../components/settings/ToolsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/connectors")({
  component: () => (
    <ConnectorsSettingsPanel>
      <ToolsSettingsPanel />
    </ConnectorsSettingsPanel>
  ),
});
