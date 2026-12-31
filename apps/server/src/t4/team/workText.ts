import type { EmployeeBoard, EmployeeKpiStanding, EmployeeWorkItem } from "@t3tools/contracts/team";
import { withUnit } from "@t3tools/shared/companyTeam";

/** Quoted text stays on its line, so nothing in it reads as another part of a note. */
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export const isMet = ({ value, target, better }: EmployeeKpiStanding) =>
  value !== null && (better === "lower" ? value <= target : value >= target);

/**
 * What an employee does first: what the owner asked for, whoever waits for an answer, then what
 * brings the team's focus or their own numbers closer. The rest follows, others before themselves.
 */
export const byImportance = (numbers: {
  /** Null once it is reached. */
  readonly focus: string | null;
  /** The numbers they have not reached. */
  readonly behind: ReadonlyArray<string>;
}) => {
  const rank = ({
    from,
    number,
    askedBy,
  }: Pick<EmployeeWorkItem, "from" | "number"> & { readonly askedBy: number | null }) => {
    if (from === "owner") return 0;
    if (from === "email" || askedBy !== null) return 1;
    if (number !== undefined && number === numbers.focus) return 2;
    if (number !== undefined && numbers.behind.includes(number)) return 3;
    return from === "teammate" ? 4 : 5;
  };
  type Ranked = Parameters<typeof rank>[0] & Pick<EmployeeWorkItem, "id" | "updatedAt">;
  return (a: Ranked, b: Ranked) =>
    rank(a) - rank(b) ||
    // Least recently touched first, so one long task cannot keep everything else waiting.
    Date.parse(a.updatedAt) - Date.parse(b.updatedAt) ||
    a.id - b.id;
};

/** Somebody waits for it, so it does not wait for its turn in the day. */
export const isUrgent = ({
  from,
  askedBy,
}: Pick<EmployeeWorkItem, "from"> & { readonly askedBy: number | null }) =>
  from === "owner" || from === "email" || askedBy !== null;

const PERIODS = { day: "today", week: "this week", month: "this month" } as const;

const standing = (kpi: EmployeeKpiStanding) => {
  const { target, per, unit = "", better, value } = kpi;
  const wanted = `${better === "lower" ? "at most " : ""}${withUnit(target, unit)}`;
  return `${value === null ? "nothing reported" : withUnit(Math.round(value * 100) / 100, unit)} of ${wanted} ${PERIODS[per]}${isMet(kpi) ? " (reached)" : ""}`;
};

const COUNTED_BY_T4 = {
  calendar:
    "T4 counts it from Google Calendar: the first meeting ever with each outside company that both it and the owner accepted, on the day it was booked. Later meetings with the same company do not count.",
  pull_requests: "T4 counts pull requests linked to your chats once they are merged.",
  email_answers: "T4 counts email conversations you wrote in once somebody answers, each one time.",
} as const;

const countedByT4 = (source: EmployeeKpiStanding["source"]) =>
  source === undefined || source === "reports" ? null : COUNTED_BY_T4[source];

const whatCounts = ({ how, source }: EmployeeKpiStanding) => [
  ...[countedByT4(source)].filter((text) => text !== null),
  ...(how === undefined ? [] : [`What counts: ${oneLine(how)}`]),
];

/** For everyone who works towards it, but does not report it. */
export const focusLine = (kpi: EmployeeKpiStanding) =>
  [`${oneLine(kpi.name)}: ${standing(kpi)}.`, ...whatCounts(kpi)].join(" ");

const kpiLine = (kpi: EmployeeKpiStanding) => {
  const { name, unit = "", counts, note, source } = kpi;
  return [
    `- ${name}${countedByT4(source) !== null ? " (do not report it)" : counts === "latest" ? ` (a reading${unit === "" ? "" : ` in ${unit}`}: report where it stands)` : " (adds up: report what is new)"}: ${standing(kpi)}.`,
    ...whatCounts(kpi),
    ...(note === null
      ? []
      : [countedByT4(source) !== null ? oneLine(note) : `Last report: ${oneLine(note)}`]),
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
  { id, title, note, dueAt, number, check, experiment }: EmployeeWorkItem,
  formatTime: (iso: string) => string,
) =>
  `- [${id}] ${experiment ? "Experiment: " : ""}${oneLine(title)}${check === "due" ? " (not checked yet)" : ""}${dueAt === null ? "" : ` (comes back ${formatTime(dueAt)})`}${number === undefined ? "" : ` (for ${oneLine(number)})`}${note === null ? "" : `: ${oneLine(note)}`}`;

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
