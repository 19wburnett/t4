import type {
  BoundaryPolicyScope,
  DecisionItem,
  DecisionItemId,
  DecisionResolution,
} from "@t3tools/contracts/decisionQueue";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as AgentRequests from "../../../t4/AgentRequests.ts";
import * as ConnectorGuard from "../../../t4/connectors/ConnectorGuard.ts";
import * as PolicyKernelService from "../../../t4/policy/PolicyKernelService.ts";
import { isSameWork } from "../../../t4/team/whoseWork.ts";
import { callersChats, callersWork } from "../../callersWork.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { callerLabel } from "../companyChannels/handlers.ts";
import { DecisionQueueToolkit } from "./tools.ts";

const mapKernelError = (error: PolicyKernelService.PolicyKernelError) => {
  switch (error._tag) {
    case "PolicyBlockedError":
      return new OrchestratorMcpFailure({ code: "capability_denied", message: error.message });
    case "PolicyValidationError":
    case "DecisionPayloadHashMismatchError":
      return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
    case "PolicyNotFoundError":
    case "DecisionNotFoundError":
      return new OrchestratorMcpFailure({ code: "task_not_found", message: error.message });
    case "DecisionNotPendingError":
    case "DecisionNotApprovedError":
    case "DecisionAlreadyExecutedError":
      return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
    case "DecisionQueueStorageError":
    case "DecisionQueueDecodeError":
      return new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
  }
};

const resolveScopedCompanyId = Effect.fn("mcp.decisionQueue.resolveScopedCompanyId")(function* (
  requestedCompanyId: string | undefined,
  requestedScope: BoundaryPolicyScope | undefined,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) {
    return requestedCompanyId ?? null;
  }
  const caller = yield* loadCaller();
  const threadCompanyId = caller.caller?.projectId ?? null;
  if (requestedScope === "personal") {
    return null;
  }
  if (
    requestedCompanyId !== undefined &&
    threadCompanyId !== null &&
    requestedCompanyId !== threadCompanyId
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "A thread can only query or submit decisions for its own company.",
    });
  }
  return requestedCompanyId ?? threadCompanyId;
});

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/** A decision the caller asked for, itself or as the same AI employee in another chat. */
const findOwnDecision = Effect.fn("mcp.decisionQueue.findOwnDecision")(function* (input: {
  readonly decisionId: DecisionItemId;
  readonly actorAgent?: string | undefined;
}) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const kernel = yield* PolicyKernelService.PolicyKernelService;
  const found = yield* kernel
    .getDecision({ decisionId: input.decisionId, viewerRole: "agent" })
    .pipe(Effect.mapError(mapKernelError));
  if (Option.isNone(found)) {
    return yield* new OrchestratorMcpFailure({
      code: "task_not_found",
      message: `Decision ${input.decisionId} was not found.`,
    });
  }
  const decision = found.value;
  if (scope.thread !== undefined) {
    const chats = yield* callersChats({
      threads: yield* ThreadManagementService.ThreadManagementService,
    });
    const isTheirs = yield* isSameWork(chats, scope.thread.threadId, decision.sourceThreadId).pipe(
      Effect.mapError(unavailable),
    );
    if (!isTheirs) return yield* refused("A thread can only inspect decisions that it submitted.");
  } else {
    const expectedActor = input.actorAgent ?? scope.client?.label;
    if (expectedActor !== undefined && decision.actorAgent !== expectedActor) {
      return yield* refused("An agent can only inspect decisions that it submitted.");
    }
  }
  return decision.status === "pending"
    ? {
        ...decision,
        next: "It waits for the user. When they write that it should go ahead, call t4_decision_settle with how ask_here: they approve it in this chat.",
      }
    : decision;
});

/**
 * The owner answered a request in the chat. T4 does what it keeps; the rest is for the agent, and
 * this says so, but only for an answer given here. Any other one reaches the agent as a message.
 */
const answerHere = Effect.fn("mcp.decisionQueue.answerHere")(function* (
  decision: DecisionItem,
  resolution: DecisionResolution,
) {
  if (ConnectorGuard.holdsCall(decision)) {
    yield* (yield* ConnectorGuard.ConnectorGuard)
      .answerKept(decision, resolution)
      .pipe(
        Effect.mapError(
          ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
        ),
      );
    return undefined;
  }
  return yield* (yield* PolicyKernelService.PolicyKernelService)
    .resolveDecision({ decisionId: decision.id, resolution, decidedBy: "owner" })
    .pipe(
      Effect.flatMap((yield* AgentRequests.AgentRequests).close),
      Effect.as(
        resolution === "approved"
          ? "The user approved it just now. T4 does not do this one, so do it yourself."
          : undefined,
      ),
      Effect.catchTags({
        DecisionNotPendingError: () =>
          Effect.succeed(
            "The user had already answered it in T4. That answer reaches the chat that asked as a message, so do nothing about it here.",
          ),
      }),
      Effect.mapError(mapKernelError),
    );
});

export const layer = McpToolAccess.toLayer(DecisionQueueToolkit, {
  t4_policy_check: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const companyId = yield* resolveScopedCompanyId(input.companyId, input.scope);
      const effectiveScope: BoundaryPolicyScope =
        input.scope ?? (companyId === null ? "personal" : "company");
      const kernel = yield* PolicyKernelService.PolicyKernelService;
      return yield* kernel
        .evaluateAction({
          scope: effectiveScope,
          companyId: effectiveScope === "personal" ? null : companyId,
          targetKind: input.targetKind,
          targetId: input.targetId,
          operation: input.operation ?? "write",
          involvesFileSharing: input.involvesFileSharing ?? false,
        })
        .pipe(Effect.mapError(mapKernelError));
    }),
  ),

  t4_decision_request: McpToolAccess.writesWithCapability((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      // T4 asks about the call itself as well, so the owner would have to approve it twice.
      if (
        scope.thread !== undefined &&
        (input.targetKind === "connector" || input.targetKind === "channel")
      ) {
        return yield* refused(
          "Make the call with t3_connector_call instead. It is safe: nothing goes out before the user approves it. T4 asks them by itself, with the exact text, and does it after their yes.",
        );
      }
      const companyId = yield* resolveScopedCompanyId(input.companyId, undefined);
      const actorAgent = input.actorAgent ?? (yield* callerLabel(yield* loadCaller()));
      const kernel = yield* PolicyKernelService.PolicyKernelService;
      const decision = yield* kernel
        .enqueueDecision({
          kind: input.kind,
          companyId,
          actorAgent,
          sourceThreadId: scope.thread?.threadId ?? null,
          targetKind: input.targetKind,
          targetId: input.targetId,
          targetLabel: input.targetLabel,
          summary: input.summary,
          proposedAction: input.proposedAction,
          payloadPreview: input.payloadPreview,
          ...(input.payload === undefined ? {} : { payload: input.payload }),
          ...(input.privateContent === undefined ? {} : { privateContent: input.privateContent }),
          ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
        })
        .pipe(Effect.mapError(mapKernelError));
      yield* (yield* AgentRequests.AgentRequests).show(decision);
      return {
        id: decision.id,
        status: decision.status,
        payloadHash: decision.payloadHash,
        createdAt: decision.createdAt,
      };
    }),
  ),

  t4_decision_status: McpToolAccess.reads((input) => findOwnDecision(input)),
  t4_decision_settle: McpToolAccess.writesWithCapability((input) =>
    Effect.gen(function* () {
      const decision = yield* findOwnDecision(input);
      const caller = yield* loadCaller();
      const thread = caller.caller;
      if (thread === undefined) return yield* refused("Only a chat in T4 can do that.");
      if (decision.status !== "pending") return decision;
      const kernel = yield* PolicyKernelService.PolicyKernelService;
      if (input.how === "withdraw") {
        const withdrawn = yield* kernel
          .resolveDecision({
            decisionId: decision.id,
            resolution: "declined",
            decidedBy: decision.actorAgent,
          })
          .pipe(Effect.mapError(mapKernelError));
        yield* (yield* AgentRequests.AgentRequests).close(withdrawn);
        return withdrawn;
      }
      const { employees, isAttended } = yield* callersWork(caller);
      if (employees.length > 0 && !isAttended) {
        return yield* refused(
          "Nobody is here to answer now, so it keeps waiting. Say that it waits. Call this again once they write that it should go ahead.",
        );
      }
      const found = yield* kernel
        .getDecision({ decisionId: decision.id, viewerRole: "owner" })
        .pipe(Effect.mapError(mapKernelError));
      const shown = Option.getOrElse(found, () => decision);
      const { summary, proposedAction, payloadPreview, privateContent, targetLabel } = shown;
      // Others can read along in a chat. What T4 keeps for a call is no secret: it is the text.
      if (privateContent !== undefined && !ConnectorGuard.holdsCall(shown)) {
        return yield* refused(
          "Part of it is only for the user, so it cannot be asked here. They answer it in T4 under Needs you.",
        );
      }
      const answer =
        // The account is the owner's, so in a teammate's chat it keeps waiting for them.
        thread.memberId === undefined && (yield* McpClientInput.isAnsweredHere)
          ? yield* McpClientInput.askApproval({
              key: "decision",
              state: decision.id,
              appName: targetLabel,
              message: [
                `${summary}?`,
                ...(proposedAction === summary ? [] : [proposedAction]),
                payloadPreview,
              ].join("\n\n"),
            })
          : "unavailable";
      // Never read: the question is this call's answer.
      if (answer === "asked") return yield* refused("Waiting for approval.");
      if (answer !== "accepted" && answer !== "declined") {
        return yield* refused(
          "T4 cannot ask them from here, so it keeps waiting. Tell them to approve it on its card in the chat, or in T4 under Needs you.",
        );
      }
      const next = yield* answerHere(shown, answer === "accepted" ? "approved" : "declined");
      return { ...(yield* findOwnDecision(input)), ...(next === undefined ? {} : { next }) };
    }),
  ),
});
