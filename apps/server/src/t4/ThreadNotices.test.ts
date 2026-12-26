import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { DecisionItemId } from "@t3tools/contracts/decisionQueue";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { subagentUserWait } from "@t3tools/shared/agentAwareness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRuntimeRecovery from "../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadNotices from "./ThreadNotices.ts";

const layerTest = Layer.merge(ThreadNotices.layer, ProviderRuntimeRecovery.layer).pipe(
  Layer.provideMerge(EventSink.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      EffectOutbox.layer,
      IdAllocator.layer,
    ),
  ),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(NodeCrypto.layerSecureRandom),
);

const threadId = ThreadId.make("employee:oak-homes:bea");
const parentThreadId = ThreadId.make("thread-parent");
const runId = RunId.make("run-1");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

/** A chat an agent started for a task, whose one turn is over. */
const finishedChat = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  yield* projections.apply({
    id: EventId.make("event-thread"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make("oak-homes"),
      title: "Bea",
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: parentThreadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  yield* projections.apply({
    id: EventId.make("event-run"),
    type: "run.created",
    threadId,
    runId,
    occurredAt: now,
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      providerThreadId: ProviderThreadId.make("session-1"),
      userMessageId: MessageId.make("message-1"),
      rootNodeId: NodeId.make("node-1"),
      activeAttemptId: null,
      status: "completed",
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
});

it.effect("a chat waits for the owner until the decision is made, also through a restart", () =>
  Effect.gen(function* () {
    yield* finishedChat;
    const notices = yield* ThreadNotices.ThreadNotices;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const shell = projections.getThreadShell(threadId).pipe(Effect.map((thread) => thread!));
    const notice = {
      threadId,
      key: "dec-1",
      title: "Waiting for your OK",
      message: "Send an email?",
      level: "info",
    } as const;
    yield* notices.post({ ...notice, key: "connect:google", title: "Connect Google" });
    expect((yield* shell).pendingRuntimeRequest).toBeNull();

    yield* notices.post({
      ...notice,
      action: { _tag: "decide", decisionId: DecisionItemId.make("dec-1") },
    });
    yield* (yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService).recover;
    const waiting = yield* shell;
    expect(waiting.pendingRuntimeRequest).toMatchObject({ kind: "dynamic_tool_call" });
    // The chat it works for shows it too, although the task itself is over.
    expect(subagentUserWait(waiting)).toMatchObject({ waitsForInput: false, kept: true });
    expect(yield* notices.isAsking(threadId, "dec-1")).toBe(true);
    // It holds up nothing in the chat: whoever asks what the agent waits for does not see it.
    const { runtimeRequests } = yield* projections.getThreadRecords(threadId, ["runtimeRequests"]);
    expect(runtimeRequests).toEqual([]);

    // What the agent asks meanwhile is not hidden by it.
    const question = {
      id: RuntimeRequestId.make("question-1"),
      nodeId: NodeId.make("node-1"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      responseCapability: { type: "message" },
      createdAt: DateTime.makeUnsafe(0),
      resolvedAt: null,
    } as const;
    const asks = (status: "pending" | "resolved") =>
      projections.apply({
        id: EventId.make(`event-question-${status}`),
        type: "runtime-request.updated",
        threadId,
        nodeId: question.nodeId,
        occurredAt: question.createdAt,
        payload: { ...question, status },
      });
    yield* asks("pending");
    expect((yield* shell).pendingRuntimeRequest?.kind).toBe("user_input");
    yield* asks("resolved");
    expect((yield* shell).pendingRuntimeRequest?.kind).toBe("dynamic_tool_call");

    // A chat names its newest request. When an older one ends, that has to show there too.
    yield* TestClock.adjust("1 minute");
    const newer = { _tag: "decide", decisionId: DecisionItemId.make("dec-2") } as const;
    yield* notices.post({ ...notice, key: "dec-2", action: newer });
    const both = (yield* shell).pendingRuntimeRequest;
    yield* TestClock.adjust("1 minute");
    yield* notices.post({ ...notice, title: "Done", message: "Approved and done." });
    const one = (yield* shell).pendingRuntimeRequest;
    expect(one?.id).toBe(both?.id);
    expect(one?.createdAt).not.toEqual(both?.createdAt);
    expect(yield* notices.isAsking(threadId, "dec-1")).toBe(false);

    yield* notices.post({ ...notice, key: "dec-2", title: "Declined", message: "Declined." });
    expect((yield* shell).pendingRuntimeRequest).toBeNull();
  }).pipe(Effect.provide(layerTest)),
);
