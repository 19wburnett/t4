import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { TeamError } from "@t3tools/contracts/team";
import { isEmployeeWorkChatId } from "@t3tools/shared/companyTeam";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectService from "../project/ProjectService.ts";
import * as TeamWork from "../t4/team/TeamWork.ts";
import {
  type EmployeeRef,
  employeesBehind,
  isSameEmployee,
  roundBehind,
} from "../t4/team/whoseWork.ts";
import { assertBroadestAccess, type Caller, loadCaller, unavailable } from "./threadAccess.ts";

/** What `whoseWork` reads chats with, in a tool. */
export const callersChats = ({ threads }: Pick<Caller, "threads">) =>
  Effect.map(ProjectService.ProjectService, (projects) => ({ projects, threads }));

/** What was said to the agent in the turn it makes a call in. */
const turnOf = Effect.fn("mcp.turnOf")(function* ({ caller: thread, threads }: Caller) {
  if (thread === undefined || thread.activeRunId === null) return { runs: [], messages: [] };
  return yield* threads
    .getThreadRecords(thread.id, ["runs", "messages"], {
      runIds: [thread.activeRunId],
      messageRunIds: [thread.activeRunId],
      messageRoles: ["user"],
    })
    .pipe(Effect.mapError(unavailable));
});

type Turn = Effect.Success<ReturnType<typeof turnOf>>;

/** What an employee asks of another chat is still their work, for that turn. */
const sendersOf = ({ messages }: Turn) =>
  messages.flatMap(({ senderThreadId, linkedSender, createdAt }) =>
    senderThreadId === undefined || linkedSender !== undefined
      ? []
      : [{ threadId: senderThreadId, at: createdAt }],
  );

/** The owner wrote in this turn. A teammate they share the chat with cannot answer for them. */
const isOwnerThere = ({ messages }: Turn) =>
  messages.some(
    ({ createdBy, scheduledTaskId, author }) =>
      createdBy === "user" && scheduledTaskId === undefined && author === undefined,
  );

/** Whose work an agent's call is part of, and whether the owner is there to answer a question. */
export const callersWork = Effect.fn("mcp.callersWork")(function* (caller: Caller) {
  const employees: Array<EmployeeRef> = [];
  const thread = caller.caller;
  if (thread === undefined) {
    return { employees, startedAt: null, isAttended: false, isTeammates: false };
  }
  const turn = yield* turnOf(caller);
  const chats = yield* callersChats(caller);
  for (const threadId of new Set([
    thread.id,
    ...sendersOf(turn).map((sender) => sender.threadId),
  ])) {
    const behind = yield* employeesBehind(chats, threadId).pipe(Effect.mapError(unavailable));
    for (const employee of behind) {
      if (!employees.some((known) => isSameEmployee(known, employee))) employees.push(employee);
    }
  }
  return {
    /** Nearest first. Empty for an ordinary agent. */
    employees,
    startedAt: turn.runs[0]?.startedAt ?? null,
    isAttended: isOwnerThere(turn),
    /** A teammate asked for it, in a chat of their own or in one the owner shares with them. */
    isTeammates:
      thread.memberId !== undefined || turn.messages.some(({ author }) => author !== undefined),
  };
});

/**
 * The round of their own work a call belongs to, or null when it is part of none. It follows what
 * was asked of other chats and what those asked of others, and one an email led to comes first, so
 * nothing gets rid of that on the way. Someone who looks in on a round does not end it either.
 */
export const callersRound = Effect.fn("mcp.callersRound")(function* (caller: Caller) {
  const thread = caller.caller;
  if (thread === undefined) return null;
  const work = yield* TeamWork.TeamWork;
  const chats = yield* callersChats(caller);
  const turn = yield* turnOf(caller);
  const failed = Effect.mapError(
    ({ message }: TeamError) =>
      new OrchestratorMcpFailure({ code: "orchestration_error", message }),
  );
  const rounds: Array<TeamWork.Round> = [];
  if (isEmployeeWorkChatId(thread.id)) {
    for (const { id } of turn.messages) {
      const started = yield* work.round(id).pipe(failed);
      if (started !== null) rounds.push(started);
    }
  }
  const now = yield* DateTime.now;
  const askedFrom = [
    ...(rounds.length > 0 || isOwnerThere(turn) ? [] : [{ threadId: thread.id, at: now }]),
    ...sendersOf(turn),
  ];
  for (const { threadId, at } of askedFrom) {
    const origin = yield* roundBehind(chats, threadId).pipe(Effect.mapError(unavailable));
    if (origin === null) continue;
    rounds.push(...(yield* work.roundsSince(origin.employee, origin.since ?? at).pipe(failed)));
  }
  return rounds.find(({ item }) => item?.outside === true) ?? rounds[0] ?? null;
});

/**
 * What a stranger's email says must not outlast the round it led to, as a rule they remember or a
 * run they schedule: later nobody could tell where it came from.
 */
export const refuseFromOutside = Effect.fn("mcp.refuseFromOutside")(function* (
  caller: Caller,
  what: string,
) {
  if ((yield* callersRound(caller))?.item?.outside !== true) return;
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `An email from outside led to this round, so it cannot ${what}. If it should, leave it as needs_owner on the list.`,
  });
});

/**
 * For T3's own tools, which know nothing of employees: a scheduled run could not be traced back to
 * the email that asked for it.
 */
export const refuseScheduleFromOutside = Effect.gen(function* () {
  const known = Option.all([
    yield* Effect.serviceOption(TeamWork.TeamWork),
    yield* Effect.serviceOption(ProjectService.ProjectService),
  ]);
  if (Option.isNone(known)) return;
  const [work, projects] = known.value;
  yield* refuseFromOutside(yield* loadCaller(), "schedule anything").pipe(
    Effect.provideService(TeamWork.TeamWork, work),
    Effect.provideService(ProjectService.ProjectService, projects),
  );
});

/**
 * Who is on the team and what they are told is for the owner, because employees work as them. An
 * employee gets their own list back, so the caller can say what they may still do.
 */
export const managesTeam = Effect.fn("mcp.managesTeam")(function* (caller: Caller, what: string) {
  yield* assertBroadestAccess(caller, what);
  const { employees, isTeammates } = yield* callersWork(caller);
  if (isTeammates) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only the owner manages the team. Ask them, or an admin.",
    });
  }
  return employees;
});
