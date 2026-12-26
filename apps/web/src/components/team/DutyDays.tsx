import { T, useLocale } from "gt-react";

import { weekdayShortLabel } from "../settings/scheduledTasksSettings.logic";

/** The days a duty runs on. None listed means all of them. */
export function DutyDays(props: { readonly weekdays: ReadonlyArray<number> | undefined }) {
  const locale = useLocale();
  const days = [...new Set(props.weekdays ?? [])].toSorted((left, right) => left - right);
  if (days.length === 0 || days.length === 7) return <T>Every day</T>;
  if (days.length === 5 && days.every((day) => day >= 1 && day <= 5)) return <T>Weekdays</T>;
  return days.map((day) => weekdayShortLabel(day, locale)).join(", ");
}
