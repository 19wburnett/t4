import { useAtomValue } from "@effect/atom-react";
import {
  PERFORMANCE,
  performanceFields,
  editablePerformanceFields,
  financialSources,
  performanceDraft,
  performanceMetrics,
  performanceEdit,
  monthlyPerformance,
  performanceChart,
  performanceTrend,
  type PerformanceMonth,
} from "@t3tools/client-runtime/state/team";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { PencilIcon, PlusIcon, TrendingUpIcon } from "lucide-react";
import { useState } from "react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { companyBrainEnvironment } from "~/state/companyBrain";
import type { TeamPlace } from "~/state/team";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { reportTeamFailure } from "./reportTeamFailure";

export function CeoDashboard({ environmentId, projectId }: TeamPlace) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const records = useAtomValue(
    companyBrainEnvironment.records({
      environmentId,
      input: { projectId, collection: PERFORMANCE },
    }),
  );
  const months = monthlyPerformance(AsyncResult.getOrElse(records, () => null)?.records ?? []);
  const canEdit = useAtomValue(companyBrainEnvironment.saveRecord.permissionAtom(environmentId));
  const [selected, setSelected] = useState<string | null>(null);
  const row = months.find((month) => month.month === selected) ?? months.at(-1);
  const [editing, setEditing] = useState<"new" | PerformanceMonth | null>(null);
  const metrics = performanceMetrics(row, locale, m);
  const chart = performanceChart(months);
  const sources = financialSources(row, locale, m);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto flex w-full items-center gap-2 text-sm font-medium @md:w-auto">
          <TrendingUpIcon aria-hidden className="size-4 text-success" />
          <T>Company performance</T>
        </h2>
        {row ? (
          <select
            aria-label={gt`Month`}
            className="rounded-md border border-border bg-background px-2 py-1 text-sm"
            value={row.month}
            onChange={(event) => setSelected(event.target.value)}
          >
            {months.toReversed().map((item) => (
              <option key={item.month} value={item.month}>
                {item.month}
              </option>
            ))}
          </select>
        ) : null}
        {canEdit && row ? (
          <Button size="xs" variant="outline" onClick={() => setEditing(row)}>
            <PencilIcon aria-hidden />
            <T>Edit</T>
          </Button>
        ) : null}
        {canEdit ? (
          <Button size="xs" onClick={() => setEditing("new")}>
            <PlusIcon aria-hidden />
            <T>Add month</T>
          </Button>
        ) : null}
      </div>
      {sources ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>Financial sources</T> · {sources.basis}
          </span>
          <span>{sources.time}</span>
          {sources.failed ? (
            <span className="text-warning-foreground">{sources.failed}</span>
          ) : null}
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3 @xl:grid-cols-3">
        {metrics.map(({ label, value, key }) => {
          const trend = performanceTrend(months, row, key, locale);
          return (
            <div
              key={key}
              className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border/60 bg-card p-4"
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    key === "costs"
                      ? "bg-warning"
                      : key === "revenue"
                        ? "bg-info"
                        : key === "quality" || key === "costPerOutcome"
                          ? "bg-update"
                          : "bg-success",
                  )}
                />
                {label}
              </div>
              <strong
                className={cn(
                  "text-xl font-semibold tracking-tight wrap-anywhere tabular-nums @2xl:text-3xl",
                  row &&
                    (key === "profit" || key === "margin") &&
                    row.profit !== null &&
                    row.profit < 0 &&
                    "text-error-foreground",
                )}
              >
                {value}
              </strong>
              {trend && (trend.change || trend.line) ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                  <span>
                    {trend.change ? (
                      <>
                        {trend.change} <T>vs last month</T>
                      </>
                    ) : null}
                  </span>
                  {trend.line ? (
                    <svg
                      aria-hidden
                      viewBox="0 0 100 32"
                      className={cn(
                        "h-8 w-24",
                        key === "costs"
                          ? "text-warning"
                          : key === "revenue"
                            ? "text-info"
                            : key === "quality" || key === "costPerOutcome"
                              ? "text-update"
                              : "text-success",
                      )}
                    >
                      <path
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d={trend.line}
                      />
                    </svg>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {sources && (sources.lines.length > 0 || sources.expenses.length > 0) ? (
        <section className="grid gap-5 rounded-xl border border-border/60 bg-card p-4 @xl:grid-cols-2">
          {sources.expenses.length ? (
            <div className="flex flex-col gap-3">
              {sources.expenses.map(({ name, value, percent }) => (
                <div key={name} className="flex flex-col gap-1">
                  <div className="flex justify-between gap-2 text-sm">
                    <span>{name}</span>
                    <span className="font-medium tabular-nums">{value}</span>
                  </div>
                  <div className="h-1 rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-warning"
                      style={{ width: percent + "%" }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {sources.lines.length ? (
            <div className="grid grid-cols-2 gap-3">
              {sources.lines.map(({ name, value }) => (
                <div key={name} className="rounded-lg bg-muted/50 p-3">
                  <div className="text-xs text-muted-foreground">{name}</div>
                  <div className="mt-1 font-semibold wrap-anywhere tabular-nums">{value}</div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      <section className="rounded-xl border border-border/60 bg-card p-5">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <h3 className="mr-auto text-sm font-medium">
            <T>Monthly performance</T>
          </h3>
          <div className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-info" />
            <T>Revenue</T>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-warning" />
            <T>Costs</T>
          </div>
        </div>
        {chart.length ? (
          <div className="mt-5 flex gap-1 @xl:gap-2">
            {chart.map(({ row: item, revenue, costs }) => (
              <button
                key={item.month}
                type="button"
                aria-pressed={item === row}
                aria-label={`${item.month} · ${performanceMetrics(item, locale, m)
                  .slice(0, 2)
                  .map((metric) => metric.label + " " + metric.value)
                  .join(" · ")}`}
                onClick={() => setSelected(item.month)}
                className="group flex min-w-0 flex-1 cursor-pointer flex-col items-center rounded-md pt-2 pb-1.5 text-xs text-muted-foreground hover:bg-muted aria-pressed:bg-muted/60 aria-pressed:text-foreground"
              >
                <span className="flex h-44 w-full items-end justify-center gap-0.5 @xl:gap-1 border-b border-border">
                  <span
                    className="w-1/4 max-w-14 rounded-t-sm bg-info"
                    style={{ height: revenue + "%" }}
                  />
                  <span
                    className="w-1/4 max-w-14 rounded-t-sm bg-warning"
                    style={{ height: costs + "%" }}
                  />
                </span>
                <span aria-hidden className="mt-2 tabular-nums @4xl:hidden">
                  {item.month.slice(5)}
                </span>
                <span className="mt-2 hidden tabular-nums @4xl:block">{item.month}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex h-44 items-center justify-center text-sm text-muted-foreground">
            <T>No monthly figures yet</T>
          </div>
        )}
      </section>
      {editing ? (
        <MonthDialog
          place={{ environmentId, projectId }}
          months={months}
          edit={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSave={(month) => {
            setSelected(month);
            setEditing(null);
          }}
        />
      ) : null}
    </>
  );
}

function MonthDialog({
  place,
  months,
  edit,
  onClose,
  onSave,
}: {
  place: TeamPlace;
  months: readonly PerformanceMonth[];
  edit: PerformanceMonth | undefined;
  onClose: () => void;
  onSave: (month: string) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const now = useNowMinute();
  const [draft, setDraft] = useState(() =>
    performanceDraft(edit?.month ?? now.slice(0, 7), edit?.record),
  );
  const [busy, setBusy] = useState(false);
  const save = useAtomCommand(companyBrainEnvironment.saveRecord, { reportFailure: false });
  const { error, input } = performanceEdit(draft, months, edit, m);
  const submit = async () => {
    if (!input || busy) return;
    setBusy(true);
    const result = await save({
      environmentId: place.environmentId,
      input: { projectId: place.projectId, ...input },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      reportTeamFailure(gt`Could not save the changes`, result);
      return;
    }
    onSave(input.set.month);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Monthly performance</T>
          </DialogTitle>
          <DialogDescription>
            <T>Saved in shared company records. Outcomes and review counts are optional.</T>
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
            <div className="grid grid-cols-2 gap-3">
              {editablePerformanceFields(edit).map((key) => (
                <Label key={key} className="flex flex-col items-start">
                  {m(performanceFields[key])}
                  <Input
                    type={key === "month" ? "month" : "text"}
                    inputMode={key === "month" ? "text" : "decimal"}
                    value={draft[key]}
                    onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  />
                </Label>
              ))}
            </div>
            {error ? <p className="mt-3 text-xs text-muted-foreground">{error}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" size="sm" />}>
              <T context="verb">Cancel</T>
            </DialogClose>
            <Button type="submit" size="sm" disabled={!input || busy}>
              <T context="verb">Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
