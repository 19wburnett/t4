import { useAtomValue } from "@effect/atom-react";
import {
  buildEmployeeOrgTree,
  type EmployeeOrgNode,
  type TeamMember,
} from "@t3tools/client-runtime/state/team";
import { T, useMessages, Var } from "gt-react";
import { ChevronRightIcon, PlusIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import type { CompanyWorkspaceEntry } from "~/companyWorkspace";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { teamEnvironment } from "~/state/team";
import { EmployeeFace } from "../team/EmployeeFace";
import { HireDialog } from "../team/HireDialog";
import { needsOwner, standingText } from "../team/teamText";
import { placesOf, useOpenEmployee, useTeam } from "../team/useTeam";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";

/** The company's AI employees. Each opens the chat that is theirs, with everything about them. */
export function CompanyTeamSection(props: { readonly entry: CompanyWorkspaceEntry }) {
  const places = placesOf(props.entry);
  const team = useTeam([places]);
  const orgTree = buildEmployeeOrgTree(team);
  const canHire = useAtomValue(teamEnvironment.hire.permissionAtom(places[0]!.environmentId));
  const [hiring, setHiring] = useState(false);
  return (
    <section aria-labelledby="company-hub-team" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="company-hub-team" className="text-sm font-medium text-muted-foreground">
          <T>Team</T>
        </h2>
        <div className="ml-auto">
          <Button size="xs" variant="ghost" disabled={!canHire} onClick={() => setHiring(true)}>
            <PlusIcon aria-hidden />
            <T context="verb">Hire</T>
          </Button>
        </div>
      </div>
      {orgTree.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UsersIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No team yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Hire an AI employee for a job you keep doing.</T>{" "}
              <T>
                They remember what you teach them, start work by themselves, and ask you before
                anything reaches other people.
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {orgTree.map((node) => (
            <EmployeeBranch key={`${node.member.environmentId}:${node.member.id}`} node={node} />
          ))}
        </div>
      )}
      {hiring ? <HireDialog companies={[props.entry]} onClose={() => setHiring(false)} /> : null}
    </section>
  );
}

function EmployeeBranch({ node }: { readonly node: EmployeeOrgNode<TeamMember> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <EmployeeCard member={node.member} />
      {node.reports.length > 0 ? (
        <div className="flex flex-col gap-1.5 pl-3">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-expanded={open}
            onClick={() => setOpen((current) => !current)}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3 transition-transform", open && "rotate-90")}
            />
            {open ? (
              <T>
                Hide <Var>{node.totalReports}</Var> direct reports
              </T>
            ) : (
              <T>
                Show <Var>{node.totalReports}</Var> direct reports
              </T>
            )}
          </Button>
          {open ? (
            <div className="flex flex-col gap-1.5 border-l border-border/60 pl-2.5">
              {node.reports.map((child) => (
                <EmployeeBranch
                  key={`${child.member.environmentId}:${child.member.id}`}
                  node={child}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function EmployeeCard({ member }: { readonly member: TeamMember }) {
  const m = useMessages();
  const nowMinute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const openEmployee = useOpenEmployee();
  const status = standingText(member.standing, { m, timestampFormat, nowMinute });
  return (
    <button
      type="button"
      onClick={() => void openEmployee(member)}
      className="flex min-w-0 cursor-pointer items-center gap-3 rounded-lg border border-border/70 bg-background/70 px-3 py-2.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <EmployeeFace employeeId={member.id} dimmed={member.paused} className="size-9" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span dir="auto" className="truncate text-sm font-medium">
          {member.name}
        </span>
        <span dir="auto" className="truncate text-xs text-muted-foreground">
          {member.role}
        </span>
        {status === null ? null : (
          <span
            dir="auto"
            className={cn(
              "truncate text-xs",
              needsOwner(member.standing) ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {status}
          </span>
        )}
      </span>
    </button>
  );
}
