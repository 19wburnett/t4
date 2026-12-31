import { MessageId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { CompanyBrainCollectionId } from "@t3tools/contracts/companyBrain";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { EmployeeWorkday } from "@t3tools/contracts/team";
import {
  isEmployeeChatId,
  isTeamLead,
  pausedDuties,
  TEAM_COLLECTION,
} from "@t3tools/shared/companyTeam";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import * as CompanyBrain from "../../companyBrain/CompanyBrain.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ThreadNotices from "../ThreadNotices.ts";
import * as Recovery from "./Recovery.ts";
import * as StandIns from "./StandIns.ts";
import * as Team from "./Team.ts";
import * as TeamWork from "./TeamWork.ts";
import type { EmployeeRef } from "./whoseWork.ts";
import { isMet, isUrgent } from "./workText.ts";

const TEAM = CompanyBrainCollectionId.make(TEAM_COLLECTION);

const LOOK_EVERY = "20 seconds";
/** The rest of a plan is for its owner, who would otherwise find it used up by their employees. */
const MOST_OF_PLAN_PERCENT = 85;
const DAY_STARTS_HOUR = 7;
const DAY_ENDS_HOUR = 19;
/** Late enough that most of what the owner had to say has been said. */
const LEARN_FROM_HOUR = 17;

/** Emails and calls belong in the day of the people who get them. */
export const isWorkingTime = (now: DateTime.Zoned, hours: EmployeeWorkday["hours"]) => {
  const { weekDay, hour } = DateTime.toParts(now);
  return (
    hours === "always" ||
    (weekDay >= 1 && weekDay <= 5 && hour >= DAY_STARTS_HOUR && hour < DAY_ENDS_HOUR)
  );
};

/**
 * How many of a day's rounds may have started by now. Without it they were all used up in the first
 * hours, and whatever came in after that waited until the next day.
 */
export const roundsByNow = (now: DateTime.Zoned, { roundsPerDay, hours }: EmployeeWorkday) => {
  const { hour, minute } = DateTime.toParts(now);
  const passed =
    hours === "always"
      ? (hour + minute / 60) / 24
      : (hour + minute / 60 - DAY_STARTS_HOUR) / (DAY_ENDS_HOUR - DAY_STARTS_HOUR);
  return Math.min(roundsPerDay, 1 + Math.floor(roundsPerDay * Math.max(0, passed)));
};

const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

/**
 * Keeps the AI employees going. What a provider broke off starts again, on another model if it has
 * to. While something on someone's list can be done now, their next round starts by itself, one item
 * at a time and spread over the day. Looking costs a query, so nothing is spent on a model until
 * there is something to do.
 */
export const make = Effect.gen(function* () {
  const brain = yield* CompanyBrain.CompanyBrain;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const team = yield* Team.Team;
  const work = yield* TeamWork.TeamWork;
  const notices = yield* ThreadNotices.ThreadNotices;
  const projects = yield* ProjectService.ProjectService;
  const tasks = yield* ScheduledTaskService.ScheduledTaskService;
  const standIns = yield* StandIns.make;
  const resume = yield* Recovery.make;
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
      message: `Could not go on with the work on the list. ${workChat.lastError ?? "The round ended with an error."} T4 goes on as soon as a provider can.`,
      level: "warning",
    });
  });

  const start = Effect.fn("WorkRounds.start")(function* (
    employee: EmployeeRef,
    round: {
      readonly kind: TeamWork.RoundKind;
      readonly item: TeamWork.WorkItem | null;
      readonly modelSelection: ModelSelection;
    },
  ) {
    const { kind, item, modelSelection } = round;
    const messageId = MessageId.make(`round:${yield* random.uuidV4().pipe(Effect.orDie)}`);
    // Noted first: their briefing reads it when the round begins.
    yield* work.beginRound(employee, { messageId, itemId: item?.id ?? null, kind });
    yield* team
      .startRound({
        projectId: employee.companyId,
        employeeId: employee.id,
        messageId,
        modelSelection,
        text:
          item === null
            ? kind === "learn"
              ? "Look back at today: what were you corrected on, and what should be done differently from now on?"
              : "Plan your day: what brings you closer to your numbers?"
            : [`${kind === "check" ? "Check this finished work: " : ""}${item.title}`, item.note]
                .filter((line) => line !== null)
                .join("\n\n"),
      })
      .pipe(Effect.tapError(() => work.forgetRound(messageId).pipe(Effect.ignore)));
  });

  const look = Effect.fn("WorkRounds.look")(function* (employee: EmployeeRef, now: DateTime.Zoned) {
    const { companyId: projectId, id: employeeId } = employee;
    const record = yield* brain.readRecord({ projectId, collection: TEAM, recordId: employeeId });
    if (pausedDuties(record.fields) !== null) return;
    const desk = yield* team.desk({ projectId, employeeId });
    const { chat, work: workChat } = desk;
    if (chat === null || chat.archivedAt !== null || Team.isBusy(chat)) return;
    if (workChat !== null && Team.isBusy(workChat)) return;
    if (workChat?.status === "failed") {
      yield* tellFailure(chat, workChat);
      // A provider that was signed out says nothing about the item, and used up no round.
      const last = yield* work.lastRound(employee);
      if (last?.failed === false) yield* work.failRound(last.messageId);
    }
    if (!(yield* standIns.settle(employee, desk))) return;
    const settled = (yield* team.desk({ projectId, employeeId })).chat ?? chat;
    if (yield* resume(settled)) return;

    const { workday, roundsToday, kpis } = yield* work.board(employee);
    if (workday.roundsPerDay === 0 || !isWorkingTime(now, workday.hours)) return;
    const { modelSelection } = settled;
    const provider = (yield* providers.getProviders).find(
      ({ instanceId }) => instanceId === modelSelection.instanceId,
    );
    // A hosted agent such as Muse has no tools to keep a list with, so its rounds would not end.
    if (provider?.driver === "agentBridge") return;
    const ofRound = yield* standIns.choose(employee, modelSelection, {
      atPercent: MOST_OF_PLAN_PERCENT,
    });
    if (ofRound === null) return;
    const today = DateTime.toEpochMillis(DateTime.startOf(now, "day"));
    const didToday = (kind: TeamWork.RoundKind) =>
      work
        .lastRoundAt(employee, kind)
        .pipe(Effect.map((at) => at !== null && Date.parse(at) >= today));

    const finished = yield* work.toCheck(employee);
    if (finished !== null) {
      const another = yield* standIns.choose(employee, modelSelection, {
        atPercent: MOST_OF_PLAN_PERCENT,
        another: true,
      });
      return yield* start(employee, {
        kind: "check",
        item: finished,
        modelSelection: another ?? ofRound,
      });
    }

    const isOwnersDay =
      settled.latestUserAuthoredMessageAt != null &&
      DateTime.toEpochMillis(settled.latestUserAuthoredMessageAt) >= today;
    if (
      // What the owner wrote last may still wait for its answer.
      settled.status !== "failed" &&
      DateTime.toParts(now).hour >= LEARN_FROM_HOUR &&
      (isOwnersDay || (yield* work.wasCorrectedToday(employee))) &&
      !(yield* didToday("learn"))
    ) {
      return yield* start(employee, { kind: "learn", item: null, modelSelection: ofRound });
    }

    if (roundsToday >= workday.roundsPerDay) return;
    const item = yield* work.next(employee);
    const isUrgentNow = item !== null && isUrgent(item);
    if (!isUrgentNow && roundsToday >= roundsByNow(now, workday)) return;
    // First thing in the day, or a full list would leave no room for a better idea.
    if (!isUrgentNow && !kpis.every(isMet) && !(yield* didToday("plan"))) {
      return yield* start(employee, { kind: "plan", item: null, modelSelection: ofRound });
    }
    if (item === null) return;
    if (!(yield* work.isStuck(item))) {
      return yield* start(employee, { kind: "work", item, modelSelection: ofRound });
    }
    yield* team.changeItem(item, {
      state: "needs_owner",
      note: `Two rounds in a row changed nothing here. ${item.note ?? ""}`.trim().slice(0, 1_000),
    });
  });

  /** Tells whoever leads the team, once a day, what was planned and did not happen. */
  const closeDay = Effect.fn("WorkRounds.closeDay")(function* (
    companyId: ProjectId,
    now: DateTime.Zoned,
  ) {
    const { records } = yield* brain.listRecords({ projectId: companyId, collection: TEAM });
    const lead = records.find(({ fields }) => isTeamLead(fields));
    if (lead === undefined) return;
    const { chat } = yield* team.desk({ projectId: companyId, employeeId: lead.id });
    if (chat === null || !(yield* work.closeDay(companyId))) return;
    const today = DateTime.toEpochMillis(DateTime.startOf(now, "day"));
    const duties = (yield* tasks.list()).tasks.filter(
      ({ enabled, schedule, projectId, threadId, lastRunAt, updatedAt, lastRunStatus }) =>
        enabled &&
        // The others have no time at which they should have run.
        (schedule.type === "fixed_time" || schedule.type === "once") &&
        projectId === companyId &&
        threadId !== null &&
        isEmployeeChatId(threadId) &&
        (lastRunStatus === "succeeded"
          ? lastRunAt !== null && Date.parse(lastRunAt) >= today
          : lastRunStatus === "failed" && Date.parse(updatedAt) >= today),
    );
    const missed = duties.filter(({ lastRunStatus }) => lastRunStatus === "failed");
    const { done, failed } = yield* work.roundsToday(companyId);
    const uncounted: Array<string> = [];
    for (const { id, title } of records) {
      const { kpis } = yield* work.board({ companyId, id });
      uncounted.push(
        ...kpis.filter(({ value }) => value === null).map(({ name }) => `${title}: ${name}`),
      );
    }
    yield* notices.post({
      threadId: chat.id,
      key: `day:${DateTime.formatIsoDate(now)}`,
      title: "The team's day",
      message: [
        `${duties.length === 0 ? "" : `${duties.length - missed.length} of ${duties.length} duties and `}${done} of ${done + failed} work rounds went through.`,
        ...(missed.length === 0
          ? []
          : [`Not done: ${missed.map(({ title }) => title).join("; ")}.`]),
        ...(uncounted.length === 0 ? [] : [`No number yet: ${uncounted.join("; ")}.`]),
      ].join(" "),
      level: missed.length === 0 ? "info" : "warning",
    });
  });

  return Effect.gen(function* () {
    const now = yield* localNow;
    yield* work.wake(now);
    const companies = (yield* projects.listShells()).filter(({ isCompany }) => isCompany === true);
    const everyone: Array<EmployeeRef> = [];
    for (const { id: companyId } of companies) {
      const { records } = yield* brain
        .listRecords({ projectId: companyId, collection: TEAM })
        .pipe(Effect.orElseSucceed(() => ({ records: [] })));
      everyone.push(...records.map(({ id }) => ({ companyId, id })));
    }
    yield* Effect.forEach(
      everyone,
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
    const { hour, weekDay } = DateTime.toParts(now);
    if (hour >= DAY_ENDS_HOUR && weekDay >= 1 && weekDay <= 5) {
      for (const companyId of new Set(everyone.map((employee) => employee.companyId))) {
        yield* closeDay(companyId, now).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("t4.team-day-not-closed", { companyId, cause }),
          ),
        );
      }
    }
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
