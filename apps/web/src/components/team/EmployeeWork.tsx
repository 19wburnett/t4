import { type TeamMember, workItemMark } from "@t3tools/client-runtime/state/team";
import type { EmployeeWorkItem, EmployeeWorkState, TeamWorkChange } from "@t3tools/contracts/team";
import { msg, type Msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { teamEnvironment } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { Button } from "../ui/button";
import { LineForm } from "./LineForm";
import { PanelSection } from "./PanelSection";
import { reportTeamFailure } from "./reportTeamFailure";

const GROUPS: ReadonlyArray<readonly [EmployeeWorkState, string | Msg]> = [
  ["needs_owner", msg("Needs you")],
  ["now", msg({ context: "work to do right away" })`Now`],
  ["waiting", msg("Waiting for someone")],
  ["later", msg({ context: "work for another day" })`Later`],
  ["done", msg("Done lately")],
];
const DONE_SHOWN = 5;

/** What an employee has to do, and what came of it. They keep it, and the owner can step in. */
export function EmployeeWork(props: {
  readonly employee: TeamMember;
  readonly canChange: boolean;
}) {
  const { employee, canChange } = props;
  const { environmentId, projectId, id: employeeId, name, board } = employee;
  const gt = useGT();
  const m = useMessages();
  const update = useAtomCommand(teamEnvironment.update, { reportFailure: false });
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  if (board === null) return null;

  const change = async (work: TeamWorkChange) => {
    setBusy(true);
    const result = await update({ environmentId, input: { projectId, employeeId, work } });
    setBusy(false);
    if (result._tag === "Failure") {
      reportTeamFailure(gt`Could not change what ${{ name }} has to do`, result);
      return false;
    }
    return true;
  };

  return (
    <PanelSection
      title={<T context="what an AI employee has to do">Work</T>}
      action={
        canChange && !adding ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Give ${{ name }} something to do`}
            onClick={() => setAdding(true)}
          >
            <PlusIcon />
          </Button>
        ) : null
      }
    >
      {adding ? (
        <LineForm
          label={gt`Something to do`}
          placeholder={gt`Ask Oak Supply for a new price`}
          maxLength={200}
          busy={busy}
          onSubmit={(title) => change({ _tag: "add", title })}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {board.work.length === 0 && !adding ? (
        <p className="text-sm text-muted-foreground">
          <T>Nothing open. What they promise in the chat shows up here.</T>
        </p>
      ) : null}
      {GROUPS.map(([state, label]) => {
        const items = board.work.filter((item) => item.state === state);
        const shown = state === "done" ? items.slice(-DONE_SHOWN).toReversed() : items;
        return shown.length === 0 ? null : (
          <div key={state} className="flex flex-col gap-0.5">
            <h4 className="text-xs text-muted-foreground">{m(label)}</h4>
            <ul className="flex flex-col">
              {shown.map((item) => (
                <WorkRow
                  key={item.id}
                  item={item}
                  busy={busy}
                  canChange={canChange}
                  onChange={change}
                />
              ))}
            </ul>
          </div>
        );
      })}
    </PanelSection>
  );
}

function WorkRow(props: {
  readonly item: EmployeeWorkItem;
  readonly busy: boolean;
  readonly canChange: boolean;
  readonly onChange: (change: TeamWorkChange) => Promise<boolean>;
}) {
  const { item, busy, canChange, onChange } = props;
  const { id, title, note, state, dueAt } = item;
  const gt = useGT();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const mark = workItemMark(item, m);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <li className="flex items-start gap-1.5 py-1">
      {state === "done" ? (
        <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success-foreground" />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span dir="auto" className="text-sm wrap-anywhere">
          {title}
          {mark === null ? null : (
            <span className="text-xs text-muted-foreground">
              {" · "}
              {mark}
            </span>
          )}
        </span>
        {note === null ? null : (
          <span
            dir="auto"
            className={
              state === "needs_owner"
                ? "text-sm wrap-anywhere whitespace-pre-wrap text-warning-foreground"
                : "line-clamp-2 text-xs wrap-anywhere text-muted-foreground"
            }
          >
            {note}
          </span>
        )}
        {dueAt === null ? null : (
          <span className="text-xs text-muted-foreground">
            {gt`Back on it ${{
              time: formatUpcomingTimestamp(
                dueAt,
                timestampFormat,
                Date.parse(`${nowMinute}:00.000Z`),
                undefined,
                m,
              ),
            }}`}
          </span>
        )}
        {state === "needs_owner" && canChange ? (
          <LineForm
            label={gt`Your answer`}
            placeholder={gt`Your answer`}
            maxLength={900}
            busy={busy}
            onSubmit={(answer) => onChange({ _tag: "answer", id, note: answer })}
          />
        ) : null}
      </div>
      {canChange && state !== "done" ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={busy}
          aria-label={gt`Take off the list: ${{ title }}`}
          onClick={() => void onChange({ _tag: "drop", id })}
        >
          <XIcon />
        </Button>
      ) : null}
    </li>
  );
}
