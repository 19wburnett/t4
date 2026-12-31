import {
  COUNTED_BY_T4,
  type KpiDraft,
  newKpiDraft,
  toggleKpiFocus,
  toggleKpiSource,
} from "@t3tools/client-runtime/state/team";
import { msg, T, useGT, useMessages } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

const MAX_KPIS = 6;
const BETTER = { higher: msg("At least"), lower: msg("At most") } as const;
const PER = { day: msg("a day"), week: msg("a week"), month: msg("a month") } as const;

export function KpiFields(props: {
  readonly drafts: ReadonlyArray<KpiDraft>;
  readonly onChange: (drafts: ReadonlyArray<KpiDraft>) => void;
}) {
  const { drafts, onChange } = props;
  const gt = useGT();
  const m = useMessages();
  const change = (key: number, next: Partial<KpiDraft>) =>
    onChange(drafts.map((draft) => (draft.key === key ? { ...draft, ...next } : draft)));
  return (
    <div className="flex flex-col gap-2">
      {drafts.length === 0 ? null : (
        <ul className="flex flex-col divide-y divide-border/60 rounded-lg border border-border">
          {drafts.map((draft) => {
            const { key, kpi, name, target } = draft;
            const better = kpi.better ?? "higher";
            return (
              <li key={key} className="flex flex-col gap-2 p-3">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      size="sm"
                      maxLength={80}
                      aria-label={gt`What to count`}
                      placeholder={gt`Calls booked`}
                      value={name}
                      onChange={(event) => change(key, { name: event.target.value })}
                    />
                  </div>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Remove ${{ name: name || "–" }}`}
                    onClick={() => onChange(drafts.filter((other) => other.key !== key))}
                  >
                    <XIcon />
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-36">
                    <Select
                      value={better}
                      onValueChange={(value) => {
                        if (value !== null) change(key, { kpi: { ...kpi, better: value } });
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`At least or at most`}>
                        <SelectValue>{m(BETTER[better])}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="higher">{m(BETTER.higher)}</SelectItem>
                        <SelectItem value="lower">{m(BETTER.lower)}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                  <div className="w-24">
                    <Input
                      size="sm"
                      maxLength={24}
                      aria-label={gt`Number to reach`}
                      placeholder="10"
                      value={target}
                      onChange={(event) => change(key, { target: event.target.value })}
                    />
                  </div>
                  <div className="w-36">
                    <Select
                      value={kpi.per}
                      onValueChange={(per) => {
                        if (per !== null) change(key, { kpi: { ...kpi, per } });
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`How often it starts over`}>
                        <SelectValue>{m(PER[kpi.per])}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="day">{m(PER.day)}</SelectItem>
                        <SelectItem value="week">{m(PER.week)}</SelectItem>
                        <SelectItem value="month">{m(PER.month)}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <T>The whole team works towards this</T>
                  <Switch
                    checked={kpi.focus === true}
                    onCheckedChange={() => onChange(toggleKpiFocus(drafts, key))}
                  />
                </label>
                {COUNTED_BY_T4.map(({ source, label }) => (
                  <label key={source} className="flex items-center justify-between gap-3 text-sm">
                    {m(label)}
                    <Switch
                      checked={kpi.source === source}
                      onCheckedChange={() => change(key, { kpi: toggleKpiSource(kpi, source) })}
                    />
                  </label>
                ))}
              </li>
            );
          })}
        </ul>
      )}
      {drafts.length >= MAX_KPIS ? null : (
        <div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onChange([...drafts, newKpiDraft()])}
          >
            <PlusIcon aria-hidden />
            <T>Add a number</T>
          </Button>
        </div>
      )}
    </div>
  );
}
