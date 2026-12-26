import { expect, it } from "@effect/vitest";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ScheduledTask, ScheduledTaskListResult } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadNotices from "../ThreadNotices.ts";
import * as DutyAlerts from "./DutyAlerts.ts";

const duty = (changes: Partial<ScheduledTask>) =>
  ({
    id: "task-1",
    title: "Morning check",
    enabled: true,
    threadId: "employee:oak-homes:bea",
    lastRunStatus: "failed",
    lastRunError: "The server was not running.",
    lastRunAt: "2026-12-24T08:00:00.000Z",
    nextRunAt: "2026-12-26T08:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
    ...changes,
  }) as ScheduledTask;

it.effect("says once in the chat that a duty was not done, unless the chat shows it already", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-25T09:00:00Z"));
    const lists = yield* Queue.unbounded<ScheduledTaskListResult>();
    const said = yield* Queue.unbounded<string>();
    const seen = yield* Queue.unbounded<string>();
    const chat = { status: "completed", latestRunRequestedAt: null as DateTime.Utc | null };
    yield* Layer.build(
      DutyAlerts.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              ScheduledTaskService.ScheduledTaskService,
              ScheduledTaskService.ScheduledTaskService.of({
                subscribeList: () =>
                  Stream.fromQueue(lists).pipe(
                    // Asked for the next list, so the one before is dealt with.
                    Stream.rechunk(1),
                    Stream.tap(({ tasks }) => Queue.offer(seen, tasks.at(-1)?.title ?? "")),
                  ),
              } satisfies Partial<
                ScheduledTaskService.ScheduledTaskService["Service"]
              > as unknown as ScheduledTaskService.ScheduledTaskService["Service"]),
            ),
            Layer.succeed(
              ThreadManagementService.ThreadManagementService,
              ThreadManagementService.ThreadManagementService.of({
                getThreadShell: (id) =>
                  Effect.succeed({ id, archivedAt: null, ...chat } as OrchestrationV2ThreadShell),
              } satisfies Partial<
                ThreadManagementService.ThreadManagementService["Service"]
              > as unknown as ThreadManagementService.ThreadManagementService["Service"]),
            ),
            Layer.succeed(ThreadNotices.ThreadNotices, {
              post: ({ message }) => Queue.offer(said, message).pipe(Effect.asVoid),
              isAsking: () => Effect.succeed(false),
            }),
          ),
        ),
      ),
    );
    const list = (...tasks: ReadonlyArray<ScheduledTask>) => Queue.offer(lists, { tasks });
    const fromBefore = duty({ id: "old" as never, updatedAt: "2026-12-25T08:59:00.000Z" });
    const someoneElses = duty({ id: "routine" as never, threadId: "thread-1" as never });
    yield* list(fromBefore, someoneElses, duty({}));
    expect(yield* Queue.take(said)).toBe(
      '"Morning check" was not done. The server was not running.',
    );

    // Paused and started again, moved to nine, renamed, and only then missed again.
    yield* list(duty({ title: "Paused", enabled: false, nextRunAt: null }));
    yield* list(duty({ title: "Started again" }));
    yield* list(duty({ title: "Moved", nextRunAt: "2026-12-26T09:00:00.000Z" }));
    yield* list(duty({ title: "Early check", nextRunAt: "2026-12-26T09:00:00.000Z" }));
    yield* Queue.take(seen).pipe(Effect.repeat({ until: (title) => title === "Early check" }));
    yield* TestClock.setTime(Date.parse("2026-12-26T09:05:00Z"));
    yield* list(duty({ title: "Early check", nextRunAt: "2026-12-27T09:00:00.000Z" }));
    expect(yield* Queue.take(said)).toContain("Early check");

    chat.status = "failed";
    chat.latestRunRequestedAt = DateTime.makeUnsafe("2026-12-27T08:00:01Z");
    yield* list(duty({ lastRunAt: "2026-12-27T08:00:00.000Z", lastRunError: "Provider error" }));
    const later = { title: "Daily report", lastRunAt: "2026-12-27T17:00:00.000Z" };
    yield* list(duty({ id: "task-2" as never, ...later }));
    // The failed turn in between said nothing here.
    expect(yield* Queue.take(said)).toContain("Daily report");
  }).pipe(Effect.scoped),
);
