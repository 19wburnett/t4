import type { ConnectorId } from "@t3tools/contracts/connectors";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import * as Connectors from "../../connectors/Connectors.ts";
import { type GmailPart, headerOf } from "../../connectors/google/gmailBody.ts";
import { GMAIL_API, headerLine } from "../../connectors/google/googleTools.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ConnectorGuard from "../connectors/ConnectorGuard.ts";
import { loadAddressParser } from "../email/Email.ts";
import * as TeamWork from "./TeamWork.ts";
import type { EmployeeRef } from "./whoseWork.ts";

const LOOK_EVERY = "1 minute";
const HEADERS = ["From", "Reply-To", "To", "Cc", "Subject"]
  .map((name) => `&metadataHeaders=${name}`)
  .join("");
/** The owner's own mail, and what nobody should act on. */
const NOT_INCOMING: ReadonlySet<string> = new Set(["SENT", "DRAFT", "SPAM", "TRASH"]);

interface GmailMessageRef {
  readonly id: string;
  readonly threadId: string;
  readonly labelIds?: ReadonlyArray<string>;
}

interface GmailHistory {
  readonly historyId: string;
  readonly nextPageToken?: string;
  readonly history?: ReadonlyArray<{
    readonly messagesAdded?: ReadonlyArray<{ readonly message: GmailMessageRef }>;
  }>;
}

/**
 * Brings new mail to the AI employee whose work it is: an answer to whoever wrote in that
 * conversation last, anything else to whoever's search finds it. Gmail lists what changed since the
 * last look for next to nothing, and no model is asked until something came in.
 */
export const make = Effect.gen(function* () {
  const connectors = yield* Connectors.Connectors;
  const guard = yield* ConnectorGuard.ConnectorGuard;
  const work = yield* TeamWork.TeamWork;
  const parse = yield* Effect.cached(loadAddressParser);

  /** Someone who may not use the mailbox does not hear from it either. */
  const mayRead = (employee: EmployeeRef, connectorId: ConnectorId) =>
    guard
      .review({
        connectorId,
        tool: "gmail_read",
        arguments: { messageId: "any" },
        projectId: employee.companyId,
        employees: [employee],
      })
      .pipe(Effect.map(({ _tag }) => _tag === "allowed"));

  const look = Effect.fn("MailWatch.look")(function* (
    connectorId: ConnectorId,
    searches: Effect.Success<TeamWork.TeamWork["Service"]["mailSearches"]>,
  ) {
    const { email, request } = yield* connectors.google(connectorId);
    const startHere = request(`${GMAIL_API}/profile`).pipe(
      Effect.flatMap((profile) =>
        work.setMailCursor(connectorId, String((profile as { historyId: string }).historyId)),
      ),
    );
    const cursor = yield* work.mailCursor(connectorId);
    // Nothing from before the first look: it would all arrive at once.
    if (cursor === null) return yield* startHere;

    const incoming = new Map<string, GmailMessageRef>();
    let latest = cursor;
    let page: string | undefined;
    do {
      const query = new URLSearchParams({
        startHistoryId: cursor,
        historyTypes: "messageAdded",
        ...(page === undefined ? {} : { pageToken: page }),
      });
      const changes = (yield* request(`${GMAIL_API}/history?${query}`).pipe(
        // Gmail forgets after about a week.
        Effect.catchTags({ GoogleNotFoundError: () => Effect.succeed(null) }),
      )) as GmailHistory | null;
      if (changes === null) return yield* startHere;
      for (const { messagesAdded = [] } of changes.history ?? []) {
        for (const { message } of messagesAdded) {
          if (!message.labelIds?.some((label) => NOT_INCOMING.has(label))) {
            incoming.set(message.threadId, message);
          }
        }
      }
      latest = changes.historyId;
      page = changes.nextPageToken;
    } while (page !== undefined);

    const found = new Map<string, EmployeeRef>();
    const unclaimed = new Set<string>();
    for (const conversationId of incoming.keys()) {
      const writer = yield* work.whoWroteIn(connectorId, conversationId);
      if (writer === null) unclaimed.add(conversationId);
      else if (yield* mayRead(writer, connectorId)) found.set(conversationId, writer);
    }
    for (const { employee, search } of searches) {
      if (unclaimed.size === 0) break;
      if (!(yield* mayRead(employee, connectorId))) continue;
      let next: string | undefined;
      do {
        const query = new URLSearchParams({
          q: `(${search}) newer_than:7d`,
          maxResults: "200",
          fields: "threads/id,nextPageToken",
          ...(next === undefined ? {} : { pageToken: next }),
        });
        const { threads = [], nextPageToken } = (yield* request(
          `${GMAIL_API}/threads?${query}`,
        )) as {
          readonly threads?: ReadonlyArray<{ readonly id: string }>;
          readonly nextPageToken?: string;
        };
        for (const { id } of threads) if (unclaimed.delete(id)) found.set(id, employee);
        next = nextPageToken;
      } while (next !== undefined && unclaimed.size > 0);
    }

    for (const [conversationId, employee] of found) {
      const { id: messageId } = incoming.get(conversationId)!;
      const message = (yield* request(
        `${GMAIL_API}/messages/${messageId}?format=metadata${HEADERS}`,
      ).pipe(
        // Deleted since.
        Effect.catchTags({ GoogleNotFoundError: () => Effect.succeed(null) }),
      )) as { readonly payload?: GmailPart } | null;
      if (message === null) continue;
      const parser = yield* parse;
      const peopleIn = (name: string) => parser(headerOf(message.payload?.headers, name));
      const [sender] = peopleIn("From");
      const from = headerLine(sender?.name || sender?.address || "someone");
      const subject = headerLine(headerOf(message.payload?.headers, "Subject")) || "no subject";
      yield* work.mailArrived(employee, {
        title: `Email from ${from}: ${subject}`.slice(0, 200),
        note: `${from} <${headerLine(sender?.address ?? "")}> wrote.`.slice(0, 300),
        from: {
          connectorId,
          conversationId,
          messageId,
          people: ["From", "Reply-To", "To", "Cc"]
            .flatMap(peopleIn)
            .map(({ address }) => address.toLowerCase())
            .filter((address) => address !== "" && address !== email.toLowerCase()),
        },
      });
    }
    // Last, so what a failure left out is looked at again.
    yield* work.setMailCursor(connectorId, latest);
  });

  return Effect.gen(function* () {
    const searches = yield* work.mailSearches;
    if (searches.length === 0 && !(yield* work.expectsMail)) return;
    const accounts = (yield* connectors.list).filter(
      ({ source, health }) => source._tag === "google" && health._tag === "ok",
    );
    yield* Effect.forEach(
      accounts,
      ({ id }) =>
        look(id, searches).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("t4.mail-watch-failed", { connectorId: id, cause }),
          ),
        ),
      { discard: true },
    );
  }).pipe(Effect.withSpan("MailWatch.tick"));
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tick = yield* make;
    yield* forkParked(
      tick.pipe(
        Effect.catchCause((cause) => Effect.logWarning("t4.mail-watch-stopped", { cause })),
        Effect.repeat(Schedule.spaced(LOOK_EVERY)),
      ),
    );
  }),
);
