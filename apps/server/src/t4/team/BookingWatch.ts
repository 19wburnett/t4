import { CompanyBrainCollectionId } from "@t3tools/contracts/companyBrain";
import type { Connector } from "@t3tools/contracts/connectors";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import * as CompanyBrain from "../../companyBrain/CompanyBrain.ts";
import * as Connectors from "../../connectors/Connectors.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ConnectorGuard from "../connectors/ConnectorGuard.ts";
import * as TeamWork from "./TeamWork.ts";
import type { EmployeeRef } from "./whoseWork.ts";

const LOOK_EVERY = "5 minutes";
const EVENTS_API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const MEMBERS = CompanyBrainCollectionId.make("members");
// Titles and descriptions stay with Google.
const FIELDS =
  "items(id,iCalUID,status,created,updated,eventType,visibility,recurringEventId,recurrence,end,organizer(self),attendees(email,self,resource,responseStatus)),nextPageToken,nextSyncToken";

/** An address there says nothing about who someone works for. */
const MAIL_PROVIDERS: ReadonlySet<string> = new Set([
  "aol.com",
  "gmail.com",
  "gmx.com",
  "googlemail.com",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mac.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "yahoo.com",
]);

/** As Google lists it. A deleted one has only its id and status. */
export interface CalendarEvent {
  readonly id: string;
  readonly iCalUID?: string;
  readonly status?: string;
  readonly created?: string;
  readonly updated?: string;
  readonly eventType?: string;
  readonly visibility?: string;
  readonly recurringEventId?: string;
  readonly recurrence?: ReadonlyArray<string>;
  readonly end?: { readonly dateTime?: string; readonly date?: string };
  readonly organizer?: { readonly self?: boolean };
  readonly attendees?: ReadonlyArray<{
    readonly email?: string;
    readonly self?: boolean;
    readonly resource?: boolean;
    readonly responseStatus?: string;
  }>;
}

/** Google dates an invitation that came by email, as from Outlook, to the year 0. */
const madeAt = ({ created = "", updated = "" }: CalendarEvent) =>
  Date.parse(created) > 0 ? created : Date.parse(updated) > 0 ? updated : undefined;

const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);

/** Whether an address belongs to the company, going by those that are known to. */
const insideOf = (known: ReadonlyArray<string>) => {
  const addresses = new Set(
    known.map((address) => address.trim().toLowerCase()).filter((address) => address.includes("@")),
  );
  const domains = new Set([...addresses].map(domainOf).filter((name) => !MAIL_PROVIDERS.has(name)));
  return (address: string) => addresses.has(address) || domains.has(domainOf(address));
};

/** What an event says about a booked call. Null: nothing, such as one day of a weekly meeting. */
function bookingOf(
  event: CalendarEvent,
  isInside: (address: string) => boolean,
): TeamWork.BookingChange | null {
  const { id, status, attendees = [], end, updated } = event;
  const created = madeAt(event);
  // A series is one booking, however often it takes place.
  if (event.recurringEventId !== undefined) return null;
  if (status === "cancelled") return { eventId: id, state: "off" };
  const isMeeting =
    (event.eventType ?? "default") === "default" &&
    event.visibility !== "private" &&
    event.visibility !== "confidential" &&
    end?.dateTime !== undefined;
  const guests = attendees.flatMap(({ email = "", self, resource, responseStatus }) => {
    const address = email.trim().toLowerCase();
    return self || resource || !address.includes("@") || isInside(address)
      ? []
      : [
          {
            company: MAIL_PROVIDERS.has(domainOf(address)) ? address : domainOf(address),
            isComing: responseStatus === "accepted",
          },
        ];
  });
  const coming = guests.flatMap(({ company, isComing }) => (isComing ? [company] : []));
  if (!isMeeting || guests.length === 0 || created === undefined) {
    return { eventId: id, state: "left_out" };
  }
  // Whoever sends an invitation has accepted it, so one nobody here answered is not a booking.
  const self = attendees.find((attendee) => attendee.self);
  const isOurs =
    self?.responseStatus === "accepted" ||
    (event.organizer?.self === true && self?.responseStatus !== "declined");
  return {
    eventId: id,
    state: isOurs && coming.length > 0 ? "booked" : "off",
    details: {
      uid: event.iCalUID ?? id,
      guests: [...new Set(coming)],
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(created)),
      updatedAt: DateTime.formatIso(DateTime.makeUnsafe(updated ?? created)),
      endsAt:
        event.recurrence === undefined
          ? DateTime.formatIso(DateTime.makeUnsafe(end!.dateTime!))
          : null,
    },
  };
}

/**
 * Counts booked calls from the calendar for whoever is measured by them, so the number rests on
 * what a guest did and not on what an employee reports. Google lists what changed since the last
 * look, and no model is asked.
 */
export const make = Effect.gen(function* () {
  const brain = yield* CompanyBrain.CompanyBrain;
  const connectors = yield* Connectors.Connectors;
  const guard = yield* ConnectorGuard.ConnectorGuard;
  const work = yield* TeamWork.TeamWork;

  /** Someone who may not see the calendar does not learn from it who has a call either. */
  const mayRead = (employee: EmployeeRef, { id: connectorId }: Connector) =>
    guard
      .review({
        connectorId,
        tool: "calendar_list_events",
        arguments: {},
        projectId: employee.companyId,
        employees: [employee],
      })
      .pipe(Effect.map(({ _tag }) => _tag === "allowed"));

  const look = Effect.fn("BookingWatch.look")(function* (
    employee: EmployeeRef,
    { id: connectorId }: Connector,
    isInside: (address: string) => boolean,
  ) {
    const { companyId } = employee;
    const { request } = yield* connectors.google(connectorId);

    const read = Effect.fnUntraced(function* (start: Record<string, string>) {
      const events: Array<CalendarEvent> = [];
      let page: string | undefined;
      for (;;) {
        const query = new URLSearchParams({
          ...start,
          maxResults: "2500",
          fields: FIELDS,
          ...(page === undefined ? {} : { pageToken: page }),
        });
        const listed = (yield* request(`${EVENTS_API}?${query}`)) as {
          readonly items?: ReadonlyArray<CalendarEvent>;
          readonly nextPageToken?: string;
          readonly nextSyncToken?: string;
        };
        events.push(...(listed.items ?? []));
        page = listed.nextPageToken;
        if (page === undefined) return { events, syncToken: listed.nextSyncToken };
      }
    });
    // From the very beginning: whether a call is the first with someone depends on all before it.
    const readAll = read({}).pipe(Effect.map((all) => ({ ...all, isAll: true })));

    const cursor = yield* work.bookingCursor(companyId, connectorId);
    const { events, syncToken, isAll } =
      cursor === null
        ? yield* readAll
        : yield* read({ syncToken: cursor }).pipe(
            Effect.map((changes) => ({ ...changes, isAll: false })),
            // Google forgets where it was after a while.
            Effect.catchTags({ GoogleNotFoundError: () => readAll }),
          );
    if (syncToken === undefined) return;
    yield* work.saveBookings(companyId, connectorId, {
      syncToken,
      isAll,
      changes: events.flatMap((event) => bookingOf(event, isInside) ?? []),
    });
  });

  return Effect.gen(function* () {
    const counted = yield* work.countsBookings;
    if (counted.length === 0) return;
    const accounts = (yield* connectors.list).flatMap((connector) =>
      connector.source._tag === "google" ? [{ connector, email: connector.source.email }] : [],
    );
    for (const employee of counted) {
      const { records } = yield* brain
        .listRecords({ projectId: employee.companyId, collection: MEMBERS })
        .pipe(Effect.orElseSucceed(() => ({ records: [] })));
      const isInside = insideOf([
        ...accounts.map(({ email }) => email),
        ...records.flatMap(({ fields }) => (typeof fields.email === "string" ? fields.email : [])),
      ]);
      const readable = yield* Effect.filter(
        accounts.map(({ connector }) => connector),
        (connector) => mayRead(employee, connector),
      );
      yield* work.keepBookingsOf(
        employee.companyId,
        readable.map(({ id }) => id),
      );
      yield* Effect.forEach(
        readable.filter(({ health }) => health._tag === "ok"),
        (connector) =>
          look(employee, connector, isInside).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("t4.booking-watch-failed", { connectorId: connector.id, cause }),
            ),
          ),
        { discard: true },
      );
    }
  }).pipe(Effect.withSpan("BookingWatch.tick"));
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tick = yield* make;
    yield* forkParked(
      tick.pipe(
        Effect.catchCause((cause) => Effect.logWarning("t4.booking-watch-stopped", { cause })),
        Effect.repeat(Schedule.spaced(LOOK_EVERY)),
      ),
    );
  }),
);
