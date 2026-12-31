import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CompanyBrainRecordId,
  type CompanyBrainRecordSummary,
} from "@t3tools/contracts/companyBrain";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { employeeChatId } from "@t3tools/shared/companyTeam";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import { v2Project, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { DEFAULT_WORKDAY } from "@t3tools/contracts/team";
import { mSource } from "gt-i18n";
import {
  TEAM,
  teamOf,
  teamOverview,
  monthlyPerformance,
  performanceTrend,
  performanceEdit,
  performanceDraft,
} from "./team.ts";

const environmentId = EnvironmentId.make("machine");
const projectId = v2Project.id;
const chatId = ThreadId.make(employeeChatId(projectId, "bea"));
const at = (time: string) => DateTime.makeUnsafe(`2026-12-25T${time}Z`);

const record = (fields: CompanyBrainRecordSummary["fields"] = {}): CompanyBrainRecordSummary => ({
  collection: TEAM,
  id: CompanyBrainRecordId.make("bea"),
  path: "company/agents/bea.md",
  title: "Bea",
  fields: { role: "Bid coordinator", provider: "claudeAgent", ...fields },
  updatedAt: null,
});

const chat = (changes: Partial<OrchestrationV2ThreadShell> = {}) =>
  presentThreadShell(environmentId, {
    ...v2ThreadShell,
    id: chatId,
    bot: CompanyBrainRecordId.make("bea"),
    lastVisitedAt: at("09:00:00"),
    ...changes,
  });

/** A chat whose last turn ended at `time`. */
const ended = (
  status: OrchestrationV2ThreadShell["status"],
  time: string,
  changes: Partial<OrchestrationV2ThreadShell> = {},
) =>
  chat({
    status,
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: at(time),
    latestRunStartedAt: at(time),
    latestRunCompletedAt: at(time),
    ...changes,
  });

const waits = (id: string) => ({
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make(id),
    kind: "dynamic_tool_call" as const,
    createdAt: at("08:00:00"),
  },
});

const duty = (changes: Partial<ScheduledTask> = {}) =>
  ({
    id: "task-1",
    title: "Morning check",
    enabled: true,
    threadId: chatId,
    schedule: { type: "fixed_time", timeOfDay: "08:00" },
    nextRunAt: "2026-12-26T08:00:00.000Z",
    lastRunAt: "2026-12-24T08:00:00.000Z",
    lastRunStatus: "succeeded",
    updatedAt: "2026-12-25T08:00:00.000Z",
    ...changes,
  }) as ScheduledTask;

const standing = (
  threads: ReadonlyArray<ReturnType<typeof chat>>,
  tasks: ReadonlyArray<ScheduledTask> = [],
  fields: CompanyBrainRecordSummary["fields"] = {},
  requestsIn: (id: ThreadId) => number = () => 0,
) =>
  teamOf({ environmentId, projectId, records: [record(fields)], threads, tasks, requestsIn })[0]!
    .standing;

describe("teamOf", () => {
  it("says what needs the owner before anything else", () => {
    const failedDuty = duty({ lastRunStatus: "failed", lastRunAt: "2026-12-25T10:00:00.000Z" });
    const asks = ended("completed", "10:00:00", waits("t4:dec-1"));
    // Five emails can wait in one chat. An errand that asks counts too.
    expect(standing([asks], [failedDuty], {}, () => 5)).toEqual({ kind: "approval", count: 5 });
    const errand = chat({ id: ThreadId.make("errand"), ...waits("native") });
    expect(standing([asks, errand], [], { paused: [] })).toEqual({ kind: "approval", count: 2 });
    // A question comes before the request T4 keeps, and on top of it.
    const question = { ...waits("question").pendingRuntimeRequest, kind: "user_input" as const };
    const both = ended("completed", "10:00:00", { pendingRuntimeRequest: question });
    expect(standing([both], [], {}, () => 1)).toEqual({ kind: "input", count: 2 });

    expect(standing([ended("completed", "08:00:00")], [failedDuty])).toEqual({
      kind: "stuck",
      duty: "Morning check",
    });
    expect(standing([ended("failed", "10:00:00")])).toEqual({ kind: "stuck", duty: null });
    // Opening the chat settles it. The side panel still shows how the duty went.
    const seen = { ...failedDuty, lastRunAt: "2026-12-25T08:30:00.000Z" };
    expect(standing([ended("failed", "08:00:00")], [seen])).toEqual({
      kind: "next",
      at: "2026-12-26T08:00:00.000Z",
    });
    expect(
      standing([
        ended("failed", "08:00:00", {
          lastErrorClass: "usage_limit",
          usageLimitResetAt: "2026-12-25T15:35:00.000Z",
        }),
      ]),
    ).toEqual({ kind: "limited", until: "2026-12-25T15:35:00.000Z" });
  });

  it("tells a duty that was missed since from one that was only switched on again", () => {
    // Due every weekday at 17:00. The chat was last opened on Friday, 25 December at 9:00.
    const weekday = { type: "fixed_time" as const, timeOfDay: "17:00", weekdays: [1, 2, 3, 4, 5] };
    const missed = { lastRunStatus: "failed" as const, schedule: weekday, lastRunAt: null };
    const read = ended("completed", "08:00:00");
    const switchedOn = duty({
      ...missed,
      nextRunAt: "2026-12-25T17:00:00.000Z",
      updatedAt: "2026-12-25T12:00:00.000Z",
    });
    expect(standing([read], [switchedOn]).kind).toBe("next");
    const missedFriday = duty({ ...missed, nextRunAt: "2026-12-28T17:00:00.000Z" });
    expect(standing([read], [missedFriday]).kind).toBe("stuck");
  });

  it("says what they are doing, then what is new, then when they start again", () => {
    const running = duty({ lastRunInProgress: true });
    const busy = ended("running", "10:00:00", {
      activeRunId: RunId.make("run-1"),
      latestRunCompletedAt: null,
    });
    expect(standing([busy], [running])).toEqual({ kind: "working", duty: "Morning check" });
    expect(standing([busy])).toEqual({ kind: "working", duty: null });
    expect(standing([ended("completed", "10:00:00")], [duty()])).toEqual({ kind: "news" });

    const read = ended("completed", "08:00:00");
    const later = duty({ id: "task-2" as never, nextRunAt: "2026-12-25T17:00:00.000Z" });
    expect(standing([read], [duty(), later, duty({ enabled: false, nextRunAt: null })])).toEqual({
      kind: "next",
      at: "2026-12-25T17:00:00.000Z",
    });
    expect(standing([read], [duty()], { paused: ["task-1"] })).toEqual({ kind: "paused" });
    expect(standing([])).toEqual({ kind: "ready" });
  });

  it("finds the chat that is theirs, and keeps the others and other companies' apart", () => {
    const replacement = chat({
      id: ThreadId.make(employeeChatId(projectId, "bea", 2)),
      createdAt: at("07:00:00"),
    });
    const [bea] = teamOf({
      environmentId,
      projectId,
      records: [record()],
      threads: [
        chat({ deletedAt: at("06:00:00") }),
        replacement,
        chat({ id: ThreadId.make("asked") }),
        chat({ id: ThreadId.make("put-away"), archivedAt: at("06:00:00") }),
        presentThreadShell(EnvironmentId.make("elsewhere"), chat().source),
      ],
      tasks: [
        duty(),
        duty({ id: "task-3" as never, threadId: replacement.id }),
        // Set up by them, with a new chat for each run.
        duty({ id: "task-4" as never, threadId: null, createdFrom: { threadId: replacement.id } }),
      ],
      requestsIn: () => 0,
    });
    // Before the records are there, the chats already say who works here.
    const known = teamOf({
      environmentId,
      projectId,
      records: null,
      threads: [
        chat({ title: "Bea" }),
        chat({ id: ThreadId.make("asked"), bot: CompanyBrainRecordId.make("otto") }),
      ],
      tasks: [],
      requestsIn: () => 0,
    });
    expect(known).toMatchObject([{ id: "bea", name: "Bea", chat: { id: chatId } }]);
    expect(bea).toMatchObject({
      name: "Bea",
      role: "Bid coordinator",
      provider: { instanceId: "claudeAgent" },
      chat: { id: replacement.id },
      errands: [{ id: "asked" }],
      duties: [{ id: "task-3" }, { id: "task-4" }],
    });
  });
});

describe("company overview", () => {
  it("never adds processor, bank and infrastructure figures to QuickBooks totals", () => {
    const sources = {
      QuickBooks: { revenue: 2500, costs: 1000 },
      Stripe: { sales: 2200, fees: 35 },
      AWS: { cost: 250 },
      Mercury: { inflow: 2165, outflow: 1000 },
    };
    const finance = { sources, refreshedAt: "2026-04-05T01:00:00Z", unavailable: [] };
    const [row] = monthlyPerformance([
      record({ month: "2026-04", finance, outcomes: 5, revenue: 20, costs: 15 }),
    ]);
    expect(row).toMatchObject({
      revenue: 2500,
      costs: 1000,
      profit: 1500,
      margin: 0.6,
      costPerOutcome: 200,
    });
    const input = performanceEdit(
      performanceDraft("2026-04", row!.record),
      [row!],
      row,
      mSource,
    ).input;
    expect(input?.set).toEqual({ month: "2026-04", outcomes: 5, accepted: null, reworked: null });
    expect(
      monthlyPerformance([
        record({ month: "2026-04", finance: { ...finance, sources: { Stripe: sources.Stripe } } }),
      ])[0],
    ).toMatchObject({ revenue: null, costs: null, margin: null });
  });

  it("keeps unreported targets separate from zero and respects upper limits", () => {
    const team = teamOf({
      environmentId,
      projectId,
      records: [record()],
      threads: [],
      tasks: [],
      requestsIn: () => 0,
      boards: [
        {
          employeeId: record().id,
          work: [],
          workday: DEFAULT_WORKDAY,
          roundsToday: 0,
          kpis: [
            { name: "Errors", target: 0, value: 0, better: "lower", note: null, per: "day" },
            { name: "Calls", target: 3, value: 0, note: null, per: "week" },
            { name: "Deals", target: 3, value: null, note: null, per: "week" },
          ],
        },
      ],
    });
    // A target nobody has reported on is a problem of its own, not a dash.
    const silent = team.map((member) => ({
      ...member,
      board: { ...member.board!, kpis: member.board!.kpis.slice(2) },
    }));
    expect(teamOverview(silent, mSource).refinements.map((x) => x.issue)).toEqual([
      "No number yet · Deals",
    ]);
    const summary = teamOverview(team, mSource);
    expect(summary.stats.slice(0, 2)).toMatchObject([
      { count: 1, total: 2 },
      { count: 2, total: 3 },
    ]);
    expect(summary.refinements.map((x) => x.issue)).toEqual(["Review · Calls"]);
  });
  it("keeps losses, skips missing months and never invents ratios or sums duplicate records", () => {
    const months = monthlyPerformance([
      record({ month: "2026-01", revenue: 0, costs: 70, outcomes: 0 }),
      record({ month: "2026-01", revenue: 10, costs: 5 }),
      record({ month: "2026-03", revenue: 100, costs: 25, outcomes: 2, accepted: 8, reworked: 2 }),
    ]);
    expect(months).toMatchObject([
      { profit: -70, margin: null, costPerOutcome: null, quality: null },
      { profit: 75, margin: 0.75, costPerOutcome: 12.5, quality: 0.8 },
    ]);
    expect(performanceTrend(months, months[1], "revenue", "en")).toEqual({
      line: null,
      change: null,
    });
    const draft = performanceDraft("2026-03", months[1]!.record);
    expect(performanceEdit(draft, months, undefined, mSource).input).toBeNull();
    expect(
      performanceEdit({ ...draft, accepted: "" }, months, months[1], mSource).input,
    ).toBeNull();
    expect(performanceEdit(draft, months, months[1], mSource).input?.set).toMatchObject({
      revenue: 100,
      costs: 25,
    });
  });
});
