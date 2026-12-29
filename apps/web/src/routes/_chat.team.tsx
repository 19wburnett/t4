import { createFileRoute } from "@tanstack/react-router";

import { OverviewPage } from "../components/team/OverviewPage";

export const Route = createFileRoute("/_chat/team")({
  component: OverviewPage,
});
