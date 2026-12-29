import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CompanyBrainCollectionId,
  type CompanyBrainRecordId,
  type CompanyBrainRecordSummary,
} from "@t3tools/contracts/companyBrain";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { reportedScheduledRunStatus, type ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  type EmployeeProvider,
  employeeProviderOf,
  employeeRoleOf,
  isEmployeeChatId,
  isEmployeeManager,
  pausedDuties,
  TEAM_COLLECTION,
} from "@t3tools/shared/companyTeam";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { createCompanyBrainEnvironmentAtoms } from "./companyBrain.ts";
import { waitsForDecision } from "./decisionQueue.ts";
import type { EnvironmentThreadShell, ThreadOutline } from "./models.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadRequest,
} from "./threadStatus.ts";

export const TEAM = CompanyBrainCollectionId.make(TEAM_COLLECTION);

/** Changes to a company's AI employees. Their records are read like any other of its records. */
export function createTeamEnvironmentAtoms<R, E>(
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
    hire: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team:hire",
      tag: WS_METHODS.teamHire,
      onSuccess: refresh,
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
}

export const employeeFromRecord = (
  company: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  record: CompanyBrainRecordSummary,
): Employee => ({
  environmentId: company.environmentId,
  projectId: company.projectId,
  id: record.id,
  name: record.title,
  role: employeeRoleOf(record),
  provider: employeeProviderOf(record.fields),
  manager: isEmployeeManager(record.fields),
  paused: pausedDuties(record.fields) !== null,
});

export interface TeamMember extends Employee {
  /** The chat that is theirs for good. Null until someone opens it the first time. */
  readonly chat: EnvironmentThreadShell | null;
  /** Work they do for a teammate, and chats from before they had one of their own. Newest first. */
  readonly errands: ReadonlyArray<EnvironmentThreadShell>;
  /** What they start by themselves, soonest first. */
  readonly duties: ReadonlyArray<ScheduledTask>;
  readonly standing: EmployeeStanding;
}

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
  /** How many requests T4 keeps for a chat. A chat whose agent asks by itself has one. */
  readonly requestsIn: (threadId: ThreadId) => number;
}): EmployeeStanding {
  const { paused, chat, duties } = input;
  const chats = [...(chat === null ? [] : [chat]), ...input.errands];
  const waiting = chats.flatMap((thread) => {
    const request = resolveThreadRequest(thread);
    if (request === null) return [];
    const kept = input.requestsIn(thread.id);
    // What the agent asks by itself comes on top of what T4 keeps.
    const count = waitsForDecision(thread.source) ? Math.max(1, kept) : kept + 1;
    return [{ approval: request === "approval", count }];
  });
  if (waiting.length > 0) {
    return {
      kind: waiting.some(({ approval }) => approval) ? "approval" : "input",
      count: waiting.reduce((total, { count }) => total + count, 0),
    };
  }
  const statuses = chats.map((thread) => [thread, resolveThreadListRowStatus(thread)] as const);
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
            },
          ];
    });
  return [...employees]
    .sort((left, right) => left.name.localeCompare(right.name))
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
      return {
        ...employee,
        chat,
        errands,
        duties,
        standing: employeeStanding({
          paused: employee.paused,
          chat,
          errands,
          duties,
          requestsIn: input.requestsIn,
        }),
      };
    });
}
