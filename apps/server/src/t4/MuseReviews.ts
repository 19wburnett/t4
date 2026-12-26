import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { type DecisionItem, DecisionQueueError } from "@t3tools/contracts/decisionQueue";
import * as AgentBridgeHub from "@t3tools/provider-agent-bridge/server/AgentBridgeHub";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as PolicyKernelService from "./policy/PolicyKernelService.ts";
import * as ThreadNotices from "./ThreadNotices.ts";

const REVIEW_PREFIX = "muse:";

const reviewIdOf = (decision: DecisionItem) =>
  decision.kind === "agent-reply-review" && decision.targetId.startsWith(REVIEW_PREFIX)
    ? decision.targetId.slice(REVIEW_PREFIX.length)
    : undefined;

export const holdsAnswer = (decision: DecisionItem) => reviewIdOf(decision) !== undefined;

/**
 * Where a company reviews what Muse says, its answer waits for the owner. This asks them in the
 * chat that is waiting and under Needs you, so an answer cannot sit unseen on a settings page.
 */
export class MuseReviews extends Context.Service<
  MuseReviews,
  {
    /** Shares or withholds the answer the owner just decided on. Leaves other decisions alone. */
    readonly settle: (decision: DecisionItem) => Effect.Effect<DecisionItem, DecisionQueueError>;
  }
>()("t3/t4/MuseReviews") {}

const make = Effect.gen(function* () {
  const policy = yield* PolicyKernelService.PolicyKernelService;
  const notices = yield* ThreadNotices.ThreadNotices;
  const hub = yield* Effect.serviceOption(AgentBridgeHub.AgentBridgeHub);
  const companies = Option.getOrUndefined(hub)?.direct?.companies;

  const close = Effect.fn("MuseReviews.close")(function* (
    decision: DecisionItem,
    shared: boolean,
    note: string,
  ) {
    yield* (
      policy
        .resolveDecision({
          decisionId: decision.id,
          resolution: shared ? "approved" : "declined",
          decidedBy: "owner",
          decisionNote: note,
        })
        // Decided in the chat, which already recorded it.
        .pipe(Effect.ignore)
    );
    if (decision.sourceThreadId === null) return;
    yield* notices.post({
      threadId: decision.sourceThreadId,
      key: decision.id,
      title: shared ? "Shared" : "Not shared",
      message: note,
      level: "info",
    });
  });

  yield* policy
    .listDecisions({ kind: "agent-reply-review", status: "pending", viewerRole: "owner" })
    .pipe(
      Effect.flatMap((pending) =>
        Effect.forEach(
          pending.filter(holdsAnswer),
          (decision) =>
            close(decision, false, "Muse's answer was lost when T4 restarted. Ask again."),
          { discard: true },
        ),
      ),
      Effect.ignoreCause({ log: true }),
    );
  if (companies !== undefined) {
    yield* companies.onHeld(({ id, projectId, threadId, text }) =>
      Effect.gen(function* () {
        const decision = yield* policy.enqueueDecision({
          kind: "agent-reply-review",
          companyId: projectId,
          actorAgent: "Muse",
          sourceThreadId: threadId,
          targetKind: "agent-reply",
          targetId: `${REVIEW_PREFIX}${id}`,
          targetLabel: "Muse",
          summary: "Muse has answered. Show it in the chat?",
          proposedAction: "Show Muse's answer in the chat that asked",
          payloadPreview: "Only you can read this until you approve it.",
          privateContent: text,
        });
        yield* notices.post({
          threadId,
          key: decision.id,
          title: "Muse has answered",
          message: "Muse has answered. Approve it in T4 to show it here.",
          level: "info",
          action: { _tag: "decide", decisionId: decision.id },
        });
        return (shared: boolean) =>
          close(
            decision,
            shared,
            shared ? "You shared Muse's answer." : "Muse's answer was not shared.",
          );
      }).pipe(
        // The review on the company page still works without the card.
        Effect.catch((cause) =>
          Effect.logWarning("t4.muse-review-not-asked", { threadId, cause }).pipe(
            Effect.as(() => Effect.void),
          ),
        ),
      ),
    );
  }

  const settle: MuseReviews["Service"]["settle"] = Effect.fn("MuseReviews.settle")(
    function* (decision) {
      const reviewId = reviewIdOf(decision);
      if (reviewId === undefined || decision.companyId === null) return decision;
      const isDecided =
        companies !== undefined &&
        (yield* companies
          .change({
            _tag: "decide",
            projectId: ProjectId.make(decision.companyId),
            reviewId,
            share: decision.status === "approved",
          })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ));
      if (isDecided) return decision;
      const message = "This answer is no longer there. Ask Muse again.";
      yield* close(decision, false, message);
      return yield* new DecisionQueueError({ reason: "blocked", message });
    },
  );

  return MuseReviews.of({ settle });
});

export const layer = Layer.effect(MuseReviews, make);
