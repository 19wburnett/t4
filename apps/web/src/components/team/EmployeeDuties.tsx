import { useAtomValue } from "@effect/atom-react";
import type { TeamMember } from "@t3tools/client-runtime/state/team";
import { reportedScheduledRunStatus, type ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { PlayIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { AddDutyDialog } from "./AddDutyDialog";
import { PanelSection } from "./PanelSection";
import { reportTeamFailure } from "./reportTeamFailure";

/** What an employee starts by themselves, how it went last time, and when it is due again. */
export function EmployeeDuties(props: {
  readonly employee: TeamMember;
  readonly canChange: boolean;
}) {
  const { employee, canChange } = props;
  const gt = useGT();
  const [adding, setAdding] = useState(false);
  return (
    <PanelSection
      title={<T context="work an AI employee starts by themselves">Duties</T>}
      action={
        canChange && employee.chat !== null ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Give ${{ name: employee.name }} a duty`}
            onClick={() => setAdding(true)}
          >
            <PlusIcon />
          </Button>
        ) : null
      }
    >
      {employee.duties.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>None. Work they start at a set time shows up here.</T>
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {employee.duties.map((duty) => (
            <DutyRow key={duty.id} employee={employee} duty={duty} canChange={canChange} />
          ))}
        </ul>
      )}
      {adding ? <AddDutyDialog employee={employee} onClose={() => setAdding(false)} /> : null}
    </PanelSection>
  );
}

function DutyRow(props: {
  readonly employee: TeamMember;
  readonly duty: ScheduledTask;
  readonly canChange: boolean;
}) {
  const { employee, duty, canChange } = props;
  const { environmentId } = employee;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const timeZone = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  ).data?.timeZone;
  const canOperate = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(environmentId),
  );
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, { reportFailure: false });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const status = reportedScheduledRunStatus(duty);
  const isBusy = busy || status === "running" || status === "queued";

  const start = async () => {
    setBusy(true);
    const result = await run({ environmentId, input: { id: duty.id } });
    setBusy(false);
    if (result._tag === "Failure")
      reportTeamFailure(gt`Could not start ${{ duty: duty.title }}`, result);
  };
  const toggle = async () => {
    setBusy(true);
    const result = await setEnabled({
      environmentId,
      input: { id: duty.id, enabled: !duty.enabled },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      reportTeamFailure(gt`Could not change ${{ duty: duty.title }}`, result);
    }
  };

  return (
    <li className="flex items-center gap-2 rounded-md py-1">
      <button
        type="button"
        aria-label={gt`Edit ${{ title: duty.title }}`}
        className="flex min-w-0 flex-1 cursor-pointer flex-col rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() =>
          void navigate({
            to: "/settings/scheduled-tasks",
            search: { environmentId, taskId: duty.id },
          })
        }
      >
        <span dir="auto" className="truncate text-sm">
          {duty.title}
        </span>
        <span className="text-xs text-muted-foreground">
          {scheduleLabel(duty.schedule, timestampFormat, timeZone, duty.nextRunAt, m)}
          {duty.createdBy === "agent" ? (
            <>
              {" · "}
              <T>
                set by <Var>{employee.name}</Var>
              </T>
            </>
          ) : null}
          {status === "running" ? (
            <>
              {" · "}
              <T>doing it now</T>
            </>
          ) : duty.enabled && duty.nextRunAt !== null ? (
            <>
              {" · "}
              <T>
                next <ScheduledRelativeLabel value={duty.nextRunAt} />
              </T>
            </>
          ) : null}
        </span>
        {duty.enabled && status === "failed" ? (
          <span className="text-xs text-destructive-foreground wrap-anywhere">
            {duty.lastRunError ?? <T>Not done last time</T>}
          </span>
        ) : null}
      </button>
      {canChange ? (
        <>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Run ${{ title: duty.title }} now`}
            disabled={isBusy || !canOperate}
            onClick={() => void start()}
          >
            <PlayIcon />
          </Button>
          <Switch
            checked={duty.enabled}
            // While they are paused, starting them again turns on what was on before.
            disabled={busy || !canOperate || employee.paused}
            aria-label={gt`Enable ${{ title: duty.title }}`}
            onCheckedChange={() => void toggle()}
          />
        </>
      ) : null}
    </li>
  );
}
