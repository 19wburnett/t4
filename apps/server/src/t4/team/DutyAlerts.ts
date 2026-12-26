import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { isEmployeeChatId } from "@t3tools/shared/companyTeam";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadNotices from "../ThreadNotices.ts";

/**
 * Says in an employee's chat when a duty was not done and nothing there shows it: their provider was
 * signed out, or the server was off at that time. A turn that fails says so by itself.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tasks = yield* ScheduledTaskService.ScheduledTaskService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const notices = yield* ThreadNotices.ThreadNotices;
    const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
    /** Each duty as it was last seen. */
    const known = new Map<ScheduledTask["id"], ScheduledTask>();

    /**
     * Whether it failed since. One the server was off for leaves no time of its own: it only moves
     * the next one on, once that has passed. Pausing or rescheduling a duty moves it too, but not
     * from a time that has passed.
     */
    const failedSince = (before: ScheduledTask | undefined, duty: ScheduledTask, nowMs: number) =>
      before === undefined
        ? // From before this start, it was told then.
          Date.parse(duty.updatedAt) >= startedAt
        : duty.lastRunAt !== before.lastRunAt ||
          duty.lastRunError !== before.lastRunError ||
          (before.nextRunAt !== null &&
            duty.nextRunAt !== before.nextRunAt &&
            Date.parse(before.nextRunAt) <= nowMs);

    const tell = Effect.fn("DutyAlerts.tell")(function* (duty: ScheduledTask) {
      if (duty.threadId === null) return;
      const chat = yield* threads
        .getThreadShell(duty.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (chat === null || chat.archivedAt !== null) return;
      const failedThere =
        chat.status === "failed" &&
        chat.latestRunRequestedAt != null &&
        duty.lastRunAt !== null &&
        DateTime.toEpochMillis(chat.latestRunRequestedAt) >= Date.parse(duty.lastRunAt);
      if (failedThere) return;
      yield* notices.post({
        threadId: chat.id,
        key: `duty:${duty.id}`,
        title: "Duty not done",
        message: `"${duty.title}" was not done. ${duty.lastRunError ?? "It could not be started."}`,
        level: "warning",
      });
    });

    yield* tasks.subscribeList().pipe(
      Stream.runForEach(({ tasks: all }) =>
        Effect.gen(function* () {
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          for (const duty of all) {
            if (duty.threadId === null || !isEmployeeChatId(duty.threadId)) continue;
            const before = known.get(duty.id);
            known.set(duty.id, duty);
            if (duty.enabled && duty.lastRunStatus === "failed" && failedSince(before, duty, nowMs))
              yield* tell(duty);
          }
        }),
      ),
      Effect.catchCause((cause) => Effect.logWarning("t4.duty-alerts-stopped", { cause })),
      Effect.forkScoped,
    );
  }),
);
