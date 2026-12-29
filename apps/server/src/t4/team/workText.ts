import type { EmployeeBoard, EmployeeKpiStanding, EmployeeWorkItem } from "@t3tools/contracts/team";
import { withUnit } from "@t3tools/shared/companyTeam";

/** Quoted text stays on its line, so nothing in it reads as another part of a note. */
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export const isMet = ({ value, target, better }: EmployeeKpiStanding) =>
  value !== null && (better === "lower" ? value <= target : value >= target);

const PERIODS = { day: "today", week: "this week", month: "this month" } as const;

const kpiLine = (kpi: EmployeeKpiStanding) => {
  const { name, target, per, unit = "", better, counts, value, note, how } = kpi;
  const wanted = `${better === "lower" ? "at most " : ""}${withUnit(target, unit)}`;
  return [
    `- ${name}${counts === "latest" ? ` (a reading${unit === "" ? "" : ` in ${unit}`}: report where it stands)` : " (adds up: report what is new)"}: ${value === null ? "nothing reported" : withUnit(Math.round(value * 100) / 100, unit)} of ${wanted} ${PERIODS[per]}${isMet(kpi) ? " (reached)" : ""}.`,
    ...(how === undefined ? [] : [`What counts: ${oneLine(how)}`]),
    ...(note === null ? [] : [`Last report: ${oneLine(note)}`]),
  ].join(" ");
};

const GROUPS: ReadonlyArray<readonly [EmployeeWorkItem["state"], string]> = [
  ["now", "To do now"],
  ["needs_owner", "Waits for the owner"],
  ["waiting", "Waits for someone else"],
  ["later", "Later"],
  ["done", "Done in the last days"],
];

const itemLine = (
  { id, title, note, dueAt }: EmployeeWorkItem,
  formatTime: (iso: string) => string,
) =>
  `- [${id}] ${oneLine(title)}${dueAt === null ? "" : ` (comes back ${formatTime(dueAt)})`}${note === null ? "" : `: ${oneLine(note)}`}`;

export const numbersText = ({ kpis }: Pick<EmployeeBoard, "kpis">) => kpis.map(kpiLine).join("\n");

export const listText = (
  { work }: Pick<EmployeeBoard, "work">,
  formatTime: (iso: string) => string,
) =>
  GROUPS.flatMap(([state, label]) => {
    const items = work.filter((item) => item.state === state);
    return items.length === 0
      ? []
      : [`${label}:\n${items.map((item) => itemLine(item, formatTime)).join("\n")}`];
  }).join("\n");
