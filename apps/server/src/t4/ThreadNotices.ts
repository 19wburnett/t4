import { CommandId, RuntimeRequestId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { T4NoticeAction } from "@t3tools/contracts/t4Notice";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

export interface ThreadNotice {
  readonly threadId: ThreadId;
  /** Names the notice within its turn. Posting it again changes the one already shown. */
  readonly key: string;
  /** Picks the turn that ran then, however long the chat has gone on. The latest by default. */
  readonly at?: DateTime.Utc;
  readonly title: string;
  readonly message: string;
  readonly level: "info" | "warning" | "error";
  /**
   * While it asks for a decision, the chat counts as waiting for an approval in every list and for
   * phone notifications. Posting the notice again without one ends that.
   */
  readonly action?: T4NoticeAction;
}

/** Shows T4's own notices in a chat, in every client that shows the chat. */
export class ThreadNotices extends Context.Service<
  ThreadNotices,
  {
    /** Best effort: a notice that cannot be shown never fails what it is about. */
    readonly post: (notice: ThreadNotice) => Effect.Effect<void>;
    /** Whether the chat still counts as waiting for the decision this notice asks for. */
    readonly isAsking: (threadId: ThreadId, key: string) => Effect.Effect<boolean>;
  }
>()("t3/t4/ThreadNotices") {}

const signalOf = (key: string) => `t4:${key}`;

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;

  const post = Effect.fn("ThreadNotices.post")(
    function* ({ threadId, key, at, title, message, level, action }: ThreadNotice) {
      const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
      const run = runs.findLast(
        ({ providerThreadId, startedAt }) =>
          providerThreadId !== null &&
          (at === undefined || (startedAt !== null && DateTime.isLessThanOrEqualTo(startedAt, at))),
      );
      if (run === undefined) return;
      const now = yield* DateTime.now;
      const signal = signalOf(key);
      const requestId = RuntimeRequestId.make(signal);
      const asks = action?._tag === "decide" || action?._tag === "answer";
      const { runtimeRequests } = yield* projections.getThreadRecords(
        threadId,
        ["runtimeRequests"],
        { runtimeRequestStatuses: ["pending"], keptRequestsOnly: true },
      );
      const asked = runtimeRequests.find(({ id }) => id === requestId);
      // Lists name one request per chat. When another one ends, that one is written again, or every
      // device would go on counting the one that ended.
      const left =
        asks || asked === undefined
          ? undefined
          : runtimeRequests
              .filter(({ id }) => id !== requestId)
              .toSorted(
                (one, other) =>
                  DateTime.toEpochMillis(other.createdAt) - DateTime.toEpochMillis(one.createdAt),
              )[0];
      const commandId = CommandId.make(
        `command:t4-notice:${run.id}:${key}:${DateTime.toEpochMillis(now)}`,
      );
      const base = {
        threadId,
        runId: run.id,
        ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
      };
      yield* eventSink.write({
        events: [
          {
            ...base,
            id: yield* ids.allocate.event({ threadId, commandId }),
            type: "turn-item.updated",
            payload: {
              id: ids.derive.runSignalTurnItem({ runId: run.id, signal }),
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position.
              ordinal: 0,
              status: "completed",
              title,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              message,
              level,
              ...(action === undefined ? {} : { t4Action: action }),
            },
          },
          ...(run.rootNodeId === null || !(asks || asked !== undefined)
            ? []
            : [
                {
                  ...base,
                  id: yield* ids.allocate.event({ threadId, commandId }),
                  type: "runtime-request.updated" as const,
                  payload: {
                    id: requestId,
                    nodeId: run.rootNodeId,
                    providerTurnId: null,
                    nativeRequestRef: null,
                    // Clients count this kind as an approval and leave showing it to the notice.
                    // One to be answered by message outlives its run and a restart.
                    kind: "dynamic_tool_call" as const,
                    responseCapability: { type: "message" as const },
                    status: asks ? ("pending" as const) : ("resolved" as const),
                    createdAt: asked?.createdAt ?? now,
                    resolvedAt: asks ? null : now,
                  },
                },
              ]),
          ...(left === undefined
            ? []
            : [
                {
                  ...base,
                  nodeId: left.nodeId,
                  id: yield* ids.allocate.event({ threadId, commandId }),
                  type: "runtime-request.updated" as const,
                  payload: { ...left, createdAt: now },
                },
              ]),
        ],
      });
    },
    (effect, { threadId, key }) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("t4.thread-notice-failed", {
            threadId,
            key,
            cause: Predicate.hasProperty(cause, "_tag") ? cause._tag : "unknown",
          }),
        ),
      ),
  );
  const isAsking = (threadId: ThreadId, key: string) =>
    projections.getRuntimeRequest(threadId, RuntimeRequestId.make(signalOf(key))).pipe(
      Effect.map((request) => request?.status === "pending"),
      Effect.orElseSucceed(() => false),
    );

  return ThreadNotices.of({ post, isAsking });
});

export const layer = Layer.effect(ThreadNotices, make);
