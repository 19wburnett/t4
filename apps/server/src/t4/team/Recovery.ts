import { CommandId, MessageId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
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
const TRIED_LIMIT = 500;

const BROKE_OFF =
  "The provider broke off before this was finished. Look first at what you already did, so nothing happens twice, then do the rest.";

/** Failures that say nothing about the work itself. */
const PROVIDERS_FAULT: ReadonlySet<string> = new Set([
  "usage_limit",
  "provider_error",
  "transport_error",
]);

/** Starts work again that a provider broke off, so nobody has to write "keep going". */
export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const tasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  /** What was tried again, how often, and when last. */
  const tried = new Map<string, { readonly times: number; readonly at: number }>();

  /** True when the next try is due, and then it counts as made. */
  const isDue = (key: string, failedAt: number, now: number) => {
    const { times, at } = tried.get(key) ?? { times: 0, at: failedAt };
    const wait = LADDER_MS[times];
    if (wait === undefined || now - failedAt > TOO_LATE_MS || now < at + wait) return false;
    if (tried.size >= TRIED_LIMIT) tried.clear();
    tried.set(key, { times: times + 1, at: now });
    return true;
  };

  /** One that started before the server went down goes on by itself. */
  const isLost = ({ enabled, schedule, lastRunStatus, lastRunError }: ScheduledTask) =>
    enabled &&
    lastRunStatus === "failed" &&
    (schedule.type === "fixed_time" || schedule.type === "once") &&
    !(lastRunError ?? "").includes("interrupted by a server restart");

  /**
   * Looks at one idle chat of an employee whose provider can work again. True when something was
   * started, so nothing else starts beside it.
   */
  return Effect.fn("Recovery.resume")(function* (chat: OrchestrationV2ThreadShell) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const day = DateTime.formatIsoDate(DateTime.makeUnsafe(now));
    const { tasks: all } = yield* tasks.list();
    const lost = all.filter((task) => task.threadId === chat.id && isLost(task));
    const retried = new Set<ScheduledTaskId>(lost.map(({ id }) => id));
    for (const { id, lastRunAt, lastRunError, updatedAt } of lost) {
      // One the server slept through leaves only the time it was put off. Otherwise that time also
      // moves when somebody edits the duty, which must not start it.
      const failedAt = lastRunError?.startsWith("Missed a scheduled run") ? updatedAt : lastRunAt;
      if (failedAt === null || !isDue(`${id}:${day}`, Date.parse(failedAt), now)) continue;
      yield* tasks.runNow({ id });
      return true;
    }

    if (
      chat.status !== "failed" ||
      chat.latestRunId === null ||
      chat.latestRunCompletedAt == null ||
      !PROVIDERS_FAULT.has(chat.lastErrorClass ?? "")
    ) {
      return false;
    }
    const { runs } = yield* threads.getThreadRecords(chat.id, ["runs"], {
      runIds: [chat.latestRunId],
    });
    const run = runs[0];
    if (run === undefined) return false;
    const { messages } = yield* threads.getThreadRecords(chat.id, ["messages"], {
      messageRunIds: [run.id],
      messageRoles: ["user"],
    });
    const message = messages.find(({ id }) => id === run.userMessageId);
    if (message === undefined) return false;
    if (message.scheduledTaskId !== undefined && retried.has(message.scheduledTaskId)) return false;
    const text = message.text.startsWith(BROKE_OFF)
      ? message.text
      : `${BROKE_OFF}\n\n${message.text}`.trim();
    if (
      !isDue(`${chat.id}:${day}:${text}`, DateTime.toEpochMillis(chat.latestRunCompletedAt), now)
    ) {
      return false;
    }
    const id = yield* random.uuidV4().pipe(Effect.orDie);
    yield* threads.sendToThread({
      projectId: chat.projectId,
      commandId: CommandId.make(`team:resume:${id}`),
      threadId: chat.id,
      messageId: MessageId.make(`resume:${id}`),
      text,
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
});
