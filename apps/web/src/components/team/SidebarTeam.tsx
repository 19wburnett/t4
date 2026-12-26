import type { TeamMember } from "@t3tools/client-runtime/state/team";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { useParams } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import { lazy, memo, Suspense, useState } from "react";

import type { CompanyWorkspaceEntry } from "~/companyWorkspace";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { teamEnvironment } from "~/state/team";
import { resolveThreadRouteTarget } from "~/threadRoutes";
import { useAtomValue } from "@effect/atom-react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";
import { EmployeeFace } from "./EmployeeFace";
import { needsOwner, standingText } from "./teamText";
import { placesOf, useOpenEmployee, useShownCompanies, useTeam } from "./useTeam";

const HireDialog = lazy(async () => ({ default: (await import("./HireDialog")).HireDialog }));

/** A company's AI employees, each a click away. Hidden until there is a company. */
export const SidebarTeam = memo(function SidebarTeam() {
  const companies = useShownCompanies();
  return companies.length === 0 ? null : <TeamList companies={companies} />;
});

function TeamList(props: { readonly companies: ReadonlyArray<CompanyWorkspaceEntry> }) {
  const gt = useGT();
  const team = useTeam(props.companies.map(placesOf));
  const canHire = useAtomValue(
    teamEnvironment.hire.permissionAtom(placesOf(props.companies[0]!)[0]!.environmentId),
  );
  const [expanded, setExpanded] = useState(true);
  const [hiring, setHiring] = useState(false);
  const waiting = team.filter(({ standing }) => needsOwner(standing)).length;
  // Nobody to show and nobody to hire: a teammate without the rights sees no empty heading.
  if (team.length === 0 && !canHire) return null;
  const companyOf = (member: TeamMember) =>
    props.companies.find((company) =>
      placesOf(company).some(
        (place) =>
          place.environmentId === member.environmentId && place.projectId === member.projectId,
      ),
    )?.company.displayName;
  const spansCompanies = new Set(team.map(companyOf)).size > 1;

  return (
    <SidebarGroup>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={team.length === 0 ? undefined : expanded}
            onClick={() => setExpanded(!expanded)}
            accessory={
              !expanded && waiting > 0 ? (
                <Badge size="sm" aria-label={gt`${{ count: waiting }} need you`}>
                  {waiting}
                </Badge>
              ) : undefined
            }
          >
            <T context="a company's AI employees">Team</T>
          </CollapsibleSectionHeader>
        </div>
        {canHire ? (
          <Button size="xs" variant="ghost-muted" onClick={() => setHiring(true)}>
            <PlusIcon aria-hidden />
            <T context="verb">Hire</T>
          </Button>
        ) : null}
      </div>
      {expanded && team.length > 0 ? (
        <SidebarMenu>
          {team.map((member) => (
            <TeamRow
              key={`${member.environmentId}:${member.projectId}:${member.id}`}
              member={member}
              company={spansCompanies ? companyOf(member) : undefined}
            />
          ))}
        </SidebarMenu>
      ) : null}
      {hiring ? (
        <Suspense fallback={null}>
          <HireDialog companies={props.companies} onClose={() => setHiring(false)} />
        </Suspense>
      ) : null}
    </SidebarGroup>
  );
}

function TeamRow(props: { readonly member: TeamMember; readonly company: string | undefined }) {
  const { member, company } = props;
  const { standing, chat } = member;
  const m = useMessages();
  const nowMinute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { isMobile, setOpenMobile } = useSidebar();
  const openEmployee = useOpenEmployee();
  const routeTarget = resolveThreadRouteTarget(useParams({ strict: false }));
  const isOpen =
    chat !== null &&
    routeTarget?.kind === "server" &&
    routeTarget.threadRef.threadId === chat.id &&
    routeTarget.threadRef.environmentId === chat.environmentId;
  const status = standingText(standing, { m, timestampFormat, nowMinute }) ?? member.role;
  const unread = !isOpen && chat !== null && hasUnseenCompletion(chat);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        size="lg"
        isActive={isOpen}
        title={[member.role, company].filter(Boolean).join(" · ")}
        onClick={() => {
          if (isMobile) setOpenMobile(false);
          void openEmployee(member);
        }}
      >
        <EmployeeFace employeeId={member.id} dimmed={standing.kind === "paused"} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span
              dir="auto"
              className={cn(
                "truncate text-sidebar-foreground",
                (unread || needsOwner(standing)) && "font-semibold",
              )}
            >
              {member.name}
            </span>
            {company === undefined ? null : (
              <span dir="auto" className="truncate text-2xs font-normal">
                {company}
              </span>
            )}
          </span>
          <span
            dir="auto"
            className={cn(
              "truncate text-xs font-normal",
              standing.kind === "approval" || standing.kind === "input"
                ? "text-warning-foreground"
                : needsOwner(standing)
                  ? "text-destructive-foreground"
                  : "text-sidebar-muted-foreground",
            )}
          >
            {status}
          </span>
        </span>
        {standing.kind === "approval" || standing.kind === "input" ? (
          <Badge size="sm">{standing.count}</Badge>
        ) : standing.kind === "stuck" || standing.kind === "limited" ? (
          <Badge size="sm" variant="destructive" aria-hidden>
            !
          </Badge>
        ) : unread ? (
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-primary" />
        ) : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
