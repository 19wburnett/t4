import {
  CompanyBrainCollectionId,
  type CompanyBrainRecordSummary,
} from "@t3tools/contracts/companyBrain";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import type {
  TeamJoinLinkListResult,
  TeamJoinRequestListResult,
} from "@t3tools/contracts/teamMesh";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type M } from "gt-i18n";

import { percentOf, summarizeHostStorage } from "../hostStorage.ts";

export const PERFORMANCE = CompanyBrainCollectionId.make("performance");

export const performanceFields = {
  month: msg("Month (YYYY-MM)"),
  revenue: msg("Revenue (USD)"),
  costs: msg("Costs (USD)"),
  outcomes: msg("Outcomes"),
  accepted: msg("Accepted"),
  reworked: msg("Reworked"),
};
export type PerformanceKey = keyof typeof performanceFields;
export type PerformanceDraft = Record<PerformanceKey, string>;
export const performanceKeys = Object.keys(performanceFields) as PerformanceKey[];

export function performanceDraft(
  month: string,
  record?: CompanyBrainRecordSummary,
): PerformanceDraft {
  const value = (key: PerformanceKey) => String(record?.fields[key] ?? "");
  return {
    month,
    revenue: value("revenue"),
    costs: value("costs"),
    outcomes: value("outcomes"),
    accepted: value("accepted"),
    reworked: value("reworked"),
  };
}

function performanceValues(draft: PerformanceDraft) {
  const month = draft.month.trim();
  const money = (s: string) =>
    /^\d+(?:\.\d{1,2})?$/.test(s.trim()) && Number.isSafeInteger(Math.round(Number(s) * 100));
  const count = (s: string) =>
    s.trim() === "" || (/^\d+$/.test(s.trim()) && Number.isSafeInteger(Number(s)));
  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    !money(draft.revenue) ||
    !money(draft.costs) ||
    ![draft.outcomes, draft.accepted, draft.reworked].every(count) ||
    (draft.accepted.trim() === "") !== (draft.reworked.trim() === "")
  )
    return null;
  const optional = (s: string) => (s.trim() === "" ? null : Number(s));
  return {
    month,
    revenue: Number(draft.revenue),
    costs: Number(draft.costs),
    outcomes: optional(draft.outcomes),
    accepted: optional(draft.accepted),
    reworked: optional(draft.reworked),
  };
}

export function monthlyPerformance(records: readonly CompanyBrainRecordSummary[]) {
  const seen = new Set<string>();
  return records
    .flatMap((record) => {
      const month = String(record.fields.month ?? "");
      const values = performanceValues(performanceDraft(month, record));
      // The listing is newest first. Two edits for a month must never double the revenue.
      if (!values || seen.has(month)) return [];
      seen.add(month);
      const { revenue, costs, outcomes, accepted, reworked } = values;
      const profit = (Math.round(revenue * 100) - Math.round(costs * 100)) / 100;
      return [
        {
          ...values,
          record,
          profit,
          margin: revenue > 0 ? profit / revenue : null,
          costPerOutcome: outcomes ? costs / outcomes : null,
          quality:
            accepted !== null && reworked !== null && accepted + reworked > 0
              ? accepted / (accepted + reworked)
              : null,
        },
      ];
    })
    .sort((a, b) => a.month.localeCompare(b.month));
}
export type PerformanceMonth = ReturnType<typeof monthlyPerformance>[number];

export function performanceMetrics(row: PerformanceMonth | undefined, locale: string, m: M) {
  const usd = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const format = (x: number | null | undefined, numberFormat = usd) =>
    x == null ? "–" : numberFormat.format(x);
  return [
    { key: "revenue", label: m(msg("Revenue")), value: format(row?.revenue) },
    { key: "costs", label: m(msg("Costs")), value: format(row?.costs) },
    { key: "profit", label: m(msg("Profit")), value: format(row?.profit) },
    { key: "margin", label: m(msg("Margin")), value: format(row?.margin, pct) },
    {
      key: "costPerOutcome",
      label: m(msg("Cost per outcome")),
      value: format(row?.costPerOutcome),
    },
    { key: "quality", label: m(msg("First-pass acceptance")), value: format(row?.quality, pct) },
  ] as const;
}

export function inviteCounts(
  links: AsyncResult.AsyncResult<TeamJoinLinkListResult, unknown>,
  requests: AsyncResult.AsyncResult<TeamJoinRequestListResult, unknown>,
  nowMinute: string,
) {
  const now = Date.parse(nowMinute + ":00Z");
  return {
    active: AsyncResult.isSuccess(links)
      ? links.value.links.filter(
          (link) =>
            link.revokedAt === null &&
            (link.expiresAt === null || Date.parse(link.expiresAt) > now) &&
            (link.maxUses === null || link.useCount < link.maxUses),
        ).length
      : null,
    pending: AsyncResult.isSuccess(requests)
      ? requests.value.requests.filter((request) => request.status === "pending").length
      : null,
  };
}

export function machineReadings(snapshot: HostResourcesSnapshot | null, m: M) {
  const memory =
    snapshot && snapshot.totalMemoryBytes > 0
      ? percentOf(1 - snapshot.availableMemoryBytes / snapshot.totalMemoryBytes)
      : null;
  return [
    {
      label: m(msg("CPU")),
      value: snapshot?.cpuUtilization == null ? null : percentOf(snapshot.cpuUtilization),
    },
    { label: m(msg("Memory")), value: memory },
    {
      label: m(msg("Disk")),
      value: snapshot ? (summarizeHostStorage(snapshot)?.primary.usedPercent ?? null) : null,
    },
  ];
}

export function performanceChart(months: readonly PerformanceMonth[]) {
  const recent = months.slice(-12);
  const peak = Math.max(0, ...recent.map((row) => Math.max(row.revenue, row.costs)));
  return recent.map((row) => ({
    row,
    revenue: peak ? (100 * row.revenue) / peak : 0,
    costs: peak ? (100 * row.costs) / peak : 0,
  }));
}

export function performanceEdit(
  draft: PerformanceDraft,
  months: readonly PerformanceMonth[],
  edit: PerformanceMonth | undefined,
  m: M,
) {
  const set = performanceValues(draft);
  const duplicate = months.some(
    (month) => month.month === set?.month && month.record.id !== edit?.record.id,
  );
  const error = duplicate
    ? m(msg("This month already exists."))
    : !set
      ? m(msg("Enter a month, revenue and costs. For quality, fill in both counts or neither."))
      : null;
  return {
    error,
    input:
      set && !duplicate
        ? {
            collection: PERFORMANCE,
            ...(edit ? { recordId: edit.record.id } : { title: set.month }),
            set,
          }
        : null,
  };
}

type MetricKey = ReturnType<typeof performanceMetrics>[number]["key"];
const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5));

export function performanceTrend(
  months: readonly PerformanceMonth[],
  selected: PerformanceMonth | undefined,
  key: MetricKey,
  locale: string,
) {
  if (!selected) return null;
  const end = monthIndex(selected.month);
  const recent = months.filter(
    (row) => monthIndex(row.month) > end - 12 && row.month <= selected.month,
  );
  const values = recent.flatMap((row) => (row[key] === null ? [] : [row[key]]));
  const low = Math.min(...values),
    high = Math.max(...values);
  const start = monthIndex(recent[0]?.month ?? selected.month);
  const line = recent
    .map((row, index) => {
      const value = row[key];
      if (value === null) return "";
      const month = monthIndex(row.month);
      const previous = recent[index - 1];
      const join = previous && previous[key] !== null && monthIndex(previous.month) === month - 1;
      const x = ((month - start) / Math.max(1, end - start)) * 96 + 2;
      const y = high === low ? 16 : 29 - (26 * (value - low)) / (high - low);
      return (join ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    })
    .join(" ");
  const current = selected[key];
  const prior = recent.find((row) => monthIndex(row.month) === end - 1)?.[key];
  const ratio = key === "margin" || key === "quality";
  const delta =
    current === null || prior == null || (ratio && prior === 0)
      ? null
      : ratio
        ? (current - prior) / Math.abs(prior)
        : current - prior;
  const change =
    delta === null
      ? null
      : new Intl.NumberFormat(locale, {
          style: ratio ? "percent" : "currency",
          ...(!ratio ? { currency: "USD" } : {}),
          signDisplay: "exceptZero",
          maximumFractionDigits: ratio ? 1 : 2,
          minimumFractionDigits: 0,
        }).format(delta);
  return { line: line.includes("L") ? line : null, change };
}
