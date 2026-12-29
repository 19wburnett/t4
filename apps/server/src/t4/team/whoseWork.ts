import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CompanyBrainRecordId } from "@t3tools/contracts/companyBrain";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { isEmployeeWorkChatId } from "@t3tools/shared/companyTeam";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { resolveCompanyShell } from "../../companyBrain/resolveCompanyProject.ts";
import type * as ProjectService from "../../project/ProjectService.ts";

/** Ids come from names, so two companies can each have a "bea". */
export interface EmployeeRef {
  readonly companyId: ProjectId;
  readonly id: CompanyBrainRecordId;
}

export const isSameEmployee = (one: EmployeeRef | undefined, other: EmployeeRef | undefined) =>
  one !== undefined &&
  other !== undefined &&
  one.id === other.id &&
  one.companyId === other.companyId;

type Projects = Pick<ProjectService.ProjectService["Service"], "getShell">;
type ProjectsError = Effect.Error<ReturnType<Projects["getShell"]>>;

/** Where chats are read. `threads` is the thread service or the store behind it. */
export interface Chats<E> {
  readonly projects: Projects;
  readonly threads: {
    readonly getThreadShell: (
      threadId: ThreadId,
    ) => Effect.Effect<
      Pick<
        OrchestrationV2ThreadShell,
        "bot" | "createdAt" | "lineage" | "memberId" | "projectId"
      > | null,
      E
    >;
    readonly getThreadRecords: (
      threadId: ThreadId,
      fields: ReadonlyArray<never>,
    ) => Effect.Effect<{ readonly thread: Pick<OrchestrationV2AppThread, "launchedFrom"> }, E>;
  };
}

/** An employee's chat can be in a project of their company, such as its codebase. */
export const employeeIn = Effect.fn("Team.employeeIn")(function* (
  projects: Projects,
  projectId: ProjectId,
  id: CompanyBrainRecordId,
): Effect.fn.Return<EmployeeRef, ProjectsError> {
  const company = yield* resolveCompanyShell(projects, projectId);
  return { companyId: Option.isSome(company) ? company.value.id : projectId, id };
});

/**
 * The AI employees whose work a chat is, nearest first: its own, then whoever had it started,
 * however many chats ago and in whatever project. Work someone hands on is still theirs, so their
 * limits go with it.
 */
export const employeesBehind = Effect.fn("Team.employeesBehind")(function* <E>(
  { projects, threads }: Chats<E>,
  threadId: ThreadId,
): Effect.fn.Return<ReadonlyArray<EmployeeRef>, E | ProjectsError> {
  const employees: Array<EmployeeRef> = [];
  const seen = new Set<ThreadId>();
  let next: ThreadId | undefined = threadId;
  while (next !== undefined && !seen.has(next)) {
    seen.add(next);
    const chat: Effect.Success<ReturnType<Chats<E>["threads"]["getThreadShell"]>> =
      yield* threads.getThreadShell(next);
    if (chat === null) break;
    if (chat.bot != null) {
      const employee = yield* employeeIn(projects, chat.projectId, chat.bot);
      if (!employees.some((known) => isSameEmployee(known, employee))) employees.push(employee);
    }
    // A company member's fork of an employee's chat is the member's own.
    if (chat.memberId !== undefined && chat.lineage.relationshipToParent === "fork") break;
    next =
      chat.lineage.parentThreadId ??
      (yield* threads.getThreadRecords(next, [])).thread.launchedFrom?.threadId;
  }
  return employees;
});

/**
 * The employee whose own work a chat is part of: the one T4 starts rounds in, or a task that was
 * given away in one, to whomever. `since` is when it was: they are in another round by now, maybe.
 */
export const roundBehind = Effect.fn("Team.roundBehind")(function* <E>(
  { projects, threads }: Chats<E>,
  threadId: ThreadId,
): Effect.fn.Return<
  { readonly employee: EmployeeRef; readonly since: DateTime.Utc | null } | null,
  E | ProjectsError
> {
  const seen = new Set<ThreadId>();
  let since: DateTime.Utc | null = null;
  let next: ThreadId | undefined = threadId;
  while (next !== undefined && !seen.has(next)) {
    seen.add(next);
    const chat: Effect.Success<ReturnType<Chats<E>["threads"]["getThreadShell"]>> =
      yield* threads.getThreadShell(next);
    if (chat === null) return null;
    if (isEmployeeWorkChatId(next)) {
      return chat.bot == null
        ? null
        : { employee: yield* employeeIn(projects, chat.projectId, chat.bot), since };
    }
    since = chat.createdAt;
    next =
      chat.lineage.parentThreadId ??
      (yield* threads.getThreadRecords(next, [])).thread.launchedFrom?.threadId;
  }
  return null;
});

/**
 * Whether two chats do the work of one agent: they are the same, or the same employee's. In a
 * company member's chat an employee works for the member, so only its own work counts.
 */
export const isSameWork = Effect.fn("Team.isSameWork")(function* <E>(
  chats: Chats<E>,
  threadId: ThreadId,
  otherId: ThreadId | null,
): Effect.fn.Return<boolean, E | ProjectsError> {
  if (otherId === null || otherId === threadId) return otherId === threadId;
  if ((yield* chats.threads.getThreadShell(threadId))?.memberId !== undefined) return false;
  const [employee] = yield* employeesBehind(chats, threadId);
  return (
    employee !== undefined && isSameEmployee(employee, (yield* employeesBehind(chats, otherId))[0])
  );
});
