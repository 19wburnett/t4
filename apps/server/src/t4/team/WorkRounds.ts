import { MessageId } from "@t3tools/contracts/baseSchemas";
import { CompanyBrainCollectionId } from "@t3tools/contracts/companyBrain";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { EmployeeWorkday } from "@t3tools/contracts/team";
import { pausedDuties, TEAM_COLLECTION } from "@t3tools/shared/companyTeam";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import * as CompanyBrain from "../../companyBrain/CompanyBrain.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ThreadNotices from "../ThreadNotices.ts";
import * as Team from "./Team.ts";
import * as TeamWork from "./TeamWork.ts";
import type { EmployeeRef } from "./whoseWork.ts";
import { isMet } from "./workText.ts";

const TEAM = CompanyBrainCollectionId.make(TEAM_COLLECTION);

const LOOK_EVERY = "20 seconds";
/** The rest of a plan is for its owner, who would otherwise find it used up by their employees. */
const MOST_OF_PLAN_PERCENT = 85;
const AFTER_FAILURE_MS = 30 * 60_000;

/** Emails and calls belong in the day of the people who get them. */
export const isWorkingTime = (now: DateTime.Zoned, hours: EmployeeWorkday["hours"]) => {
  const { weekDay, hour } = DateTime.toParts(now);
  return hours === "always" || (weekDay >= 1 && weekDay <= 5 && hour >= 7 && hour < 19);
};

const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

/**
 * Keeps the AI employees going. While something on someone's list can be done now, their next round
 * starts by itself, one item at a time. Looking costs a query, so nothing is spent on a model until
 * there is something to do.
 */
export const make = Effect.gen(function* () {
  const brain = yield* CompanyBrain.CompanyBrain;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const team = yield* Team.Team;
  const work = yield* TeamWork.TeamWork;
  const notices = yield* ThreadNotices.ThreadNotices;
  const random = yield* SecureRandom.SecureRandom;
  /** The rounds whose failure their chat has told about. */
  const toldOf = new Set<string>();

  /** Nobody looks into the chat they work in, so a provider that is signed out shows in theirs. */
  const tellFailure = Effect.fn("WorkRounds.tellFailure")(function* (
    chat: OrchestrationV2ThreadShell,
    workChat: OrchestrationV2ThreadShell,
  ) {
    const failed = workChat.latestRunId;
    if (failed === null || toldOf.has(failed)) return;
    toldOf.add(failed);
    yield* notices.post({
      threadId: chat.id,
      key: "round-failed",
      title: "Could not go on",
      message: `Could not go on with the work on the list. ${workChat.lastError ?? "The round ended with an error."} T4 tries again every half hour.`,
      level: "warning",
    });
  });

  const start = Effect.fn("WorkRounds.start")(function* (
    employee: EmployeeRef,
    item: TeamWork.WorkItem | null,
  ) {
    const messageId = MessageId.make(`round:${yield* random.uuidV4().pipe(Effect.orDie)}`);
    // Noted first: their briefing reads it when the round begins.
    yield* work.beginRound(employee, { messageId, itemId: item?.id ?? null });
    yield* team
      .startRound({
        projectId: employee.companyId,
        employeeId: employee.id,
        messageId,
        text:
          item === null
            ? "Nothing on your list can be done now, and you have not reached your numbers. Plan what comes next."
            : [item.title, item.note].filter((line) => line !== null).join("\n\n"),
      })
      .pipe(Effect.tapError(() => work.forgetRound(messageId).pipe(Effect.ignore)));
  });

  const look = Effect.fn("WorkRounds.look")(function* (employee: EmployeeRef, now: DateTime.Zoned) {
    const { companyId: projectId, id: employeeId } = employee;
    const record = yield* brain.readRecord({ projectId, collection: TEAM, recordId: employeeId });
    if (pausedDuties(record.fields) !== null) return;
    const { chat, work: workChat } = yield* team.desk({ projectId, employeeId });
    if (chat === null || chat.archivedAt !== null || Team.isBusy(chat)) return;
    if (workChat !== null) {
      if (Team.isBusy(workChat)) return;
      if (workChat.status === "failed") {
        yield* tellFailure(chat, workChat);
        // A provider that was signed out says nothing about the item, and used up no round.
        const last = yield* work.lastRound(employee);
        if (last?.failed === false) yield* work.failRound(last.messageId);
      }
      const ended = workChat.latestRunCompletedAt;
      const nowMs = DateTime.toEpochMillis(now);
      if (
        (workChat.usageLimitResetAt != null && Date.parse(workChat.usageLimitResetAt) > nowMs) ||
        (workChat.status === "failed" &&
          ended != null &&
          nowMs - DateTime.toEpochMillis(ended) < AFTER_FAILURE_MS)
      ) {
        return;
      }
    }
    const { workday, roundsToday, kpis } = yield* work.board(employee);
    if (roundsToday >= workday.roundsPerDay || !isWorkingTime(now, workday.hours)) return;
    const provider = (yield* providers.getProviders).find(
      ({ instanceId }) => instanceId === chat.modelSelection.instanceId,
    );
    // A hosted agent such as Muse has no tools to keep a list with, so its rounds would not end.
    if (
      provider?.driver === "agentBridge" ||
      exhaustedUsageWindow(
        provider,
        DateTime.toEpochMillis(now),
        chat.modelSelection.model,
        MOST_OF_PLAN_PERCENT,
      ) !== undefined
    ) {
      return;
    }
    const item = yield* work.next(employee);
    if (item !== null) {
      if (!(yield* work.isStuck(item))) return yield* start(employee, item);
      yield* team.changeItem(item, {
        state: "needs_owner",
        note: `Two rounds in a row changed nothing here. ${item.note ?? ""}`.trim().slice(0, 1_000),
      });
      return;
    }
    if (kpis.every(isMet)) return;
    const planned = yield* work.lastPlannedAt(employee);
    const today = DateTime.toEpochMillis(DateTime.startOf(now, "day"));
    if (planned === null || Date.parse(planned) < today) yield* start(employee, null);
  });

  return Effect.gen(function* () {
    const now = yield* localNow;
    yield* work.wake(now);
    yield* Effect.forEach(
      yield* work.atWork,
      (employee) =>
        look(employee, now).pipe(
          // Their file or their company was deleted by hand. There is nobody to send to work.
          Effect.catchTags({
            CompanyBrainError: (error) =>
              error.reason === "unknown_record" || error.reason === "unknown_collection"
                ? Effect.void
                : Effect.fail(error),
            TeamError: (error) =>
              error.reason === "not_a_company" || error.reason === "unknown_employee"
                ? Effect.void
                : Effect.fail(error),
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("t4.work-round-not-started", { employeeId: employee.id, cause }),
          ),
        ),
      { discard: true },
    );
  }).pipe(Effect.withSpan("WorkRounds.tick"));
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tick = yield* make;
    yield* forkParked(
      tick.pipe(
        Effect.catchCause((cause) => Effect.logWarning("t4.work-rounds-failed", { cause })),
        Effect.repeat(Schedule.spaced(LOOK_EVERY)),
      ),
    );
  }),
);
