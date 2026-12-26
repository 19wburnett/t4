import { msg } from "gt-react";

import { ArtifactsSidebarLink } from "../components/artifacts/ArtifactsSidebarLink";
import { EmailSidebarLink } from "../components/email/EmailSidebarLink";
import { MissionControlSidebarLink } from "../components/team/MissionControlSidebarLink";
import { NeedsYouLink } from "../components/team/NeedsYouLink";
import { SidebarTeam } from "../components/team/SidebarTeam";
import { t4ExtensionSlots } from "./T4ExtensionSlots";

/** T4's own additions to shared screens. The slot outlets load this once. */
t4ExtensionSlots.register("sidebar-section", {
  id: "t4.team",
  placement: "above-projects",
  label: msg("Team"),
  order: 10,
  isVisible: ({ isSearchingThreads }) => !isSearchingThreads,
  render: () => <SidebarTeam />,
});
t4ExtensionSlots.register("sidebar-section", {
  id: "t4.needs-you",
  placement: "above-projects",
  label: msg("Needs you"),
  order: 20,
  isVisible: ({ isSearchingThreads }) => !isSearchingThreads,
  render: ({ pathname }) => <NeedsYouLink pathname={pathname} />,
});
t4ExtensionSlots.register("sidebar-section", {
  id: "t4.email",
  placement: "above-projects",
  label: msg("Email"),
  order: 30,
  isVisible: ({ isSearchingThreads }) => !isSearchingThreads,
  render: ({ pathname }) => <EmailSidebarLink pathname={pathname} />,
});
t4ExtensionSlots.register("sidebar-section", {
  id: "t4.team.mission-control",
  placement: "above-projects",
  order: 50,
  label: msg("Mission Control"),
  isVisible: ({ isSearchingThreads }) => !isSearchingThreads,
  render: ({ pathname }) => <MissionControlSidebarLink pathname={pathname} />,
});
t4ExtensionSlots.register("sidebar-section", {
  id: "t4.artifacts.library",
  placement: "above-projects",
  order: 100,
  label: msg("Artifacts"),
  isVisible: ({ isSearchingThreads }) => !isSearchingThreads,
  render: ({ pathname }) => <ArtifactsSidebarLink pathname={pathname} />,
});
