import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ProjectService from "../project/ProjectService.ts";
import { type EmployeeRef, employeesBehind, isSameEmployee } from "../t4/team/whoseWork.ts";
import { assertBroadestAccess, type Caller, unavailable } from "./threadAccess.ts";

/** What `whoseWork` reads chats with, in a tool. */
export const callersChats = ({ threads }: Pick<Caller, "threads">) =>
  Effect.map(ProjectService.ProjectService, (projects) => ({ projects, threads }));

/** Whose work an agent's call is part of, and whether somebody is there to answer a question. */
export const callersWork = Effect.fn("mcp.callersWork")(function* (caller: Caller) {
  const employees: Array<EmployeeRef> = [];
  const thread = caller.caller;
  if (thread === undefined) return { employees, startedAt: null, isAttended: false };
  const { runs, messages } =
    thread.activeRunId === null
      ? { runs: [], messages: [] }
      : yield* caller.threads
          .getThreadRecords(thread.id, ["runs", "messages"], {
            runIds: [thread.activeRunId],
            messageRunIds: [thread.activeRunId],
            messageRoles: ["user"],
          })
          .pipe(Effect.mapError(unavailable));
  // What an employee asks of another chat is still their work, for that turn.
  const senders = messages.flatMap(({ senderThreadId, linkedSender }) =>
    senderThreadId === undefined || linkedSender !== undefined ? [] : [senderThreadId],
  );
  const chats = yield* callersChats(caller);
  for (const threadId of new Set([thread.id, ...senders])) {
    const behind = yield* employeesBehind(chats, threadId).pipe(Effect.mapError(unavailable));
    for (const employee of behind) {
      if (!employees.some((known) => isSameEmployee(known, employee))) employees.push(employee);
    }
  }
  return {
    /** Nearest first. Empty for an ordinary agent. */
    employees,
    startedAt: runs[0]?.startedAt ?? null,
    /** A person wrote in this turn. */
    isAttended: messages.some(
      ({ createdBy, scheduledTaskId }) => createdBy === "user" && scheduledTaskId === undefined,
    ),
  };
});

/**
 * Who is on the team and what they are told is for the owner, because employees work as them. An
 * employee gets their own list back, so the caller can say what they may still do.
 */
export const managesTeam = Effect.fn("mcp.managesTeam")(function* (caller: Caller, what: string) {
  yield* assertBroadestAccess(caller, what);
  if (caller.caller?.memberId !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only the owner manages the team. Ask them, or an admin.",
    });
  }
  return (yield* callersWork(caller)).employees;
});
