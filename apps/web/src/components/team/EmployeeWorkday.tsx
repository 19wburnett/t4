import type { TeamMember } from "@t3tools/client-runtime/state/team";
import type { EmployeeWorkday as Workday, TeamUpdateInput } from "@t3tools/contracts/team";
import { msg, T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { teamEnvironment } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { PanelSection } from "./PanelSection";
import { reportTeamFailure } from "./reportTeamFailure";

const ROUNDS = [0, 4, 8, 16, 32, 64];
const EMAILS = [0, 5, 10, 15, 30, 50];
const HOURS = {
  workdays: msg("Workdays, 7 to 7"),
  always: msg("Around the clock"),
} as const;

/** What T4 allows an employee to start without anyone asking. */
export function EmployeeWorkday(props: {
  readonly employee: TeamMember;
  readonly canChange: boolean;
}) {
  const { environmentId, projectId, id: employeeId, name, board, lead } = props.employee;
  const gt = useGT();
  const m = useMessages();
  const update = useAtomCommand(teamEnvironment.update, { reportFailure: false });
  if (board === null || !props.canChange) return null;
  const { workday, roundsToday } = board;

  const save = async (what: Pick<TeamUpdateInput, "workday" | "lead">) => {
    const result = await update({ environmentId, input: { projectId, employeeId, ...what } });
    if (result._tag === "Failure") {
      reportTeamFailure(gt`Could not change how ${{ name }} works`, result);
    }
  };
  const change = (next: Partial<Workday>) => void save({ workday: { ...workday, ...next } });

  return (
    <PanelSection
      title={<T context="what an AI employee does without being asked">On their own</T>}
    >
      <div className="flex flex-col gap-1.5">
        <Row label={<T>Rounds of work a day</T>} hint={gt`${{ count: roundsToday }} today`}>
          <NumberSelect
            label={gt`Rounds of work a day`}
            options={ROUNDS}
            value={workday.roundsPerDay}
            onChange={(roundsPerDay) => change({ roundsPerDay })}
          />
        </Row>
        <Row label={<T>New people they email a day</T>}>
          <NumberSelect
            label={gt`New people they email a day`}
            options={EMAILS}
            value={workday.newEmailsPerDay}
            onChange={(newEmailsPerDay) => change({ newEmailsPerDay })}
          />
        </Row>
        <Row label={<T context="working hours">When</T>}>
          <Select
            value={workday.hours}
            onValueChange={(hours) => {
              if (hours !== null) change({ hours });
            }}
          >
            <SelectTrigger size="compact" aria-label={gt`When they work on their own`}>
              <SelectValue>{m(HOURS[workday.hours])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="workdays">{m(HOURS.workdays)}</SelectItem>
              <SelectItem value="always">{m(HOURS.always)}</SelectItem>
            </SelectPopup>
          </Select>
        </Row>
        <MailSearch
          key={workday.mailSearch}
          value={workday.mailSearch ?? ""}
          onSave={(mailSearch) => change({ mailSearch: mailSearch === "" ? null : mailSearch })}
        />
        <label className="flex items-center justify-between gap-2 text-sm">
          <T>Runs the team</T>
          <Switch
            checked={lead}
            aria-label={gt`${{ name }} runs the team`}
            onCheckedChange={(checked) => void save({ lead: checked })}
          />
        </label>
      </div>
    </PanelSection>
  );
}

function Row(props: {
  readonly label: ReactNode;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="min-w-0 flex-1 text-sm">
        {props.label}
        {props.hint === undefined ? null : (
          <span className="block text-xs text-muted-foreground">{props.hint}</span>
        )}
      </span>
      <div className="w-44 shrink-0">{props.children}</div>
    </div>
  );
}

function NumberSelect(props: {
  readonly label: string;
  readonly options: ReadonlyArray<number>;
  readonly value: number;
  readonly onChange: (value: number) => void;
}) {
  const options = [...new Set([...props.options, props.value])].sort((a, b) => a - b);
  return (
    <Select
      value={String(props.value)}
      onValueChange={(value) => {
        if (value !== null) props.onChange(Number(value));
      }}
    >
      <SelectTrigger size="compact" aria-label={props.label}>
        <SelectValue>{props.value}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {options.map((option) => (
          <SelectItem key={option} value={String(option)}>
            {option}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function MailSearch(props: { readonly value: string; readonly onSave: (value: string) => void }) {
  const gt = useGT();
  const [text, setText] = useState(props.value);
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave(text.trim());
      }}
    >
      <span className="text-sm">
        <T>New mail they handle</T>
      </span>
      <div className="flex items-center gap-2">
        <Input
          size="sm"
          dir="ltr"
          maxLength={300}
          aria-label={gt`Gmail search for new mail they handle`}
          // oxlint-disable-next-line t3code/no-untranslated-copy -- a Gmail search, which has its own words
          placeholder="subject:(bid OR quote)"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        {text.trim() === props.value ? null : (
          <Button type="submit" size="xs">
            <T context="verb">Save</T>
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        <T>A Gmail search. Answers to emails they sent reach them anyway.</T>
      </p>
    </form>
  );
}
