import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { DecisionItem } from "@t3tools/contracts/decisionQueue";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadNotices from "./ThreadNotices.ts";

/**
 * What an agent asks the owner to decide and then does itself, unlike a connector call, which T4
 * keeps and makes. The question shows in the agent's chat and the answer arrives there as a
 * message, so nobody has to look the other up.
 */
export class AgentRequests extends Context.Service<
  AgentRequests,
  {
    readonly show: (decision: DecisionItem) => Effect.Effect<void>;
    /** Says in the chat that asked how it ended, for people. The agent knows already. */
    readonly close: (decision: DecisionItem) => Effect.Effect<void>;
    readonly settle: (decision: DecisionItem) => Effect.Effect<DecisionItem>;
  }
>()("t3/t4/AgentRequests") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const notices = yield* ThreadNotices.ThreadNotices;

  const show: AgentRequests["Service"]["show"] = Effect.fn("AgentRequests.show")(function* ({
    id,
    status,
    sourceThreadId,
    summary,
  }) {
    if (sourceThreadId === null || status !== "pending") return;
    yield* notices.post({
      threadId: sourceThreadId,
      key: id,
      title: "Waiting for your OK",
      message: `${summary.replace(/[.?!\s]+$/, "")}? Approve or decline it in T4.`,
      level: "info",
      action: { _tag: "decide", decisionId: id },
    });
  });

  const answerOf = ({ status, decidedBy }: DecisionItem) =>
    status === "approved" ? "Approved" : decidedBy === "owner" ? "Declined" : "Withdrawn";

  const close: AgentRequests["Service"]["close"] = Effect.fn("AgentRequests.close")(
    function* (decision) {
      const { id, sourceThreadId, summary, createdAt } = decision;
      if (sourceThreadId === null) return;
      yield* notices.post({
        threadId: sourceThreadId,
        key: id,
        at: DateTime.makeUnsafe(createdAt),
        title: answerOf(decision),
        message: `${answerOf(decision)}: ${summary}`,
        level: "info",
      });
    },
  );

  const settle: AgentRequests["Service"]["settle"] = Effect.fn("AgentRequests.settle")(
    function* (decision) {
      const { id, sourceThreadId, summary, proposedAction, decisionNote } = decision;
      if (sourceThreadId === null) return decision;
      yield* close(decision);
      // Everything the owner saw, so their yes covers that and no more.
      const text = [
        `${answerOf(decision)}: ${summary}`,
        proposedAction === summary ? null : proposedAction,
        decisionNote,
      ];
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:t4-answer:${id}`),
          threadId: sourceThreadId,
          messageId: MessageId.make(`t4-answer:${id}`),
          text: text.filter((part) => part !== null).join("\n\n"),
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          // The answer counts all the same. An agent in a closed chat can still look it up.
          Effect.catch((cause) =>
            Effect.logWarning("t4.agent-request-answer-undelivered", {
              threadId: sourceThreadId,
              cause,
            }),
          ),
        );
      return decision;
    },
  );

  return AgentRequests.of({ show, close, settle });
});

export const layer = Layer.effect(AgentRequests, make);
