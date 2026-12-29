import { useAtomValue } from "@effect/atom-react";
import {
  buildEmployeeOrgTree,
  type EmployeeOrgNode,
  teamOverview,
  improvementRequest,
  inviteCounts,
  type TeamMember,
} from "@t3tools/client-runtime/state/team";
import { T, useGT, useMessages, useLocale, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  CpuIcon,
  HistoryIcon,
  PencilIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  UserPlusIcon,
} from "lucide-react";
import { lazy, Suspense, useState } from "react";

import type { CompanyWorkspaceEntry } from "~/companyWorkspace";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { coverageAtom, teamEnvironment, type TeamPlace } from "~/state/team";
import { teamMeshEnvironment } from "~/state/teamMesh";
import { ThreadDetailsMachineLoad } from "../chat/ThreadDetailsMachineLoad";
import { useCompanyMachines } from "../companyHub/useCompanyRecords";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { EmployeeFace } from "./EmployeeFace";
import { EditNumbersDialog, NumberRow } from "./EmployeeNumbers";
import { useDesign } from "./useDesign";
import { placesOf, useOpenEmployee, useTeam } from "./useTeam";

const HireDialog = lazy(async () => ({ default: (await import("./HireDialog")).HireDialog }));
const panel = "rounded-xl border border-border/65 bg-card p-4 min-w-0";
const colors = ["text-success", "text-info", "text-update", "text-warning"];
const keyOf = (member: TeamMember) =>
  JSON.stringify([member.environmentId, member.projectId, member.id]);

export function TeamOverview(props: {
  readonly companies: ReadonlyArray<CompanyWorkspaceEntry>;
  readonly hub: TeamPlace | null;
  readonly onManage: () => void;
}) {
  const team = useTeam(props.companies.map(placesOf));
  const orgTree = buildEmployeeOrgTree(team);
  const m = useMessages();
  const locale = useLocale();
  const { stats, refinements, changes } = teamOverview(team, m);
  const [hiring, setHiring] = useState(false);
  return (
    <>
      <div className="grid grid-cols-2 gap-2 @3xl:grid-cols-4 @3xl:gap-3">
        {stats.map(({ label, count, total }, index) => (
          <div key={label} className={cn(panel, "flex items-center gap-3")}>
            <svg
              aria-hidden
              viewBox="0 0 40 40"
              className={cn("size-11 shrink-0 -rotate-90", colors[index])}
              fill="none"
              strokeWidth="4"
            >
              <circle cx="20" cy="20" r="17" className="stroke-muted" />
              {count > 0 ? (
                <circle
                  cx="20"
                  cy="20"
                  r="17"
                  pathLength="100"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeDasharray={`${(100 * count) / total} 100`}
                />
              ) : null}
            </svg>
            <div>
              <div className="text-xl font-semibold tabular-nums">
                {total ? count : "–"}
                {total ? (
                  <span className="text-sm font-normal text-muted-foreground"> / {total}</span>
                ) : null}
              </div>
              <div className="text-xs text-muted-foreground">{label}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="grid items-start gap-4 @3xl:grid-cols-[minmax(0,1.6fr)_minmax(17rem,1fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">
              <T>Employee KPIs</T>
            </h2>
            {props.companies.length ? (
              <Button size="xs" variant="outline" onClick={() => setHiring(true)}>
                <PlusIcon aria-hidden />
                <T context="verb">Hire</T>
              </Button>
            ) : null}
          </div>
          {team.length === 0 ? (
            <div className={cn(panel, "text-sm text-muted-foreground")}>
              {props.companies.length ? (
                <T>Nobody works here yet</T>
              ) : (
                <T>Set up a company in Settings → Company.</T>
              )}
            </div>
          ) : null}
          {orgTree.map((node) => (
            <ScorecardBranch key={keyOf(node.member)} node={node} />
          ))}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          {props.hub ? <Resources hub={props.hub} onManage={props.onManage} /> : null}
          <section className={panel}>
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <SlidersHorizontalIcon className="size-4 text-update" aria-hidden />
              <T>Things to refine</T>
            </h2>
            {props.hub ? <Coverage hub={props.hub} /> : null}
            {refinements.length ? (
              <div className="mt-2 divide-y divide-border/50">
                {refinements.map(({ member, issue }) => (
                  <Refinement key={keyOf(member)} member={member} issue={issue} />
                ))}
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground [[data-coverage]~&]:hidden">
                <T>Nothing flagged</T>
              </p>
            )}
          </section>
          <section className={panel}>
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <HistoryIcon className="size-4 text-muted-foreground" aria-hidden />
              <T>Instruction changes</T>
            </h2>
            {changes.length === 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">
                <T>No changes recorded</T>
              </p>
            ) : null}
            {changes.map(({ at, member, readings }) => (
              <div key={keyOf(member) + at} className="mt-3 text-xs">
                <div className="flex justify-between gap-2 font-medium">
                  <span className="truncate">{member.name}</span>
                  <RelativeTime timestamp={at} />
                </div>
                {readings.map((r) => (
                  <div
                    key={r.name}
                    className="mt-1 flex flex-wrap justify-between gap-1 text-muted-foreground"
                  >
                    <span>{r.name}</span>
                    <span
                      className={cn(
                        "tabular-nums",
                        r.after !== r.before &&
                          (r.after < r.before === r.lower
                            ? "text-success-foreground"
                            : "text-warning-foreground"),
                      )}
                    >
                      {r.before.toLocaleString(locale)}
                      {r.unit} → {r.after.toLocaleString(locale)}
                      {r.unit}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </section>
        </div>
      </div>
      {hiring ? (
        <Suspense fallback={null}>
          <HireDialog companies={props.companies} onClose={() => setHiring(false)} />
        </Suspense>
      ) : null}
    </>
  );
}

function ScorecardBranch({ node }: { readonly node: EmployeeOrgNode<TeamMember> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <Scorecard
        member={node.member}
        reportCount={node.totalReports}
        reportsOpen={open}
        onToggleReports={node.reports.length > 0 ? () => setOpen((current) => !current) : undefined}
      />
      {open && node.reports.length > 0 ? (
        <div className="ml-4 flex flex-col gap-2 border-l border-border/60 pl-3">
          {node.reports.map((child) => (
            <ScorecardBranch key={keyOf(child.member)} node={child} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Scorecard(props: {
  readonly member: TeamMember;
  readonly reportCount?: number;
  readonly reportsOpen?: boolean;
  readonly onToggleReports?: (() => void) | undefined;
}) {
  const { member, reportCount = 0, reportsOpen = false, onToggleReports } = props;
  const gt = useGT();
  const openEmployee = useOpenEmployee();
  const [editing, setEditing] = useState(false);
  const canChange = useAtomValue(teamEnvironment.update.permissionAtom(member.environmentId));
  const { board, name, role } = member;
  return (
    <article className={cn(panel, "flex flex-col gap-3")}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={gt`Open the chat with ${{ name }}`}
          onClick={() => void openEmployee(member)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <EmployeeFace employeeId={member.id} className="size-8" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium">{name}</span>
            <span className="truncate text-xs text-muted-foreground">{role}</span>
          </span>
        </button>
        {member.paused ? (
          <span className="text-xs text-muted-foreground">
            <T>Paused</T>
          </span>
        ) : null}
        {canChange && board ? (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Change what ${{ name }} is measured by`}
            onClick={() => setEditing(true)}
          >
            <PencilIcon />
          </Button>
        ) : null}
      </div>
      {board && board.kpis.length ? (
        <ul className="flex flex-col gap-2.5">
          {board.kpis.map((kpi) => (
            <NumberRow key={kpi.name} kpi={kpi} compact />
          ))}
        </ul>
      ) : (
        <div className="text-xs text-muted-foreground">{board ? <T>No numbers yet</T> : "–"}</div>
      )}
      {onToggleReports !== undefined && reportCount > 0 ? (
        <div>
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-expanded={reportsOpen}
            onClick={onToggleReports}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3 transition-transform", reportsOpen && "rotate-90")}
            />
            {reportsOpen ? (
              <T>
                Hide <Var>{reportCount}</Var> direct reports
              </T>
            ) : (
              <T>
                Show <Var>{reportCount}</Var> direct reports
              </T>
            )}
          </Button>
        </div>
      ) : null}
      {editing && board ? (
        <EditNumbersDialog employee={member} kpis={board.kpis} onClose={() => setEditing(false)} />
      ) : null}
    </article>
  );
}

function Refinement({ member, issue }: { member: TeamMember; issue: string }) {
  const { canDesign, starting, design } = useDesign(member);
  const m = useMessages();
  const gt = useGT();
  return (
    <div className="flex items-center gap-2 py-2">
      <EmployeeFace employeeId={member.id} className="size-7" />
      <div className="min-w-0 flex-1 text-xs">
        <div className="truncate font-medium">{member.name}</div>
        <div className="wrap-anywhere text-muted-foreground">{issue}</div>
      </div>
      {canDesign ? (
        <Button
          size="icon-sm"
          variant="outline"
          disabled={starting}
          title={gt`Improve with AI`}
          aria-label={gt`Improve with AI`}
          onClick={() => void design(improvementRequest(member, issue, m))}
        >
          <SlidersHorizontalIcon />
        </Button>
      ) : null}
    </div>
  );
}

function Resources({ hub, onManage }: { hub: TeamPlace; onManage: () => void }) {
  const machines = useCompanyMachines(hub.environmentId, hub.projectId);
  const connected = useConnectedEnvironmentIds();
  const canInvite = useAtomValue(
    teamMeshEnvironment.createJoinLink.permissionAtom(hub.environmentId),
  );
  return (
    <>
      <section className={panel}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <CpuIcon className="size-4 text-info" aria-hidden />
            <T>Machine load</T>
          </h2>
          <Button size="xs" variant="ghost-muted" onClick={onManage}>
            <T>Manage</T>
            <ArrowUpRightIcon aria-hidden />
          </Button>
        </div>
        {machines.map(({ environmentId, name }) => (
          <div key={environmentId} className="mt-3">
            <div className="flex items-center gap-2 text-xs">
              <span
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  connected.includes(environmentId) ? "bg-success" : "bg-muted-foreground",
                )}
              />
              <span className="truncate">{name}</span>
            </div>
            {connected.includes(environmentId) ? (
              <div className="-mx-2">
                <ThreadDetailsMachineLoad environmentId={environmentId} />
                <span className="mx-2 hidden text-xs text-muted-foreground only:block">
                  <T>Unavailable</T>
                </span>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">
                <T>Disconnected</T>
              </span>
            )}
          </div>
        ))}
      </section>
      {canInvite ? <Invites hub={hub} onManage={onManage} /> : null}
    </>
  );
}

function Invites({ hub, onManage }: { hub: TeamPlace; onManage: () => void }) {
  const target = { environmentId: hub.environmentId, input: { companyProjectId: hub.projectId } };
  const links = useAtomValue(teamMeshEnvironment.joinLinks(target));
  const requests = useAtomValue(teamMeshEnvironment.joinRequests(target));
  const { active, pending } = inviteCounts(links, requests, useNowMinute());
  return (
    <section className={panel}>
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <UserPlusIcon className="size-4 text-success" aria-hidden />
          <T>Invites</T>
        </h2>
        <Button size="xs" variant="ghost-muted" onClick={onManage}>
          <T>Manage</T>
          <ArrowUpRightIcon aria-hidden />
        </Button>
      </div>
      <div className="mt-3 grid grid-cols-2 divide-x divide-border text-xs text-muted-foreground">
        <div>
          <div className="text-lg font-medium text-foreground tabular-nums">{active ?? "–"}</div>
          <T>Active links</T>
        </div>
        <div className="pl-4">
          <div
            className={cn(
              "text-lg font-medium tabular-nums",
              pending ? "text-warning-foreground" : "text-foreground",
            )}
          >
            {pending ?? "–"}
          </div>
          <T>Pending requests</T>
        </div>
      </div>
    </section>
  );
}

function Coverage({ hub }: { hub: TeamPlace }) {
  const m = useMessages();
  const items = useAtomValue(coverageAtom(JSON.stringify([hub.environmentId, hub.projectId])));
  return (
    <>
      {items.map((item) => (
        <p
          data-coverage
          key={item.key}
          className="mt-2 text-xs wrap-anywhere text-warning-foreground"
        >
          {m(item.label)}
        </p>
      ))}
    </>
  );
}
