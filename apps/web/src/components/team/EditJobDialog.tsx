import type { TeamMember } from "@t3tools/client-runtime/state/team";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { teamEnvironment } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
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
import { reportTeamFailure } from "./reportTeamFailure";

export function EditJobDialog(props: {
  readonly employee: TeamMember;
  readonly job: string;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId, id: employeeId } = props.employee;
  const id = useId();
  const gt = useGT();
  const update = useAtomCommand(teamEnvironment.update, { reportFailure: false });
  const [opened] = useState({
    name: props.employee.name,
    role: props.employee.role,
    job: props.job,
    manager: props.employee.manager,
  });
  const [name, setName] = useState(opened.name);
  const [role, setRole] = useState(opened.role);
  const [job, setJob] = useState(opened.job);
  const [manager, setManager] = useState(opened.manager);
  const [saving, setSaving] = useState(false);
  const isComplete = name.trim() !== "" && role.trim() !== "" && job.trim() !== "";

  const submit = async () => {
    if (!isComplete || saving) return;
    setSaving(true);
    const result = await update({
      environmentId,
      input: {
        projectId,
        employeeId,
        // Only what was changed here, so a job edited elsewhere meanwhile is not put back.
        ...(name.trim() === opened.name ? {} : { name: name.trim() }),
        ...(role.trim() === opened.role ? {} : { role: role.trim() }),
        ...(job.trim() === opened.job ? {} : { job: job.trim() }),
        ...(manager === opened.manager ? {} : { manager }),
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      reportTeamFailure(gt`Could not save the changes`, result);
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
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>
              Edit <Var>{props.employee.name}</Var>
            </T>
          </DialogTitle>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogPanel>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-name`}>
                  <T>Name</T>
                </Label>
                <Input
                  id={`${id}-name`}
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-role`}>
                  <T context="what an AI employee does">Role</T>
                </Label>
                <Input
                  id={`${id}-role`}
                  maxLength={80}
                  value={role}
                  onChange={(event) => setRole(event.target.value)}
                />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-job`}>
                <T>Their job</T>
              </Label>
              <Textarea
                id={`${id}-job`}
                className="max-h-96 overflow-y-auto"
                rows={10}
                maxLength={20_000}
                value={job}
                onChange={(event) => setJob(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                <T>It counts from their next message on. What they remember stays.</T>
              </p>
            </div>
            <Label className="cursor-pointer">
              <Checkbox
                checked={manager}
                onCheckedChange={(checked) => setManager(checked === true)}
              />
              <T>Manages teammates (orchestrates and reviews their work)</T>
            </Label>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" size="sm" variant="outline" />}>
              <T context="verb">Cancel</T>
            </DialogClose>
            <Button type="submit" size="sm" disabled={!isComplete || saving}>
              {saving ? <Spinner /> : null}
              <T context="verb">Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
