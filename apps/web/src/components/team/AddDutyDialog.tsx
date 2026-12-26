import type { TeamMember } from "@t3tools/client-runtime/state/team";
import { T, useGT, useLocale, Var } from "gt-react";
import { useId, useState } from "react";

import { teamEnvironment } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { weekdayShortLabel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { reportTeamFailure } from "./reportTeamFailure";

const WEEK = [1, 2, 3, 4, 5, 6, 0];

export function AddDutyDialog(props: {
  readonly employee: TeamMember;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId, id: employeeId, name } = props.employee;
  const id = useId();
  const gt = useGT();
  const locale = useLocale();
  const addDuty = useAtomCommand(teamEnvironment.addDuty, { reportFailure: false });
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [timeOfDay, setTimeOfDay] = useState("09:00");
  const [weekdays, setWeekdays] = useState<ReadonlyArray<number>>([1, 2, 3, 4, 5]);
  const [saving, setSaving] = useState(false);
  const isComplete = title.trim() !== "" && prompt.trim() !== "" && weekdays.length > 0;

  const submit = async () => {
    if (!isComplete || saving) return;
    setSaving(true);
    const result = await addDuty({
      environmentId,
      input: {
        projectId,
        employeeId,
        duty: {
          title: title.trim(),
          prompt: prompt.trim(),
          timeOfDay,
          ...(weekdays.length === WEEK.length ? {} : { weekdays }),
        },
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      reportTeamFailure(gt`Could not add the duty`, result);
      return;
    }
    props.onClose();
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>
              A duty for <Var>{name}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>They start it by themselves and tell you in the chat what came of it.</T>
          </DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogPanel>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-title`}>
                <T context="of a duty">Title</T>
              </Label>
              <Input
                id={`${id}-title`}
                autoFocus
                maxLength={80}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-prompt`}>
                <T>What to do each time</T>
              </Label>
              <Textarea
                id={`${id}-prompt`}
                rows={4}
                maxLength={8_000}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">
                <T context="when a duty starts">When</T>
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-32 shrink-0">
                  <Input
                    nativeInput
                    size="sm"
                    type="time"
                    aria-label={gt({ context: "time of day" })`Time`}
                    value={timeOfDay}
                    onChange={(event) => {
                      if (event.target.value !== "") setTimeOfDay(event.target.value);
                    }}
                  />
                </div>
                <ToggleGroup
                  multiple
                  aria-label={gt`Days`}
                  value={weekdays.map(String)}
                  onValueChange={(next) => setWeekdays(next.map(Number))}
                >
                  {WEEK.map((day) => (
                    <Toggle key={day} value={String(day)}>
                      {weekdayShortLabel(day, locale)}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" size="sm" variant="outline" />}>
              <T context="verb">Cancel</T>
            </DialogClose>
            <Button type="submit" size="sm" disabled={!isComplete || saving}>
              {saving ? <Spinner /> : null}
              <T context="verb">Add</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
