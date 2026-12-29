import type { TeamMember } from "@t3tools/client-runtime/state/team";
import { CompanyBrainRecordId } from "@t3tools/contracts/companyBrain";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { reportTeamFailure } from "./reportTeamFailure";
import { useTeam } from "./useTeam";

const NO_MANAGER = "__none__";

export function EditJobDialog(props: {
  readonly employee: TeamMember;
  readonly job: string;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId, id: employeeId } = props.employee;
  const id = useId();
  const gt = useGT();
  const update = useAtomCommand(teamEnvironment.update, { reportFailure: false });
  const teammates = useTeam([[{ environmentId, projectId }]]).filter(
    (candidate) => candidate.id !== employeeId,
  );
  const [opened] = useState({
    name: props.employee.name,
    role: props.employee.role,
    job: props.job,
    manager: props.employee.manager,
    reportsTo: props.employee.reportsTo,
  });
  const [name, setName] = useState(opened.name);
  const [role, setRole] = useState(opened.role);
  const [job, setJob] = useState(opened.job);
  const [manager, setManager] = useState(opened.manager);
  const [reportsTo, setReportsTo] = useState<CompanyBrainRecordId | null>(opened.reportsTo);
  const [saving, setSaving] = useState(false);
  const isComplete = name.trim() !== "" && role.trim() !== "" && job.trim() !== "";
  const selectedManager =
    reportsTo === null ? null : (teammates.find((candidate) => candidate.id === reportsTo) ?? null);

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
        ...(reportsTo === opened.reportsTo ? {} : { reportsTo }),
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
            {teammates.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <Label>
                  <T>Reports to</T>
                </Label>
                <Select
                  value={reportsTo ?? NO_MANAGER}
                  onValueChange={(value) => {
                    if (value === null || value === NO_MANAGER) setReportsTo(null);
                    else setReportsTo(CompanyBrainRecordId.make(value));
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Reports to`}>
                    <SelectValue>
                      {selectedManager === null
                        ? gt`Top level (none)`
                        : `${selectedManager.name} · ${selectedManager.role}`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={NO_MANAGER}>
                      <T>Top level (none)</T>
                    </SelectItem>
                    {teammates.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidate.name} · {candidate.role}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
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
