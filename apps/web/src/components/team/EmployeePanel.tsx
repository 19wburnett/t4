import { useAtomValue } from "@effect/atom-react";
import { doneSince, TEAM, type TeamMember } from "@t3tools/client-runtime/state/team";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TeamUpdateInput } from "@t3tools/contracts/team";
import { readEmployeeFile } from "@t3tools/shared/companyTeam";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { EllipsisIcon, PauseIcon, PencilIcon, PlayIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { ensureLocalApi } from "~/localApi";
import { useProviderEntryByEnvironmentAndInstanceId } from "~/hooks/useProviderEntryByEnvironmentAndInstanceId";
import { cn } from "~/lib/utils";
import { useQuietThreadShells, useThreadOutline } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { teamEnvironment } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { EditJobDialog } from "./EditJobDialog";
import { EmployeeDuties } from "./EmployeeDuties";
import { EmployeeFace } from "./EmployeeFace";
import { EmployeeLimits } from "./EmployeeLimits";
import { EmployeeNumbers, TeamNumbers } from "./EmployeeNumbers";
import { EmployeeWork } from "./EmployeeWork";
import { EmployeeWorkday } from "./EmployeeWorkday";
import { PanelSection } from "./PanelSection";
import { needsOwner, standingText } from "./teamText";
import { reportTeamFailure } from "./reportTeamFailure";
import { useDesign } from "./useDesign";
import { useEmployeeOf, useOpenEmployee, useTeam } from "./useTeam";

const OTHER_CHATS_SHOWN = 8;

/** Everything about the AI employee a chat belongs to, and what the owner can change about them. */
export function EmployeePanel(props: { readonly threadRef: ScopedThreadRef }) {
  const employee = useEmployeeOf(props.threadRef);
  if (employee === null) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            <T>Nobody works here</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>This chat's employee is no longer on the team.</T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return <Profile key={`${employee.environmentId}:${employee.id}`} employee={employee} />;
}

function Profile(props: { readonly employee: TeamMember }) {
  const { employee } = props;
  const { environmentId, projectId, id: employeeId, name, chat, paused, standing } = employee;
  const gt = useGT();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const canChange = useAtomValue(teamEnvironment.update.permissionAtom(environmentId));
  const team = useTeam([[{ environmentId, projectId }]]);
  const openEmployee = useOpenEmployee();
  const managerMember =
    employee.reportsTo === null ? null : (team.find(({ id }) => id === employee.reportsTo) ?? null);
  const directReports = team.filter(({ reportsTo }) => reportsTo === employeeId);
  const setPaused = useAtomCommand(teamEnvironment.setPaused, { reportFailure: false });
  const letGo = useAtomCommand(teamEnvironment.letGo, { reportFailure: false });
  const { design, canDesign } = useDesign({ environmentId, projectId });
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const file = useEnvironmentQuery(
    teamEnvironment.file({
      environmentId,
      input: { projectId, collection: TEAM, recordId: employeeId },
    }),
  );
  const workingState = useEnvironmentQuery(
    teamEnvironment.state({
      environmentId,
      input: { projectId, employeeId },
    }),
  );
  const { job, memory } = readEmployeeFile(file.data?.body ?? "");
  const providerEntry = useProviderEntryByEnvironmentAndInstanceId().get(
    `${environmentId}:${chat?.modelSelection.instanceId}`,
  );
  const modelName =
    providerEntry?.models.find(({ slug }) => slug === chat?.modelSelection.model)?.name ??
    chat?.modelSelection.model;
  const status = standingText(standing, { m, timestampFormat, nowMinute });

  const togglePause = async () => {
    setBusy(true);
    const result = await setPaused({
      environmentId,
      input: { projectId, employeeId, paused: !paused },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      reportTeamFailure(
        paused ? gt`Could not start ${{ name }} again` : gt`Could not pause ${{ name }}`,
        result,
      );
    }
  };
  const sendAway = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Let ${{ name }} go? Their duties end and what they remember is deleted. The chat stays in the archive.`,
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await letGo({ environmentId, input: { projectId, employeeId } });
    setBusy(false);
    if (result._tag === "Failure") reportTeamFailure(gt`Could not let ${{ name }} go`, result);
  };

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="flex flex-col gap-5 p-4">
        <header className="flex items-start gap-3">
          <EmployeeFace employeeId={employeeId} dimmed={paused} className="size-11" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <h2 dir="auto" className="truncate text-base font-semibold">
                {name}
              </h2>
              {employee.manager ? (
                <Badge size="sm" variant="secondary">
                  <T>Manager</T>
                </Badge>
              ) : null}
            </div>
            <p dir="auto" className="text-sm text-muted-foreground">
              {employee.role}
            </p>
            {managerMember === null ? null : (
              <p className="text-xs text-muted-foreground">
                <T>
                  Reports to{" "}
                  <button
                    type="button"
                    className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                    onClick={() => void openEmployee(managerMember)}
                  >
                    <Var>{managerMember.name}</Var>
                  </button>
                </T>
              </p>
            )}
            {modelName === undefined ? null : (
              <p className="text-xs text-muted-foreground">
                <T>
                  Runs on{" "}
                  <Var>{[providerEntry?.displayName, modelName].filter(Boolean).join(" · ")}</Var>
                </T>
              </p>
            )}
            {status === null ? null : (
              <p
                className={cn(
                  "text-xs",
                  needsOwner(standing) ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {status}
              </p>
            )}
          </div>
          {canChange ? (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void togglePause()}
              >
                {paused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
                {paused ? (
                  <T context="verb, an AI employee's duties run again">Start again</T>
                ) : (
                  <T context="verb, stop an AI employee's duties for now">Pause</T>
                )}
              </Button>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={gt`More about ${{ name }}`}
                    />
                  }
                >
                  <EllipsisIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => setEditing(true)}>
                    <T>Edit name and job</T>
                  </MenuItem>
                  <MenuItem
                    disabled={!canDesign}
                    onClick={() => void design(gt`Help me make ${{ name }} better at their job.`)}
                  >
                    <T>Improve with AI</T>
                  </MenuItem>
                  <MenuItem variant="destructive" onClick={() => void sendAway()}>
                    <T context="verb, end an AI employee's job">Let go</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>
          ) : null}
        </header>
        {chat === null ? null : <Today employee={employee} chat={chat} nowMinute={nowMinute} />}
        {directReports.length > 0 ? (
          <PanelSection title={<T>Direct reports</T>}>
            <div className="flex flex-col gap-1">
              {directReports.map((report) => (
                <button
                  key={report.id}
                  type="button"
                  onClick={() => void openEmployee(report)}
                  className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <EmployeeFace employeeId={report.id} dimmed={report.paused} className="size-6" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{report.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{report.role}</span>
                </button>
              ))}
            </div>
          </PanelSection>
        ) : null}
        <EmployeeNumbers employee={employee} canChange={canChange} />
        {employee.lead ? <TeamNumbers team={team.filter(({ id }) => id !== employeeId)} /> : null}
        <EmployeeWork employee={employee} canChange={canChange} />
        <EmployeeDuties employee={employee} canChange={canChange} />
        <WorkingState
          employee={employee}
          contents={workingState.data?.contents ?? ""}
          loaded={workingState.data !== null}
          canChange={canChange}
        />
        <Memory
          employee={employee}
          memory={memory}
          loaded={file.data !== null}
          canChange={canChange}
        />
        <EmployeeWorkday employee={employee} canChange={canChange} />
        <EmployeeLimits employee={employee} />
        <PanelSection
          title={<T>Their job</T>}
          action={
            canChange ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Edit name and job`}
                onClick={() => setEditing(true)}
              >
                <PencilIcon />
              </Button>
            ) : null
          }
        >
          <p dir="auto" className="text-sm whitespace-pre-wrap text-foreground/85">
            {job}
          </p>
        </PanelSection>
        <OtherChats employee={employee} />
      </div>
      {editing ? (
        <EditJobDialog employee={employee} job={job} onClose={() => setEditing(false)} />
      ) : null}
    </div>
  );
}

function Today(props: {
  readonly employee: TeamMember;
  readonly chat: EnvironmentThreadShell;
  readonly nowMinute: string;
}) {
  const { standing, duties } = props.employee;
  const outline = useThreadOutline({
    environmentId: props.chat.environmentId,
    threadId: props.chat.id,
  });
  const startOfDay = new Date(`${props.nowMinute}:00.000Z`).setHours(0, 0, 0, 0);
  const done =
    (outline === null ? 0 : doneSince(outline.projection, startOfDay)) +
    (props.employee.board?.work.filter(
      ({ state, updatedAt }) => state === "done" && Date.parse(updatedAt) >= startOfDay,
    ).length ?? 0);
  const waiting = standing.kind === "approval" || standing.kind === "input" ? standing.count : 0;
  const stuck = Math.max(
    duties.filter(({ enabled, lastRunStatus }) => enabled && lastRunStatus === "failed").length,
    standing.kind === "stuck" || standing.kind === "limited" ? 1 : 0,
  );
  return (
    <p className="rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <T>
        Today: <Var>{done}</Var> done · <Var>{waiting}</Var> waiting for you · <Var>{stuck}</Var>{" "}
        stuck
      </T>
    </p>
  );
}

function WorkingState(props: {
  readonly employee: TeamMember;
  readonly contents: string;
  readonly loaded: boolean;
  readonly canChange: boolean;
}) {
  const { environmentId, projectId, id: employeeId, name } = props.employee;
  const gt = useGT();
  const writeState = useAtomCommand(teamEnvironment.writeState, { reportFailure: false });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const trimmed = props.contents.trim();

  const save = async (next: string) => {
    setBusy(true);
    const result = await writeState({
      environmentId,
      input: { projectId, employeeId, contents: next },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      reportTeamFailure(gt`Could not save ${{ name }}'s working state`, result);
      return false;
    }
    setEditing(false);
    return true;
  };

  return (
    <PanelSection
      title={<T context="active tasks an AI employee is working on">Working state</T>}
      action={
        props.canChange && !editing ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Edit ${{ name }}'s working state`}
            onClick={() => {
              setDraft(props.contents);
              setEditing(true);
            }}
          >
            <PencilIcon />
          </Button>
        ) : null
      }
    >
      {editing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void save(draft);
          }}
        >
          <Textarea
            autoFocus
            className="max-h-60 overflow-y-auto"
            rows={6}
            maxLength={20_000}
            aria-label={gt`Working state`}
            placeholder={gt`## In progress\n- ...`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setEditing(false);
            }}
          />
          <div className="flex items-center justify-end gap-1.5">
            {trimmed !== "" ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void save("")}
              >
                <T context="verb, empty the working state file">Clear</T>
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              <T context="verb">Cancel</T>
            </Button>
            <Button type="submit" size="xs" disabled={busy}>
              <T context="verb">Save</T>
            </Button>
          </div>
        </form>
      ) : trimmed === "" && props.loaded ? (
        <p className="text-sm text-muted-foreground">
          <T>Nothing in progress yet. They track active work here and clear items when done.</T>
        </p>
      ) : (
        <p dir="auto" className="text-sm whitespace-pre-wrap text-foreground/85">
          {trimmed}
        </p>
      )}
    </PanelSection>
  );
}

function Memory(props: {
  readonly employee: TeamMember;
  readonly memory: ReadonlyArray<string>;
  readonly loaded: boolean;
  readonly canChange: boolean;
}) {
  const { environmentId, projectId, id: employeeId, name } = props.employee;
  const gt = useGT();
  const update = useAtomCommand(teamEnvironment.update, { reportFailure: false });
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const change = async (what: Pick<TeamUpdateInput, "remember" | "forget">) => {
    setBusy(true);
    const result = await update({ environmentId, input: { projectId, employeeId, ...what } });
    setBusy(false);
    if (result._tag === "Failure") {
      reportTeamFailure(gt`Could not change what ${{ name }} remembers`, result);
      return false;
    }
    return true;
  };

  return (
    <PanelSection
      title={<T context="what an AI employee remembers">Memory</T>}
      action={
        props.canChange && !adding ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Tell ${{ name }} something to remember`}
            onClick={() => setAdding(true)}
          >
            <PlusIcon />
          </Button>
        ) : null
      }
    >
      {props.memory.length === 0 && props.loaded && !adding ? (
        <p className="text-sm text-muted-foreground">
          <T>
            Nothing yet. They write down what you teach them in the chat, and you can read and fix
            it here.
          </T>
        </p>
      ) : (
        <ul className="flex flex-col">
          {props.memory.map((line) => (
            <li key={line} className="group flex items-start gap-1 rounded-md py-1">
              <span dir="auto" className="min-w-0 flex-1 text-sm wrap-anywhere">
                {line}
              </span>
              {props.canChange ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={gt`Forget: ${{ line }}`}
                  onClick={() => void change({ forget: [line] })}
                >
                  <XIcon />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() === "" || busy) return;
            void change({ remember: [text.trim()] }).then((saved) => {
              if (!saved) return;
              setText("");
              setAdding(false);
            });
          }}
        >
          <Input
            autoFocus
            size="sm"
            maxLength={400}
            aria-label={gt`Something to remember`}
            placeholder={gt`Concrete subs get one extra day`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setAdding(false);
            }}
          />
          <Button type="submit" size="xs" disabled={text.trim() === "" || busy}>
            <T context="verb">Save</T>
          </Button>
        </form>
      ) : null}
    </PanelSection>
  );
}

/** Longer work gets a chat of its own. They are not in the thread list, so they are here. */
function OtherChats(props: { readonly employee: TeamMember }) {
  const { chat, errands, environmentId } = props.employee;
  const navigate = useNavigate();
  const nowMinute = useNowMinute();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const tasks = useQuietThreadShells().filter(
    ({ id, lineage, environmentId: machine, archivedAt }) =>
      machine === environmentId &&
      archivedAt === null &&
      id !== chat?.id &&
      lineage.rootThreadId === chat?.id,
  );
  const listed = new Map([...tasks, ...errands].map((thread) => [thread.id, thread]));
  const chats = [...listed.values()].toSorted((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
  if (chats.length === 0) return null;
  return (
    <PanelSection title={<T>Other chats</T>}>
      <ul className="-mx-2 flex flex-col">
        {chats.slice(0, OTHER_CHATS_SHOWN).map((thread) => (
          <li key={thread.id}>
            <button
              type="button"
              className="flex w-full min-w-0 cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId, threadId: thread.id },
                })
              }
            >
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {thread.title}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {formatDayAwareTimestamp(
                  thread.updatedAt,
                  timestampFormat,
                  Date.parse(`${nowMinute}:00.000Z`),
                  undefined,
                  m,
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </PanelSection>
  );
}
