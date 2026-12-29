import { T, useGT } from "gt-react";
import { LayoutDashboardIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { useProjects } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { CeoDashboard } from "./CeoDashboard";
import { MachineMeshPanel } from "./MachineMeshPanel";
import { MemberProvidersSection } from "./MemberProvidersSection";
import { TeamJoinLinksCard } from "./TeamJoinLinksCard";
import { TeamOverview } from "./TeamOverview";
import { placesOf, useShownCompanies } from "./useTeam";

type OverviewTab = "ceo" | "team" | "mesh" | "byos";

/** The company at a glance, and behind it the machines, invites and keys its people share. */
export function OverviewPage() {
  const gt = useGT();

  const { environments } = useEnvironments();
  const projects = useProjects();
  const companies = useShownCompanies();
  const [tab, setTab] = useState<OverviewTab>("team");

  const tabs = {
    team: <T context="a company's AI employees">Team</T>,
    ceo: <T>CEO</T>,
    mesh: <T>Machines & Invites</T>,
    byos: <T>My Keys (BYOS)</T>,
  };
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected =
    companies.find(({ company }) => company.projectKey === selectedKey) ?? companies[0];
  const place = selected ? placesOf(selected)[0] : null;
  const hubEnvironmentId =
    place?.environmentId ?? projects[0]?.environmentId ?? environments[0]?.environmentId ?? null;
  const companyProjectId = place?.projectId ?? projects[0]?.id ?? null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="@container bg-background">
        <WorkspaceBreadcrumb ariaLabel={gt`Overview`} className="overflow-hidden">
          <WorkspaceBreadcrumbItem current>
            <h1 className="flex items-center gap-2 truncate">
              <LayoutDashboardIcon className="size-4" aria-hidden />
              <T>Overview</T>
            </h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        <div className="ml-auto w-40 @2xl:hidden">
          <Select
            value={tab}
            onValueChange={(value) => {
              if (value !== null) setTab(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`What to show`}>
              <SelectValue>{tabs[tab]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="team">{tabs.team}</SelectItem>
              <SelectItem value="ceo">{tabs.ceo}</SelectItem>
              <SelectItem value="mesh">{tabs.mesh}</SelectItem>
              <SelectItem value="byos">{tabs.byos}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
        <div className="ml-auto hidden min-w-0 items-center gap-2 overflow-x-auto @2xl:flex">
          <ToggleGroup
            aria-label={gt`What to show`}
            value={[tab]}
            onValueChange={(next) => {
              const v = next[0];
              if (v === "team" || v === "ceo" || v === "mesh" || v === "byos") setTab(v);
            }}
          >
            <Toggle value="team">{tabs.team}</Toggle>
            <Toggle value="ceo">{tabs.ceo}</Toggle>
            <Toggle value="mesh">{tabs.mesh}</Toggle>
            <Toggle value="byos">{tabs.byos}</Toggle>
          </ToggleGroup>
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-4 pb-10 scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-6xl @container flex-col gap-5">
          {companies.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {companies.map(({ company }) => {
                const key = company.projectKey;
                return (
                  <Button
                    key={key}
                    size="xs"
                    variant={selected?.company.projectKey === key ? "default" : "outline"}
                    onClick={() => setSelectedKey(key)}
                  >
                    {company.displayName}
                  </Button>
                );
              })}
            </div>
          ) : null}

          {tab === "team" ? (
            <TeamOverview
              key={selected?.company.projectKey}
              companies={selected ? [selected] : []}
              hub={
                hubEnvironmentId && companyProjectId
                  ? { environmentId: hubEnvironmentId, projectId: companyProjectId }
                  : null
              }
              onManage={() => setTab("mesh")}
            />
          ) : tab === "ceo" ? (
            place ? (
              <CeoDashboard
                key={selected?.company.projectKey}
                environmentId={place.environmentId}
                projectId={place.projectId}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>Set up a company in Settings → Company.</T>
              </p>
            )
          ) : tab === "mesh" ? (
            hubEnvironmentId !== null && companyProjectId !== null ? (
              <div className="flex flex-col gap-4">
                <TeamJoinLinksCard environmentId={hubEnvironmentId} projectId={companyProjectId} />
                <MachineMeshPanel
                  hubEnvironmentId={hubEnvironmentId}
                  projectId={companyProjectId}
                />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>Create or open a company workspace first to manage team links and machines.</T>
              </p>
            )
          ) : hubEnvironmentId !== null ? (
            <MemberProvidersSection environmentId={hubEnvironmentId} />
          ) : null}
        </div>
      </div>
    </SidebarInset>
  );
}
