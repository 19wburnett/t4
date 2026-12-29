import type { ConnectorError } from "@t3tools/contracts/connectors";
import type { DecisionQueueError } from "@t3tools/contracts/decisionQueue";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { TeamError } from "@t3tools/contracts/team";
import { CONNECTOR_SERVICES, unconnectedServices } from "@t3tools/shared/connectorServices";
import * as Effect from "effect/Effect";

import { searchConnectorTools } from "../../../connectors/connectorSearch.ts";
import * as Connectors from "../../../connectors/Connectors.ts";
import { recipientsOf } from "../../../connectors/google/googleTools.ts";
import * as ConnectorGuard from "../../../t4/connectors/ConnectorGuard.ts";
import type { PolicyKernelError } from "../../../t4/policy/PolicyKernelService.ts";
import * as TeamWork from "../../../t4/team/TeamWork.ts";
import { type EmployeeRef, isSameWork } from "../../../t4/team/whoseWork.ts";
import * as ThreadNotices from "../../../t4/ThreadNotices.ts";
import { callersChats, callersRound, callersWork } from "../../callersWork.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { callerLabel } from "../companyChannels/handlers.ts";
import { ConnectorsToolkit } from "./tools.ts";

const DEFAULT_SEARCH_LIMIT = 20;

const failure = (error: ConnectorError | PolicyKernelError | DecisionQueueError | TeamError) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "ConnectorError" &&
      error.reason !== "storage" &&
      error.reason !== "unreachable"
        ? "invalid_request"
        : "orchestration_error",
    message: error.message,
  });
const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/**
 * Whether a stranger's email decides who hears from the company. An answer to the people in that
 * conversation is what the round is for. Anything else is for the owner to allow.
 */
const goesOutside = (
  { item }: TeamWork.Round,
  call: Pick<ConnectorGuard.ConnectorCall, "connectorId" | "tool" | "arguments">,
) => {
  if (item?.outside !== true) return false;
  const { conversation } = item;
  const recipients = recipientsOf(call.arguments);
  return !(
    call.tool === "gmail_send" &&
    conversation !== null &&
    recipients !== null &&
    call.connectorId === conversation.connectorId &&
    call.arguments.threadId === conversation.conversationId &&
    recipients.every((address) => conversation.people.includes(address))
  );
};

const checkDailyMail = Effect.fnUntraced(function* (employee: EmployeeRef) {
  const work = yield* TeamWork.TeamWork;
  const { workday } = yield* work.board(employee);
  if ((yield* work.startedToday(employee)) < workday.newEmailsPerDay) return;
  return yield* refused(
    `You have started ${workday.newEmailsPerDay} email conversations today, the most the user allows. Put the rest on your list for tomorrow. Do not use an old conversation or another way to reach them today. This is only for what you start yourself: when the user asks you in your chat, it does not count.`,
  );
});

const said = (text: string) => ({ content: [{ type: "text" as const, text }], isError: false });

export const layer = McpToolAccess.toLayer(ConnectorsToolkit, {
  t3_connectors_search: McpToolAccess.readsPrivate((input) =>
    Effect.gen(function* () {
      const connectors = yield* (yield* Connectors.Connectors).list;
      const notConnected = unconnectedServices(connectors.map(({ source }) => source));
      return {
        connectors: connectors.map(({ id, name, health }) => ({ id, name, health })),
        tools: searchConnectorTools(
          connectors,
          input.query ?? "",
          input.limit ?? DEFAULT_SEARCH_LIMIT,
        ),
        notConnected: notConnected.map(({ id, covers }) => ({ service: id, covers })),
        // Agents that read only the list told the user to go and connect it themselves.
        ...(notConnected.length === 0
          ? {}
          : {
              ifOneIsNeeded:
                "Call t4_connector_offer with its service now. The user gets a button here that connects it, so do not send them to Settings.",
            }),
      };
    }).pipe(Effect.mapError(failure)),
  ),
  t3_connector_tool: McpToolAccess.readsPrivate((input) =>
    Connectors.Connectors.pipe(
      Effect.flatMap((connectors) => connectors.describeTool(input.connectorId, input.tool)),
      Effect.mapError(failure),
    ),
  ),
  t3_connector_call: McpToolAccess.writesWithCapability((input) =>
    Effect.gen(function* () {
      const guard = yield* ConnectorGuard.ConnectorGuard;
      const caller = yield* loadCaller();
      const thread = caller.caller;
      const { employees, startedAt, isAttended } = yield* callersWork(caller);
      const chats = yield* callersChats(caller);
      const work = yield* TeamWork.TeamWork;
      const [employee] = employees;
      const round = yield* callersRound(caller);
      const asked = {
        connectorId: input.connectorId,
        tool: input.tool,
        arguments: input.arguments ?? {},
      };
      const call = {
        ...asked,
        projectId: thread?.projectId ?? null,
        employees,
        ...(round?.item == null ? {} : { itemId: round.item.id }),
        outside: round !== null && goesOutside(round, asked),
      };
      const review = yield* guard.review(call).pipe(Effect.mapError(failure));
      /** What to say about requests for the same thing that this call may replace. */
      let olderNote: ReadonlyArray<ReturnType<typeof said>["content"][number]> = [];
      if (review._tag === "denied") return yield* refused(review.message);
      /** An email that starts a conversation nobody asked for. There is a limit for a day. */
      const isOwnIdea =
        employee !== undefined && !isAttended && ConnectorGuard.startsConversation(call);
      if (review._tag === "ask") {
        // A teammate can answer the cards in chats they started, but the account is the owner's.
        const ownersChat = thread !== undefined && thread.memberId === undefined;
        // An employee also works on duties, on tasks in chats of their own, and on what comes back
        // from those. A question there would hold up all their other work until someone looks in.
        const alone = employees.length > 0 && !isAttended;
        const alike =
          thread === undefined
            ? []
            : yield* guard
                .alike({ review, since: startedAt })
                .pipe(
                  Effect.mapError(failure),
                  Effect.flatMap(
                    Effect.filter(({ sourceThreadId }) =>
                      isSameWork(chats, thread.id, sourceThreadId).pipe(
                        Effect.mapError(unavailable),
                      ),
                    ),
                  ),
                );
        const kept = alike.find(({ payloadPreview }) => payloadPreview === review.action.preview);
        const older = alike.filter((other) => other !== kept && other.status === "pending");
        if (older.length > 0) {
          olderNote = said(
            `Older requests still wait for the user, also "${review.action.summary}": ${older.map(({ id }) => id).join(", ")}. Withdraw one this replaces with t4_decision_settle.`,
          ).content;
        }
        const notRepeated = said(
          `Not repeated: the user already approved "${review.action.summary}" in T4, which does it by itself. t4_decision_status with ${kept?.id} says what became of it.`,
        );
        if (kept !== undefined && kept.status !== "pending") return notRepeated;
        const answer =
          ownersChat && !alone && (yield* McpClientInput.isAnsweredHere)
            ? yield* McpClientInput.askApproval({
                key: "connector-call",
                state: review.hash,
                appName: review.connector,
                message: `${review.action.summary}?\n\n${review.action.preview}`,
              })
            : // Some agents' apps say yes by themselves, which is no answer from the user.
              "unavailable";
        if (kept !== undefined && (answer === "accepted" || answer === "declined")) {
          const made = yield* guard
            .answerKept(kept, answer === "accepted" ? "approved" : "declined")
            .pipe(Effect.mapError(failure));
          if (made === "now") return said(`Done: "${review.action.summary}".`);
          if (made === "before") return notRepeated;
        }
        if (answer === "declined") {
          return yield* refused(
            "The user said no. Do not try it again or another way. Ask what they want changed.",
          );
        }
        // Never read: the question is this call's answer.
        if (answer === "asked") return yield* refused("Waiting for approval.");
        if (answer !== "accepted") {
          if (thread === undefined) {
            return yield* refused(
              "T4 cannot ask the user from here. They can do this in a T4 chat, or allow it in Settings → Connectors.",
            );
          }
          const { id } =
            kept ??
            (yield* guard
              .hold({ call, review, threadId: thread.id, agent: yield* callerLabel(caller) })
              .pipe(Effect.mapError(failure)));
          const { content, isError } = said(
            `Not done yet: "${review.action.summary}" waits for the user to approve it in T4, which then does it by itself. Tell them so and carry on without it. Do not make this call again. When they say to go ahead with it, call t4_decision_settle with ${id} and how ask_here. That id is for you, not for them.`,
          );
          return { content: [...content, ...olderNote], isError };
        }
      }
      const connectors = yield* Connectors.Connectors;
      const send = Effect.gen(function* () {
        if (review._tag === "allowed" && isOwnIdea) {
          yield* checkDailyMail(employee).pipe(
            Effect.catchTags({ TeamError: (error) => Effect.fail(failure(error)) }),
          );
        }
        const result = yield* connectors.callTool(call.connectorId, call.tool, call.arguments).pipe(
          Effect.mapError((error) =>
            error.reason === "unreachable"
              ? new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: `${error.message} If this was a change: ${ConnectorGuard.MAY_HAVE_WORKED}`,
                })
              : failure(error),
          ),
        );
        const conversationId = ConnectorGuard.sentConversation(call, result);
        if (employee !== undefined && conversationId !== null) {
          yield* (
            work
              .noteMail(employee, {
                connectorId: call.connectorId,
                conversationId,
                started: isOwnIdea,
                itemId: round?.item?.id ?? null,
              })
              // It is sent. An answer nobody is woken for is still in the mailbox.
              .pipe(Effect.ignore)
          );
        }
        return result;
      });
      const result = yield* isOwnIdea ? work.oneMailAtATime(send) : send;
      return olderNote.length === 0
        ? result
        : { ...result, content: [...result.content, ...olderNote] };
    }),
  ),
  t4_connector_offer: McpToolAccess.writesWithCapability((input) =>
    Effect.gen(function* () {
      const service = CONNECTOR_SERVICES.find(({ id }) => id === input.service);
      if (service === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `T4 has no one-click sign-in for ${input.service}. The user can add its MCP server in Settings → Connectors.`,
        });
      }
      const { thread } = yield* McpInvocationContext.McpInvocationContext;
      if (thread === undefined) return yield* refused("Only a chat in T4 can show this.");
      const connected = yield* (yield* Connectors.Connectors).list.pipe(Effect.mapError(failure));
      if (!unconnectedServices(connected.map(({ source }) => source)).includes(service)) {
        return { message: `${service.name} is already connected. Search connectors again.` };
      }
      yield* (yield* ThreadNotices.ThreadNotices).post({
        threadId: thread.threadId,
        key: `connect:${service.id}`,
        title: `Connect ${service.name}`,
        message: `Connect ${service.name} in T4 to continue: ${service.covers}.`,
        level: "info",
        action: { _tag: "connect", service: service.id },
      });
      return {
        message: `The user now sees a button in this chat that connects ${service.name}. End your turn. The chat continues once they have signed in.`,
      };
    }),
  ),
});
