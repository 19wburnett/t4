import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";

const MINUTE_MS = 60_000;
/** How long after each failure it is tried again. After the last one, the owner decides. */
const LADDER_MS = [5 * MINUTE_MS, 15 * MINUTE_MS, 30 * MINUTE_MS];
/** Older than this, a duty or a question has lost its point. */
const TOO_LATE_MS = 12 * 60 * MINUTE_MS;
/** What broke off longer than this before the server started, somebody has dealt with by now. */
const BEFORE_START_MS = 60 * MINUTE_MS;
/** Enough for half a busy day: a try that is out of sight would be allowed once more. */
const RUNS_BACK = 150;

const BROKE_OFF =
  "The provider broke off before this was finished. Look first at what you already did, so nothing happens twice, then do the rest.";

/** Failures that say nothing about the work itself. */
const PROVIDERS_FAULT: ReadonlySet<string> = new Set([
  "usage_limit",
  "provider_error",
  "transport_error",
]);

interface BrokenOff {
  readonly message: OrchestrationV2ConversationMessage;
  readonly run: OrchestrationV2Run;
  readonly failedAt: number;
  /** How often the same thing broke off, this time included. */
  readonly times: number;
}

const originalText = (text: string) =>
  (text.startsWith(BROKE_OFF) ? text.slice(BROKE_OFF.length) : text).trim();

/** Starts work again that a provider broke off, so nobody has to write "keep going". */
export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const tasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
  /** The run up to which a chat's history was read, and when something in it comes due. */
  const read = new Map<ThreadId, { readonly runId: RunId | null; readonly lookAt: number }>();

  /**
   * What broke off and was not taken up since. The chat's own history says how often it was tried,
   * so a restart gives nobody more tries. A run the owner stopped did not fail, and once they wrote
   * themselves and got an answer, what came before is settled.
   */
  const brokenOff = Effect.fn("Recovery.brokenOff")(function* (
    chat: OrchestrationV2ThreadShell,
    now: number,
  ) {
    const { runs } = yield* threads.getThreadRecords(chat.id, ["runs"], {
      latestRunLimit: RUNS_BACK,
    });
    const isWorthALook = runs.some(
      ({ status, completedAt }) =>
        status === "failed" &&
        completedAt !== null &&
        now - DateTime.toEpochMillis(completedAt) <= TOO_LATE_MS,
    );
    if (!isWorthALook) return [];
    const runIds = runs.map(({ id }) => id);
    const { messages, turnItems } = yield* threads.getThreadRecords(
      chat.id,
      ["messages", "turnItems"],
      {
        messageRunIds: runIds,
        messageRoles: ["user"],
        turnItemRunIds: runIds,
        turnItemTypes: ["error"],
        turnItemStatuses: ["failed"],
      },
    );
    const webhooks = new Set(
      (yield* tasks.list()).tasks
        .filter(({ schedule }) => schedule.type === "webhook")
        .map(({ id }) => id),
    );
    /** The same thing however often it is tried. Each delivery to a webhook is one of its own. */
    const keyOf = ({ scheduledTaskId, text }: OrchestrationV2ConversationMessage) =>
      scheduledTaskId === undefined || webhooks.has(scheduledTaskId)
        ? JSON.stringify([scheduledTaskId ?? null, originalText(text)])
        : scheduledTaskId;
    const found = new Map<string, BrokenOff>();
    const ofDuties = new Set<RunId>();
    for (const run of runs.toSorted((one, other) => one.ordinal - other.ordinal)) {
      // "Continue where you left off" goes on with what broke off, whatever its own text says.
      const continues =
        run.usageLimitContinuationOfRunId ??
        run.manualContinuationOfRunId ??
        run.restartContinuationOfRunId;
      const continued = [...found.values()].find((one) => one.run.id === continues);
      const ownMessage = messages.find(({ id }) => id === run.userMessageId);
      const message = continued?.message ?? ownMessage;
      if (message === undefined) continue;
      const isOfDuty =
        message.scheduledTaskId !== undefined ||
        (continues !== undefined && ofDuties.has(continues));
      if (isOfDuty) ofDuties.add(run.id);
      const key = keyOf(message);
      if (run.status !== "failed" || run.completedAt === null) {
        // They may also have written while something else was going on. A duty is in the owner's
        // name too, but they did not write it, and neither did a server continuation.
        const ownerWrote = [
          ...(ownMessage === undefined ? [] : [ownMessage]),
          ...messages.filter(({ runId }) => runId === run.id),
        ].some(
          ({ createdBy, scheduledTaskId }) => createdBy === "user" && scheduledTaskId === undefined,
        );
        if (run.status === "completed" && ownerWrote) found.clear();
        // Done, stopped by the owner, or still going on.
        found.delete(key);
        continue;
      }
      const failure = latestRootProviderFailure(run, turnItems);
      if (failure === null || !PROVIDERS_FAULT.has(failure.class)) {
        found.delete(key);
        continue;
      }
      // A bare "continue" of a duty would go on in the main conversation, with other work.
      if (isOfDuty && message.scheduledTaskId === undefined) continue;
      const failedAt = DateTime.toEpochMillis(run.completedAt);
      const before = found.get(key);
      // Yesterday's failures of a daily duty say nothing about today's.
      const isSameTry = before !== undefined && failedAt - before.failedAt <= TOO_LATE_MS;
      found.set(key, { message, run, failedAt, times: isSameTry ? before.times + 1 : 1 });
    }
    return [...found.values()];
  });

  const startAgain = Effect.fn("Recovery.startAgain")(function* (
    chat: OrchestrationV2ThreadShell,
    { message }: BrokenOff,
  ) {
    if (message.scheduledTaskId !== undefined) {
      const duty = (yield* tasks.list()).tasks.find(({ id }) => id === message.scheduledTaskId);
      // Deleted or switched off since, or about to come round by itself.
      if (duty === undefined || !duty.enabled || duty.schedule.type === "interval") return false;
      if (duty.schedule.type !== "webhook") {
        // It runs in another chat now, and this one would never show that it did.
        if (duty.threadId !== chat.id) return false;
        // The owner moved it to later today, and then it runs by itself.
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        if (duty.nextRunAt !== null && Date.parse(duty.nextRunAt) - now < TOO_LATE_MS) return false;
        yield* tasks.runNow({ id: duty.id });
        return true;
      }
    }
    const id = yield* random.uuidV4().pipe(Effect.orDie);
    yield* threads.sendToThread({
      projectId: chat.projectId,
      commandId: CommandId.make(`team:resume:${id}`),
      threadId: chat.id,
      messageId: MessageId.make(`resume:${id}`),
      text: `${BROKE_OFF}\n\n${originalText(message.text)}`.trim(),
      attachments: message.attachments,
      // Whoever asked still gets the answer.
      ...(message.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
      ...(message.linkedSender === undefined ? {} : { linkedSender: message.linkedSender }),
      ...(message.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: message.scheduledTaskId, freshContext: true }),
      mode: "queue",
      createdBy: "agent",
      creationSource: "server",
    });
    return true;
  });

  /**
   * Looks at one idle chat of an employee whose provider can work again. True when something was
   * started, so nothing else starts beside it.
   */
  return Effect.fn("Recovery.resume")(function* (chat: OrchestrationV2ThreadShell) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const known = read.get(chat.id);
    // Reading the history costs more than a look, so it is read once after each run. How the last
    // one ended is not enough: a duty that went well hides one that broke off just before.
    if (known !== undefined && known.runId === chat.latestRunId && now < known.lookAt) return false;
    let lookAt = Number.POSITIVE_INFINITY;
    for (const one of yield* brokenOff(chat, now)) {
      const wait = LADDER_MS[one.times - 1];
      if (
        wait === undefined ||
        now - one.failedAt > TOO_LATE_MS ||
        one.failedAt < startedAt - BEFORE_START_MS
      ) {
        continue;
      }
      // T3 waits for the limit to end by itself, as long as the chat stays with that provider.
      if (
        chat.limitRecovery?.autoResume === true &&
        chat.limitRecovery.runId === one.run.id &&
        one.run.providerInstanceId === chat.modelSelection.instanceId
      ) {
        continue;
      }
      if (now < one.failedAt + wait) {
        lookAt = Math.min(lookAt, one.failedAt + wait);
        continue;
      }
      // Noted first: until its run shows up here, starting it once more could do it twice.
      read.set(chat.id, { runId: chat.latestRunId, lookAt: Number.POSITIVE_INFINITY });
      if (yield* startAgain(chat, one)) return true;
    }
    read.set(chat.id, { runId: chat.latestRunId, lookAt });
    return false;
  });
});
