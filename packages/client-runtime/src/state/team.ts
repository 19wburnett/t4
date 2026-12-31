import { AuthFilesystemReadScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type M, type Msg } from "gt-i18n";
import type { createServerEnvironmentAtoms } from "./server.ts";
import { sessionDeniesScope, type createEnvironmentSessionAtoms } from "./session.ts";
import type { createEnvironmentThreadShellAtoms } from "./threadShell.ts";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CompanyBrainCollectionId,
  CompanyBrainRecordId,
  type CompanyBrainRecordSummary,
} from "@t3tools/contracts/companyBrain";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type {
  EmployeeBoard,
  EmployeeKpi,
  EmployeeKpiStanding,
  EmployeeWorkItem,
} from "@t3tools/contracts/team";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { reportedScheduledRunStatus, type ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  buildEmployeeOrgTree,
  type EmployeeOrgNode,
  type EmployeeProvider,
  employeeProviderOf,
  employeeReportsTo,
  employeeRoleOf,
  hasMatchingOrgDescendant,
  isEmployeeChatId,
  isEmployeeManager,
  isEmployeeWorkChatId,
  isTeamLead,
  pausedDuties,
  TEAM_COLLECTION,
  withUnit,
} from "@t3tools/shared/companyTeam";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createConnectorEnvironmentAtoms } from "./connectors.ts";
import { createCompanyBrainEnvironmentAtoms } from "./companyBrain.ts";
import { waitsForDecision } from "./decisionQueue.ts";
import type { EnvironmentProject, EnvironmentThreadShell, ThreadOutline } from "./models.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadRequest,
} from "./threadStatus.ts";

export { buildEmployeeOrgTree, hasMatchingOrgDescendant, type EmployeeOrgNode };
export * from "./teamDashboard.ts";

export const TEAM = CompanyBrainCollectionId.make(TEAM_COLLECTION);

/** Changes to a company's AI employees. Their records are read like any other of its records. */
function createTeamEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  brain: Pick<ReturnType<typeof createCompanyBrainEnvironmentAtoms<R, E>>, "records" | "record">,
  threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<OrchestrationV2ThreadShell>>,
) {
  /** Employees write down what they learn while they work, so their file is read again after each run. */
  const workAtom = Atom.family((key: string) => {
    const [environmentId, employeeId] = JSON.parse(key) as [EnvironmentId, CompanyBrainRecordId];
    return Atom.make((get) =>
      get(threadsAtom(environmentId))
        .flatMap(({ bot, latestRunId, status }) =>
          bot === employeeId ? [`${latestRunId}:${status}`] : [],
        )
        .join(" "),
    );
  });
  const file = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:team:file",
    tag: WS_METHODS.companyBrainReadRecord,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId, input }) =>
      workAtom(JSON.stringify([environmentId, input.recordId])),
  });
  const state = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:team:state",
    tag: WS_METHODS.teamReadState,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId, input }) =>
      workAtom(JSON.stringify([environmentId, input.employeeId])),
  });
  /**
   * Numbers and lists change while employees work, and T4 asks for help in between. A question on
   * a list is asked in the employee's chat too, so that is where it shows, also once it is answered.
   */
  const teamWorkAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      get(threadsAtom(environmentId))
        .flatMap(({ bot, latestRunId, status, pendingRuntimeRequest }) =>
          bot === undefined ? [] : [`${latestRunId}:${status}:${pendingRuntimeRequest?.id}`],
        )
        .join(" "),
    ),
  );
  const board = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:team:board",
    tag: WS_METHODS.teamBoard,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId }) => teamWorkAtom(environmentId),
  });
  const refresh = (
    {
      environmentId,
      input,
    }: {
      readonly environmentId: EnvironmentId;
      readonly input: {
        readonly projectId: ProjectId;
        readonly employeeId?: CompanyBrainRecordId;
      };
    },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() => {
      const { projectId, employeeId } = input;
      registry.refresh(brain.records({ environmentId, input: { projectId, collection: TEAM } }));
      registry.refresh(board({ environmentId, input: { projectId } }));
      if (employeeId !== undefined) {
        const target = {
          environmentId,
          input: { projectId, collection: TEAM, recordId: employeeId },
        };
        registry.refresh(brain.record(target));
        registry.refresh(file(target));
        registry.refresh(state({ environmentId, input: { projectId, employeeId } }));
      }
    });
  return {
    file,
    state,
    board,
    hire: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:hire",
      tag: WS_METHODS.teamHire,
      onSuccess: refresh,
    }),
    design: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:design",
      tag: WS_METHODS.teamDesign,
    }),
    openChat: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:open-chat",
      tag: WS_METHODS.teamOpenChat,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.projectId, input.employeeId]),
      },
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:update",
      tag: WS_METHODS.teamUpdate,
      onSuccess: refresh,
    }),
    writeState: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:write-state",
      tag: WS_METHODS.teamWriteState,
      onSuccess: refresh,
    }),
    addDuty: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:add-duty",
      tag: WS_METHODS.teamAddDuty,
      onSuccess: refresh,
    }),
    setPaused: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:set-paused",
      tag: WS_METHODS.teamSetPaused,
      onSuccess: refresh,
    }),
    letGo: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:let-go",
      tag: WS_METHODS.teamLetGo,
      onSuccess: refresh,
    }),
  };
}

/** What an employee is up to, with what the owner should know first. */
export type EmployeeStanding =
  /** Something they want to do, or a question of theirs, waits for the owner. */
  | { readonly kind: "approval" | "input"; readonly count: number }
  /** Their provider's plan is used up. `until` is when it starts again, if that is known. */
  | { readonly kind: "limited"; readonly until: string | null }
  /** Something went wrong since the owner last looked. `duty` is its title, if it was one. */
  | { readonly kind: "stuck"; readonly duty: string | null }
  | { readonly kind: "working"; readonly duty: string | null }
  | { readonly kind: "news" }
  | { readonly kind: "paused" }
  | { readonly kind: "next"; readonly at: string }
  | { readonly kind: "ready" };

export interface Employee {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly id: CompanyBrainRecordId;
  readonly name: string;
  readonly role: string;
  /** What their record names. Once they have a chat, that chat's model is the one they use. */
  readonly provider: EmployeeProvider | null;
  readonly manager: boolean;
  readonly paused: boolean;
  /** Runs the team. */
  readonly lead: boolean;
  /** Record id of the manager they work under, or null if top level. */
  readonly reportsTo: CompanyBrainRecordId | null;
}

export const employeeFromRecord = (
  company: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  record: CompanyBrainRecordSummary,
): Employee => {
  const reportsTo = employeeReportsTo(record.fields);
  return {
    environmentId: company.environmentId,
    projectId: company.projectId,
    id: record.id,
    name: record.title,
    role: employeeRoleOf(record),
    provider: employeeProviderOf(record.fields),
    manager: isEmployeeManager(record.fields),
    paused: pausedDuties(record.fields) !== null,
    lead: isTeamLead(record.fields),
    reportsTo: reportsTo === null ? null : CompanyBrainRecordId.make(reportsTo),
  };
};

export interface TeamMember extends Employee {
  /** The chat that is theirs for good. Null until someone opens it the first time. */
  readonly chat: EnvironmentThreadShell | null;
  /** Work they do for a teammate, and chats from before they had one of their own. Newest first. */
  readonly errands: ReadonlyArray<EnvironmentThreadShell>;
  /** What they start by themselves, soonest first. */
  readonly duties: ReadonlyArray<ScheduledTask>;
  /** Their numbers and what they have to do. Null until it is there, and on older machines. */
  readonly board: EmployeeBoard | null;
  readonly standing: EmployeeStanding;
}

/** Whether a number is where the owner wants it. */
export const isKpiMet = ({ value, target, better }: EmployeeKpiStanding): boolean =>
  value !== null && (better === "lower" ? value <= target : value >= target);

const dutyAt = (duty: ScheduledTask) =>
  duty.enabled && duty.nextRunAt !== null ? duty.nextRunAt : null;

const bySoonest = (left: ScheduledTask, right: ScheduledTask) =>
  (dutyAt(left) ?? "~").localeCompare(dutyAt(right) ?? "~") ||
  left.title.localeCompare(right.title);

const DAY_MS = 24 * 60 * 60_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

/** When a duty was last due, or 0 when its schedule does not say. */
function lastDueMs({ schedule, nextRunAt }: ScheduledTask): number {
  if (schedule.type !== "fixed_time" || nextRunAt === null) return 0;
  const next = DateTime.makeZonedUnsafe(nextRunAt, { timeZone: DateTime.zoneMakeLocal() });
  const { weekDay } = DateTime.toParts(next);
  const weekdays = schedule.weekdays?.length ? schedule.weekdays : EVERY_DAY;
  const daysBefore = [1, 2, 3, 4, 5, 6, 7].find((days) =>
    weekdays.includes((weekDay - days + 7) % 7),
  );
  return daysBefore === undefined ? 0 : DateTime.toEpochMillis(next) - daysBefore * DAY_MS;
}

/**
 * A duty that failed, or that never started because the server was off, since the owner last looked.
 * A missed one leaves no time of its own, and `updatedAt` also moves when it is only switched on.
 */
const wentWrong = (duty: ScheduledTask, lastVisitedAt: string | null | undefined) =>
  duty.enabled &&
  duty.lastRunStatus === "failed" &&
  (lastVisitedAt == null ||
    Math.max(duty.lastRunAt === null ? 0 : Date.parse(duty.lastRunAt), lastDueMs(duty)) >
      Date.parse(lastVisitedAt));

function employeeStanding(input: {
  readonly paused: boolean;
  readonly chat: EnvironmentThreadShell | null;
  readonly errands: ReadonlyArray<EnvironmentThreadShell>;
  readonly duties: ReadonlyArray<ScheduledTask>;
  /** Items on their list that wait for an answer from the owner. */
  readonly questions: number;
  /** How many requests T4 keeps for a chat. A chat whose agent asks by itself has one. */
  readonly requestsIn: (threadId: ThreadId) => number;
}): EmployeeStanding {
  const { paused, chat, duties } = input;
  const chats = [...(chat === null ? [] : [chat]), ...input.errands];
  const waiting = chats.flatMap((thread) => {
    const request = resolveThreadRequest(thread);
    if (request === null) return [];
    const kept = input.requestsIn(thread.id);
    if (waitsForDecision(thread.source)) {
      // The questions on their list are asked in their chat too, and counted below.
      return kept === 0 && input.questions > 0
        ? []
        : [{ approval: request === "approval", count: Math.max(1, kept) }];
    }
    // What the agent asks by itself comes on top of what T4 keeps.
    return [{ approval: request === "approval", count: kept + 1 }];
  });
  if (waiting.length > 0 || input.questions > 0) {
    return {
      kind: waiting.some(({ approval }) => approval) ? "approval" : "input",
      count: waiting.reduce((total, { count }) => total + count, input.questions),
    };
  }
  const statuses = chats.map((thread) => {
    // Whoever opened their chat has seen how the one they work in stands.
    const seen =
      isEmployeeWorkChatId(thread.id) && chat !== null
        ? { ...thread, lastVisitedAt: chat.lastVisitedAt }
        : thread;
    return [thread, resolveThreadListRowStatus(seen)] as const;
  });
  const working = statuses.some(([, status]) =>
    ["preparing", "working", "waiting", "connecting"].includes(status),
  );
  if (!working) {
    const limited = statuses.find(([, status]) => status === "limited");
    if (limited !== undefined) {
      return { kind: "limited", until: limited[0].runtime?.usageLimitResetAt ?? null };
    }
    const failedDuty = duties.find((duty) => wentWrong(duty, chat?.lastVisitedAt));
    if (failedDuty !== undefined) return { kind: "stuck", duty: failedDuty.title };
    if (statuses.some(([, status]) => status === "failed")) return { kind: "stuck", duty: null };
  }
  if (working) {
    const duty = duties.find((task) => reportedScheduledRunStatus(task) === "running");
    return { kind: "working", duty: duty?.title ?? null };
  }
  if (chat !== null && hasUnseenCompletion(chat)) return { kind: "news" };
  if (paused) return { kind: "paused" };
  const next = duties.flatMap((duty) => dutyAt(duty) ?? []).sort()[0];
  return next === undefined ? { kind: "ready" } : { kind: "next", at: next };
}

/** How much they got through since `sinceMs`: duties, and tasks they gave chats of their own. */
export function doneSince(
  { runs, messages, subagents }: Pick<ThreadOutline, "runs" | "messages" | "subagents">,
  sinceMs: number,
): number {
  const duties = new Set(
    messages.flatMap(({ id, scheduledTaskId }) => (scheduledTaskId === undefined ? [] : [id])),
  );
  const isDone = (work: { readonly status: string; readonly completedAt: DateTime.Utc | null }) =>
    work.status === "completed" &&
    work.completedAt !== null &&
    DateTime.toEpochMillis(work.completedAt) >= sinceMs;
  return (
    runs.filter((run) => isDone(run) && duties.has(run.userMessageId)).length +
    subagents.filter((task) => task.origin === "app_owned" && isDone(task)).length
  );
}

/**
 * A company's AI employees on one machine, each with their chats, duties and what they are up to.
 * Until the records are there, or while the machine is away, `null` names them from their chats.
 */
export function teamOf(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly records: ReadonlyArray<CompanyBrainRecordSummary> | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly boards?: ReadonlyArray<EmployeeBoard>;
  readonly requestsIn: (threadId: ThreadId) => number;
}): ReadonlyArray<TeamMember> {
  const chats = new Map<string, Array<EnvironmentThreadShell>>();
  for (const thread of input.threads) {
    if (
      thread.bot == null ||
      thread.environmentId !== input.environmentId ||
      thread.projectId !== input.projectId ||
      thread.deletedAt !== null
    ) {
      continue;
    }
    const theirs = chats.get(thread.bot);
    if (theirs === undefined) chats.set(thread.bot, [thread]);
    else theirs.push(thread);
  }
  for (const theirs of chats.values()) {
    theirs.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }
  const employees =
    input.records?.map((record) => employeeFromRecord(input, record)) ??
    [...chats.values()].flatMap((theirs): ReadonlyArray<Employee> => {
      const chat = theirs.find(({ id }) => isEmployeeChatId(id));
      return chat?.bot == null || chat.archivedAt !== null
        ? []
        : [
            {
              environmentId: input.environmentId,
              projectId: input.projectId,
              id: chat.bot,
              name: chat.title,
              role: "",
              provider: null,
              manager: false,
              paused: false,
              lead: false,
              reportsTo: null,
            },
          ];
    });
  return [...employees]
    .sort(
      (left, right) =>
        Number(right.lead) - Number(left.lead) || left.name.localeCompare(right.name),
    )
    .map((employee) => {
      const theirs = chats.get(employee.id) ?? [];
      const chat = theirs.find(({ id }) => isEmployeeChatId(id)) ?? null;
      const errands = theirs.filter(
        ({ id, archivedAt, settledOverride }) =>
          !isEmployeeChatId(id) && archivedAt === null && settledOverride !== "settled",
      );
      const duties =
        chat === null
          ? []
          : input.tasks
              .filter(
                ({ threadId, createdFrom }) =>
                  threadId === chat.id || createdFrom?.threadId === chat.id,
              )
              .sort(bySoonest);
      const board = input.boards?.find(({ employeeId }) => employeeId === employee.id) ?? null;
      return {
        ...employee,
        chat,
        errands,
        duties,
        board,
        standing: employeeStanding({
          questions: board?.work.filter(({ state }) => state === "needs_owner").length ?? 0,
          paused: employee.paused,
          chat,
          errands,
          duties,
          requestsIn: input.requestsIn,
        }),
      };
    });
}

/** A number an employee is measured by, as the owner types it. */
export interface KpiDraft {
  readonly key: number;
  /** What the form does not show, such as what counts, stays as it was. */
  readonly kpi: Omit<EmployeeKpi, "name" | "target" | "unit">;
  readonly name: string;
  /** As typed, with its unit: "80%". */
  readonly target: string;
}

let lastKey = 0;
const newKey = () => ++lastKey;

/** One the owner has not filled in yet. */
export const newKpiDraft = (): KpiDraft => ({
  key: newKey(),
  name: "",
  target: "",
  kpi: { per: "week" },
});

export const kpiDraftsOf = (kpis: ReadonlyArray<EmployeeKpi>): ReadonlyArray<KpiDraft> =>
  kpis.map(({ name, target, unit, per, better, counts, how, focus, source }) => ({
    key: newKey(),
    name,
    target: withUnit(target, unit),
    kpi: {
      per,
      ...(better === undefined ? {} : { better }),
      ...(counts === undefined ? {} : { counts }),
      ...(how === undefined ? {} : { how }),
      // Said either way: one that is left out would stay as it was.
      focus: focus === true,
      source: source ?? "reports",
    },
  }));

type KpiSource = NonNullable<EmployeeKpi["source"]>;

/** What T4 can count itself, so nobody grades their own work. */
export const COUNTED_BY_T4: ReadonlyArray<{
  readonly source: Exclude<KpiSource, "reports">;
  readonly label: string | Msg;
}> = [
  {
    source: "calendar",
    label: msg("Count first calls with new companies from Google Calendar"),
  },
  { source: "pull_requests", label: msg("Count merged pull requests from their chats") },
  { source: "email_answers", label: msg("Count people who answered their emails") },
];

/** Whether T4 counts it that way, instead of the employee reporting it. */
export const toggleKpiSource = (kpi: KpiDraft["kpi"], source: KpiSource): KpiDraft["kpi"] => ({
  ...kpi,
  source: kpi.source === source ? "reports" : source,
});

/** Where a number comes from, or null when the employee reports it. */
export function kpiSourceText({ source }: Pick<EmployeeKpi, "source">, m: M): string | null {
  switch (source) {
    case "calendar":
      return m(msg("From Google Calendar"));
    case "pull_requests":
      return m(msg("From pull requests"));
    case "email_answers":
      return m(msg("From email"));
    default:
      return null;
  }
}

/** What is special about an item: an experiment, or finished work and whether someone checked it. */
export function workItemMark(
  { check, experiment }: Pick<EmployeeWorkItem, "check" | "experiment">,
  m: M,
): string | null {
  if (check === "passed") return m(msg("Checked"));
  if (check === "due") return m(msg("Not checked yet"));
  return experiment ? m(msg("Experiment")) : null;
}

/** Makes a number the one the whole team works towards, or no longer. Only one can be. */
export const toggleKpiFocus = (
  drafts: ReadonlyArray<KpiDraft>,
  key: number,
): ReadonlyArray<KpiDraft> =>
  drafts.map((draft) => ({
    ...draft,
    kpi: { ...draft.kpi, focus: draft.key === key && draft.kpi.focus !== true },
  }));

/** The numbers as they were typed, or null while one is not complete. */
export function kpisOf(drafts: ReadonlyArray<KpiDraft>): ReadonlyArray<EmployeeKpi> | null {
  const kpis: Array<EmployeeKpi> = [];
  for (const { kpi, name, target } of drafts) {
    const [, number, unit = ""] = /^\s*(\d+(?:[.,]\d+)?)\s*(\S{0,12})\s*$/.exec(target) ?? [];
    if (name.trim() === "" || number === undefined) return null;
    kpis.push({
      ...kpi,
      // A percentage is read, never added up.
      ...(unit === "%" ? { counts: "latest" as const } : {}),
      ...(unit === "" ? {} : { unit }),
      name: name.trim(),
      target: Number(number.replace(",", ".")),
    });
  }
  const names = kpis.map(({ name }) => name.toLowerCase());
  return new Set(names).size === names.length ? kpis : null;
}

/** A number as its owner reads it, such as "2 of 10 this month". */
export function kpiStandingText(kpi: EmployeeKpiStanding, locale: string, m: M): string {
  const { value, target, unit, better, per } = kpi;
  const say = (number: number) =>
    withUnit(new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(number), unit);
  const reached = value === null ? "–" : say(value);
  const wanted = say(target);
  if (better === "lower") {
    switch (per) {
      case "day":
        return m(msg`${{ reached }}, at most ${{ wanted }} today`);
      case "week":
        return m(msg`${{ reached }}, at most ${{ wanted }} this week`);
      case "month":
        return m(msg`${{ reached }}, at most ${{ wanted }} this month`);
    }
  }
  switch (per) {
    case "day":
      return m(msg`${{ reached }} of ${{ wanted }} today`);
    case "week":
      return m(msg`${{ reached }} of ${{ wanted }} this week`);
    case "month":
      return m(msg`${{ reached }} of ${{ wanted }} this month`);
  }
}

export function teamOverview(team: readonly TeamMember[], m: M) {
  const members = team.filter((member) => member.board !== null);
  const kpis = members.flatMap((member) => member.board!.kpis);
  const reported = kpis.filter((kpi) => kpi.value !== null);
  const duties = team.flatMap((member) => member.duties.filter((duty) => duty.enabled));
  const checked = duties.filter((duty) =>
    ["succeeded", "failed"].includes(reportedScheduledRunStatus(duty) ?? ""),
  );
  const healthy = checked.filter((duty) => reportedScheduledRunStatus(duty) === "succeeded").length;
  const covered = members.filter((member) => member.board!.kpis.length > 0).length;
  const met = reported.filter(isKpiMet).length;
  const refinements = team
    .flatMap((member) => {
      const { board, duties } = member;
      const failed = duties.find(
        (duty) => duty.enabled && reportedScheduledRunStatus(duty) === "failed",
      );
      const reports = board?.kpis.filter(({ source = "reports" }) => source === "reports");
      const missing = reports?.find((kpi) => !kpi.how);
      const silent = board?.kpis.find((kpi) => kpi.value === null);
      const gap = board?.kpis.find((kpi) => kpi.value !== null && !isKpiMet(kpi));
      const issue = failed
        ? m(msg`Failed duty · ${{ duty: failed.title }}`)
        : board?.kpis.length === 0
          ? m(msg("Set a target"))
          : gap
            ? m(msg`Review · ${{ metric: gap.name }}`)
            : silent
              ? m(msg`No number yet · ${{ metric: silent.name }}`)
              : missing
                ? m(msg`Define what counts · ${{ metric: missing.name }}`)
                : null;
      return issue ? [{ member, issue, rank: failed ? 0 : gap || silent ? 1 : 2 }] : [];
    })
    .sort((a, b) => a.rank - b.rank);
  const changes = team
    .flatMap((member) =>
      (member.board?.instructionChanges ?? []).map((change) => ({ ...change, member })),
    )
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 5);
  return {
    stats: [
      { label: m(msg("Targets met")), count: met, total: reported.length },
      { label: m(msg("KPIs reported")), count: reported.length, total: kpis.length },
      { label: m(msg("Last duty runs passed")), count: healthy, total: checked.length },
      { label: m(msg("Employees with targets")), count: covered, total: members.length },
    ],
    refinements,
    changes,
  };
}

export function improvementRequest(member: TeamMember, issue: string, m: M) {
  return [m(msg`Help me make ${{ name: member.name }} better at their job.`), issue].join("\n");
}

export function createTeamRoster<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  environmentThreadShells: Pick<
    ReturnType<typeof createEnvironmentThreadShellAtoms>,
    "environmentThreadsAtom" | "quietThreadShellsAtom"
  >,
  environmentSession: Pick<
    ReturnType<typeof createEnvironmentSessionAtoms<R, E>>,
    "sessionStateAtom"
  >,
  serverEnvironment: Pick<
    ReturnType<typeof createServerEnvironmentAtoms<R, E>>,
    "configValueAtom" | "scheduledTasksLive"
  >,
  companyBrainEnvironment = createCompanyBrainEnvironmentAtoms(
    runtime,
    environmentThreadShells.environmentThreadsAtom,
  ),
  pendingDecisionsAtom?: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<{ readonly sourceThreadId: ThreadId | null }>>,
  connectors = createConnectorEnvironmentAtoms(runtime),
) {
  const teamEnvironment = createTeamEnvironmentAtoms(
    runtime,
    companyBrainEnvironment,
    environmentThreadShells.environmentThreadsAtom,
  );
  /** Whether AI employees have numbers and work of their own there, which older machines lack. */
  const hasEmployeeWorkAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
          .employeeWork === true,
    ),
  );

  const placeTeamAtom = Atom.family((key: string) => {
    const [environmentId, projectId] = JSON.parse(key) as [EnvironmentId, ProjectId];
    return Atom.make((get): ReadonlyArray<TeamMember> => {
      const session = get(environmentSession.sessionStateAtom(environmentId));
      if (sessionDeniesScope(session, AuthFilesystemReadScope)) return [];
      const canRead =
        AsyncResult.isSuccess(session) &&
        sessionGrantsScope(session.value, AuthFilesystemReadScope);
      const records = canRead
        ? (AsyncResult.getOrElse(
            get(
              companyBrainEnvironment.records({
                environmentId,
                input: { projectId, collection: TEAM },
              }),
            ),
            () => null,
          )?.records ?? null)
        : null;
      const threads = get(environmentThreadShells.quietThreadShellsAtom);
      // The rest is only worth asking a machine for once somebody works there.
      const isEmpty =
        records === null
          ? !threads.some(
              (thread) =>
                thread.bot != null &&
                thread.environmentId === environmentId &&
                thread.projectId === projectId,
            )
          : records.length === 0;
      if (isEmpty) return [];
      const requests = new Map<ThreadId, number>();
      for (const { sourceThreadId } of pendingDecisionsAtom
        ? get(pendingDecisionsAtom(environmentId))
        : []) {
        if (sourceThreadId !== null) {
          requests.set(sourceThreadId, (requests.get(sourceThreadId) ?? 0) + 1);
        }
      }
      return teamOf({
        environmentId,
        projectId,
        records,
        threads,
        tasks:
          AsyncResult.getOrElse(
            get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} })),
            () => null,
          )?.tasks ?? [],
        boards:
          get(hasEmployeeWorkAtom(environmentId)) && canRead
            ? (AsyncResult.getOrElse(
                get(teamEnvironment.board({ environmentId, input: { projectId } })),
                () => null,
              )?.employees ?? [])
            : [],
        requestsIn: (threadId) => requests.get(threadId) ?? 0,
      });
    }).pipe(Atom.withLabel(`company-team:${key}`));
  });

  const coverageAtom = Atom.family((key: string) =>
    Atom.make((get) => {
      const [environmentId, projectId] = JSON.parse(key) as [EnvironmentId, ProjectId];
      const session = get(environmentSession.sessionStateAtom(environmentId));
      if (
        !AsyncResult.isSuccess(session) ||
        !sessionGrantsScope(session.value, AuthFilesystemReadScope)
      )
        return [];
      const listed = get(connectors.list({ environmentId, input: {} }));
      const goals = CompanyBrainCollectionId.make("goals");
      const collections = get(
        companyBrainEnvironment.collections({ environmentId, input: { projectId } }),
      );
      const hasGoals =
        AsyncResult.isSuccess(collections) &&
        collections.value.collections.some((collection) => collection.id === goals);
      const records = hasGoals
        ? (AsyncResult.getOrElse(
            get(
              companyBrainEnvironment.records({
                environmentId,
                input: { projectId, collection: goals },
              }),
            ),
            () => null,
          )?.records ?? [])
        : [];
      return [
        ...(AsyncResult.isSuccess(listed) ? listed.value.connectors : [])
          .filter((c) => c.health._tag === "error")
          .map((c) => ({ key: "connector/" + c.id, label: msg`Reconnect · ${{ name: c.name }}` })),
        ...records
          .filter(
            ({ fields }) =>
              !(typeof fields.owner === "string" && fields.owner.trim()) &&
              !["done", "closed", "archived", "completed"].includes(
                String(fields.status).toLowerCase(),
              ),
          )
          .map((goal) => ({
            key: "goal/" + goal.id,
            label: msg`No owner · ${{ name: goal.title }}`,
          })),
      ];
    }),
  );
  return {
    teamEnvironment,
    hasEmployeeWorkAtom,
    placeTeamAtom,
    companyBrainEnvironment,
    coverageAtom,
  };
}

export function teamProjects(
  projects: ReadonlyArray<EnvironmentProject>,
  environmentId: EnvironmentId | undefined,
  selected: ProjectId | null,
) {
  const local = projects.filter((p) => p.environmentId === environmentId);
  const companies = local.filter((p) => p.isCompany);
  const company = companies.find((p) => p.id === selected) ?? companies[0];
  return { companies, company, hubProjectId: company?.id ?? local[0]?.id ?? null };
}

export function employeeSettingsDraft(member: TeamMember) {
  const { workday, kpis } = member.board!;
  return {
    lead: member.lead,
    hours: workday.hours,
    rounds: String(workday.roundsPerDay),
    emails: String(workday.newEmailsPerDay),
    search: workday.mailSearch ?? "",
    numbers: kpiDraftsOf(kpis),
  };
}

export function employeeSettingsChange(
  draft: ReturnType<typeof employeeSettingsDraft>,
  member: TeamMember,
) {
  const kpis = kpisOf(draft.numbers);
  const mailSearch = draft.search.trim() || null;
  if (
    !kpis ||
    kpis.some((k) => k.name.length > 80 || !Number.isFinite(k.target)) ||
    !/^\d+$/.test(draft.rounds) ||
    Number(draft.rounds) > 96 ||
    !/^\d+$/.test(draft.emails) ||
    Number(draft.emails) > 200 ||
    (mailSearch?.length ?? 0) > 300
  ) {
    return null;
  }
  return {
    ...(draft.lead === member.lead ? {} : { lead: draft.lead }),
    kpis,
    workday: {
      roundsPerDay: Number(draft.rounds),
      newEmailsPerDay: Number(draft.emails),
      hours: draft.hours,
      mailSearch,
    },
  };
}
