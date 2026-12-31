import {
  isKpiMet,
  kpiSourceText,
  kpiStandingText,
  type KpiDraft,
  kpiDraftsOf,
  kpisOf,
  type TeamMember,
} from "@t3tools/client-runtime/state/team";
import type { EmployeeKpi, EmployeeKpiStanding } from "@t3tools/contracts/team";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { PencilIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { teamEnvironment } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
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
import { Spinner } from "../ui/spinner";
import { EmployeeFace } from "./EmployeeFace";
import { KpiFields } from "./KpiFields";
import { PanelSection } from "./PanelSection";
import { reportTeamFailure } from "./reportTeamFailure";

/** One number: how far it is, and what was reported last. */
export function NumberRow({
  kpi,
  compact = false,
}: {
  readonly kpi: EmployeeKpiStanding;
  readonly compact?: boolean;
}) {
  const m = useMessages();
  const locale = useLocale();
  const met = isKpiMet(kpi);
  const source = kpiSourceText(kpi, m);
  const { value, target, better } = kpi;
  const filled =
    value === null
      ? 0
      : better === "lower"
        ? value <= target
          ? 1
          : target / value
        : target === 0
          ? 1
          : Math.max(0, Math.min(1, value / target));
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
        <span dir="auto" className="min-w-0 wrap-anywhere">
          {kpi.name}
          {kpi.focus ? (
            <span className="text-xs text-muted-foreground">
              {" · "}
              <T>Team focus</T>
            </span>
          ) : null}
          {source === null ? null : (
            <span className="text-xs text-muted-foreground">
              {" · "}
              {source}
            </span>
          )}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {kpiStandingText(kpi, locale, m)}
        </span>
      </div>
      <div aria-hidden className="h-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", met ? "bg-success" : "bg-info")}
          style={{ width: `${filled * 100}%` }}
        />
      </div>
      {compact || kpi.note === null ? null : (
        <p dir="auto" className="line-clamp-2 text-xs text-muted-foreground">
          {kpi.note}
        </p>
      )}
    </li>
  );
}

/** What an employee is measured by. The owner sets it, and they report what counts. */
export function EmployeeNumbers(props: {
  readonly employee: TeamMember;
  readonly canChange: boolean;
}) {
  const { employee, canChange } = props;
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  if (employee.board === null) return null;
  const { kpis } = employee.board;
  return (
    <PanelSection
      title={<T context="the numbers an AI employee is measured by">Numbers</T>}
      action={
        canChange ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Change what ${{ name: employee.name }} is measured by`}
            onClick={() => setEditing(true)}
          >
            <PencilIcon />
          </Button>
        ) : null
      }
    >
      {kpis.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>None yet. With a number to reach, they look for work themselves.</T>
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {kpis.map((kpi) => (
            <NumberRow key={kpi.name} kpi={kpi} />
          ))}
        </ul>
      )}
      {editing ? (
        <EditNumbersDialog employee={employee} kpis={kpis} onClose={() => setEditing(false)} />
      ) : null}
    </PanelSection>
  );
}

export function EditNumbersDialog(props: {
  readonly employee: TeamMember;
  readonly kpis: ReadonlyArray<EmployeeKpi>;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId, id: employeeId, name } = props.employee;
  const gt = useGT();
  const update = useAtomCommand(teamEnvironment.update, { reportFailure: false });
  const [drafts, setDrafts] = useState<ReadonlyArray<KpiDraft>>(() => kpiDraftsOf(props.kpis));
  const [saving, setSaving] = useState(false);
  const kpis = kpisOf(drafts);

  const submit = async () => {
    if (kpis === null || saving) return;
    setSaving(true);
    const result = await update({ environmentId, input: { projectId, employeeId, kpis } });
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
          <DialogTitle>{gt`What ${{ name }} is measured by`}</DialogTitle>
          <DialogDescription>
            <T>
              Two or three results, such as calls booked. An activity like emails sent goes up
              without helping you.
            </T>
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
            <KpiFields drafts={drafts} onChange={setDrafts} />
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" size="sm" variant="outline" />}>
              <T context="verb">Cancel</T>
            </DialogClose>
            <Button type="submit" size="sm" disabled={kpis === null || saving}>
              {saving ? <Spinner /> : null}
              <T context="verb">Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** For whoever leads the team: how everyone else stands. */
export function TeamNumbers({ team }: { readonly team: ReadonlyArray<TeamMember> }) {
  if (team.length === 0) return null;
  return (
    <PanelSection title={<T context="a company's AI employees">Team</T>}>
      <ul className="flex flex-col gap-4">
        {team.map(({ id, name, role, board }) => (
          <li key={id} className="flex items-start gap-2.5">
            <EmployeeFace employeeId={id} className="size-7" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <p dir="auto" className="truncate text-sm font-medium">
                {name} <span className="font-normal text-muted-foreground">{role}</span>
              </p>
              {board === null || board.kpis.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No numbers yet</T>
                </p>
              ) : (
                <ul className="flex flex-col gap-2.5">
                  {board.kpis.map((kpi) => (
                    <NumberRow key={kpi.name} kpi={kpi} />
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ul>
    </PanelSection>
  );
}
