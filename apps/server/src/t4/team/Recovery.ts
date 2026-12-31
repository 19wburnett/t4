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
const RUNS_BACK = 30;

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
  text.startsWith(BROKE_OFF) ? text.slice(BROKE_OFF.length).trim() : text;

/** A duty, or whatever was asked, is the same thing however often it is tried. */
const keyOf = ({ scheduledTaskId, text }: OrchestrationV2ConversationMessage) =>
  scheduledTaskId === undefined ? `text:${originalText(text)}` : `duty:${scheduledTaskId}`;

/** Starts work again that a provider broke off, so nobody has to write "keep going". */
export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const tasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  /** Chats with something left to start again, and the run after which nothing changed yet. */
  const open = new Map<ThreadId, { readonly runId: RunId | null; readonly lookAt: number }>();

  /**
   * What broke off and was not taken up since. The chat's own history says how often it was tried,
   * so a restart gives nobody more tries. A run the owner stopped did not fail, and once they wrote
   * themselves and got an answer, what came before is settled.
   */
  const brokenOff = Effect.fn("Recovery.brokenOff")(function* (chat: OrchestrationV2ThreadShell) {
    const { runs } = yield* threads.getThreadRecords(chat.id, ["runs"], {
      latestRunLimit: RUNS_BACK,
    });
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
    const found = new Map<string, BrokenOff>();
    for (const run of runs.toSorted((one, other) => one.ordinal - other.ordinal)) {
      const message = messages.find(({ id }) => id === run.userMessageId);
      if (message === undefined) continue;
      const key = keyOf(message);
      if (run.status !== "failed" || run.completedAt === null) {
        if (run.status === "completed" && message.createdBy === "user") found.clear();
        // Done, stopped by the owner, or still going on.
        found.delete(key);
        continue;
      }
      const failure = latestRootProviderFailure(run, turnItems);
      if (failure === null || !PROVIDERS_FAULT.has(failure.class)) {
        found.delete(key);
        continue;
      }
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
    const known = open.get(chat.id);
    if (known === undefined && chat.status !== "failed") return false;
    // Reading the history costs more than a look, and until then nothing in it can come due.
    if (known !== undefined && known.runId === chat.latestRunId && now < known.lookAt) return false;
    let lookAt = Number.POSITIVE_INFINITY;
    for (const one of yield* brokenOff(chat)) {
      const wait = LADDER_MS[one.times - 1];
      if (wait === undefined || now - one.failedAt > TOO_LATE_MS) continue;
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
      if (yield* startAgain(chat, one)) {
        open.set(chat.id, { runId: chat.latestRunId, lookAt: now + MINUTE_MS });
        return true;
      }
    }
    if (chat.status !== "failed" && lookAt === Number.POSITIVE_INFINITY) open.delete(chat.id);
    else open.set(chat.id, { runId: chat.latestRunId, lookAt });
    return false;
  });
});
