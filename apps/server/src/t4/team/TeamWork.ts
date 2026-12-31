import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { CompanyBrainRecordId } from "@t3tools/contracts/companyBrain";
import type { ConnectorId } from "@t3tools/contracts/connectors";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DEFAULT_WORKDAY,
  type EmployeeBoard,
  type EmployeeKpi,
  EmployeeKpis,
  type EmployeeKpiStanding,
  EmployeeWorkday,
  type EmployeeWorkItem,
  EmployeeWorkItemId,
  type EmployeeWorkState,
  TeamError,
} from "@t3tools/contracts/team";
import { employeeChatId, employeeWorkChatId } from "@t3tools/shared/companyTeam";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import type { EmployeeRef } from "./whoseWork.ts";
import { byImportance, isMet } from "./workText.ts";

/** Finished work stays in view this long, so the owner and the team see what came of it. */
const FINISHED_SHOWN_MS = 3 * 24 * 60 * 60_000;
const MAX_OPEN = 60;
/** Employees think of work faster than anyone can do it, and it buries what others need. */
const MAX_OPEN_OWN_IDEAS = 15;
/** A round that leaves its item as it was did nothing. After this many, T4 asks for help. */
const IDLE_ROUNDS = 2;
/** How many rounds back a chat that goes on for days is still held to what led to one of them. */
const LATER_ROUNDS = 50;

/** An email conversation, and who is in it. */
export interface WorkConversation {
  readonly connectorId: ConnectorId;
  readonly conversationId: string;
  readonly messageId: string | null;
  /** The addresses an answer may go to without asking. */
  readonly people: ReadonlyArray<string>;
}

export interface WorkItem extends EmployeeWorkItem {
  readonly employee: EmployeeRef;
  /** The item of a teammate whose question this one is. */
  readonly askedBy: EmployeeWorkItemId | null;
  readonly conversation: WorkConversation | null;
  /** An email from outside led to it, so it cannot decide who else hears from the company. */
  readonly outside: boolean;
}

export interface NewWork {
  readonly title: string;
  readonly state?: EmployeeWorkState | undefined;
  readonly note?: string | undefined;
  readonly dueAt?: string | null | undefined;
  readonly from: EmployeeWorkItem["from"];
  readonly number?: string | undefined;
  readonly askedBy?: EmployeeWorkItemId | undefined;
  readonly conversation?: WorkConversation | undefined;
  readonly outside?: boolean | undefined;
  readonly experiment?: boolean | undefined;
}

export interface WorkChange {
  readonly title?: string | undefined;
  readonly state?: EmployeeWorkState | undefined;
  readonly note?: string | undefined;
  readonly dueAt?: string | null | undefined;
  readonly number?: string | undefined;
  /** Written in a round a stranger's email led to. Once marked, an item stays so. */
  readonly outside?: boolean | undefined;
  /** For work that is done. Left out, nobody has to look at it. */
  readonly check?: EmployeeWorkItem["check"] | undefined;
}

/**
 * What T4 starts a round for: an item, a look at the day ahead, a second look at finished work, or
 * what the day's corrections teach.
 */
export type RoundKind = "work" | "plan" | "check" | "learn";

/** Someone works on another model until their own provider can go on. */
export interface StandIn {
  readonly own: ModelSelection;
  readonly standIn: ModelSelection;
}

export interface Round {
  readonly messageId: string;
  readonly kind: RoundKind;
  readonly item: WorkItem | null;
  /** Its provider gave up on it, for example because it was signed out. */
  readonly failed: boolean;
}

/** The number the whole team works towards, and whose it is. */
export interface TeamFocus {
  readonly employee: EmployeeRef;
  readonly kpi: EmployeeKpiStanding;
}

/** What a look at a calendar found out about one event. */
export type BookingChange =
  /** Cancelled, or somebody has not accepted. */
  | { readonly eventId: string; readonly state: "off"; readonly details?: BookingDetails }
  /** The owner keeps it private, or it is no meeting with anyone from outside. */
  | { readonly eventId: string; readonly state: "left_out" }
  | { readonly eventId: string; readonly state: "booked"; readonly details: BookingDetails };

interface BookingDetails {
  readonly uid: string;
  /** The companies that accepted, such as acme.com, or the address of someone without one. */
  readonly guests: ReadonlyArray<string>;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Null for a series. */
  readonly endsAt: string | null;
}

export interface KpiReport {
  readonly kpi: string;
  readonly value: number;
  readonly note: string;
}

/**
 * What each AI employee is measured by and still has to do. T4 keeps it, not their chat, so it
 * outlives every session and T4 can start the next round from it without asking a model.
 */
export class TeamWork extends Context.Service<
  TeamWork,
  {
    readonly board: (employee: EmployeeRef) => Effect.Effect<EmployeeBoard, TeamError>;
    /** What is left out stays as it was. */
    readonly changeSettings: (
      employee: EmployeeRef,
      change: {
        readonly kpis?: ReadonlyArray<EmployeeKpi> | undefined;
        readonly workday?: EmployeeWorkday | undefined;
        readonly instructionsChanged?: boolean;
      },
    ) => Effect.Effect<void, TeamError>;
    /** Fails when one of them is for a number they do not have, and then saves none. */
    readonly report: (
      employee: EmployeeRef,
      reports: ReadonlyArray<KpiReport>,
    ) => Effect.Effect<void, TeamError>;
    readonly add: (employee: EmployeeRef, work: NewWork) => Effect.Effect<WorkItem, TeamError>;
    readonly find: (
      companyId: ProjectId,
      id: EmployeeWorkItemId,
    ) => Effect.Effect<WorkItem, TeamError>;
    /** Saying again what is already there changes nothing, so it does not count as getting on. */
    readonly change: (item: WorkItem, change: WorkChange) => Effect.Effect<WorkItem, TeamError>;
    /** What was last asked about an item, on the list of whoever leads the team. */
    readonly questionAbout: (item: WorkItem) => Effect.Effect<WorkItem | null, TeamError>;
    /** Turns what is due to "now". */
    readonly wake: (now: DateTime.DateTime) => Effect.Effect<void, TeamError>;
    /** Everyone who has something to do or a number to reach. */
    readonly atWork: Effect.Effect<ReadonlyArray<EmployeeRef>, TeamError>;
    readonly focus: (companyId: ProjectId) => Effect.Effect<TeamFocus | null, TeamError>;
    /** The name of a number they can work towards, as it is written. */
    readonly numberCalled: (
      employee: EmployeeRef,
      name: string,
    ) => Effect.Effect<string, TeamError>;
    /** All that can be done now, what matters most first. */
    readonly ready: (employee: EmployeeRef) => Effect.Effect<ReadonlyArray<WorkItem>, TeamError>;
    readonly next: (employee: EmployeeRef) => Effect.Effect<WorkItem | null, TeamError>;
    /** Whether the last rounds left an item as it was. */
    readonly isStuck: (item: WorkItem) => Effect.Effect<boolean, TeamError>;
    readonly beginRound: (
      employee: EmployeeRef,
      round: {
        readonly messageId: string;
        readonly itemId: EmployeeWorkItemId | null;
        readonly kind: RoundKind;
      },
    ) => Effect.Effect<void, TeamError>;
    /** A round that could not be sent never happened. */
    readonly forgetRound: (messageId: string) => Effect.Effect<void, TeamError>;
    readonly failRound: (messageId: string) => Effect.Effect<void, TeamError>;
    readonly round: (messageId: string) => Effect.Effect<Round | null, TeamError>;
    readonly lastRound: (employee: EmployeeRef) => Effect.Effect<Round | null, TeamError>;
    /** The one that was going on at that moment and all after it, newest first. */
    readonly roundsSince: (
      employee: EmployeeRef,
      at: DateTime.Utc,
    ) => Effect.Effect<ReadonlyArray<Round>, TeamError>;
    /** When T4 last started a round of that kind. */
    readonly lastRoundAt: (
      employee: EmployeeRef,
      kind: RoundKind,
    ) => Effect.Effect<string | null, TeamError>;
    /** Finished work somebody else should look at, oldest first. */
    readonly toCheck: (employee: EmployeeRef) => Effect.Effect<WorkItem | null, TeamError>;
    /** Whether a check sent something back today. */
    readonly wasCorrectedToday: (employee: EmployeeRef) => Effect.Effect<boolean, TeamError>;
    /** Whether they have a number to move and nothing they are trying out, now or this week. */
    readonly mayExperiment: (employee: EmployeeRef) => Effect.Effect<boolean, TeamError>;
    /** Rounds today, and how many of them their provider gave up on. */
    readonly roundsToday: (
      companyId: ProjectId,
    ) => Effect.Effect<{ readonly done: number; readonly failed: number }, TeamError>;
    /** True once a day, for whoever asks first. */
    readonly closeDay: (companyId: ProjectId) => Effect.Effect<boolean, TeamError>;
    readonly standIn: (employee: EmployeeRef) => Effect.Effect<StandIn | null, TeamError>;
    readonly setStandIn: (
      employee: EmployeeRef,
      change: StandIn | null,
    ) => Effect.Effect<void, TeamError>;
    /** An answer in this conversation goes to them from now on. */
    readonly noteMail: (
      employee: EmployeeRef,
      mail: {
        readonly connectorId: ConnectorId;
        readonly conversationId: string;
        readonly started: boolean;
        /** What it was written for, which goes on once somebody answers. */
        readonly itemId: EmployeeWorkItemId | null;
      },
    ) => Effect.Effect<void, TeamError>;
    readonly whoWroteIn: (
      connectorId: ConnectorId,
      conversationId: string,
    ) => Effect.Effect<EmployeeRef | null, TeamError>;
    /** Email conversations they began today by themselves. */
    readonly startedToday: (employee: EmployeeRef) => Effect.Effect<number, TeamError>;
    /** For counting before and noting after: two emails at once would both take the last place. */
    readonly oneMailAtATime: <A, E, R>(send: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** New mail: a new item, or the open one about the same conversation. */
    readonly mailArrived: (
      employee: EmployeeRef,
      mail: { readonly title: string; readonly note: string; readonly from: WorkConversation },
    ) => Effect.Effect<void, TeamError>;
    /** Who watches for new mail, and the search that says which. */
    readonly mailSearches: Effect.Effect<
      ReadonlyArray<{ readonly employee: EmployeeRef; readonly search: string }>,
      TeamError
    >;
    /** Whether anyone could get an answer: from their first round on, before they write to anyone. */
    readonly expectsMail: Effect.Effect<boolean, TeamError>;
    readonly mailCursor: (connectorId: ConnectorId) => Effect.Effect<string | null, TeamError>;
    readonly setMailCursor: (
      connectorId: ConnectorId,
      historyId: string,
    ) => Effect.Effect<void, TeamError>;
    /** Whoever has a number that T4 counts from the calendar, one for each company. */
    readonly countsBookings: Effect.Effect<ReadonlyArray<EmployeeRef>, TeamError>;
    readonly bookingCursor: (
      companyId: ProjectId,
      connectorId: ConnectorId,
    ) => Effect.Effect<string | null, TeamError>;
    readonly saveBookings: (
      companyId: ProjectId,
      connectorId: ConnectorId,
      found: {
        readonly syncToken: string;
        /** Everything there is, and not only what changed. */
        readonly isAll: boolean;
        readonly changes: ReadonlyArray<BookingChange>;
      },
    ) => Effect.Effect<void, TeamError>;
    /** Drops what came from any other calendar, such as one that was disconnected. */
    readonly keepBookingsOf: (
      companyId: ProjectId,
      connectorIds: ReadonlyArray<ConnectorId>,
    ) => Effect.Effect<void, TeamError>;
    readonly remove: (employee: EmployeeRef) => Effect.Effect<void, TeamError>;
  }
>()("t3/t4/team/TeamWork") {}

interface WorkRow {
  readonly id: number;
  readonly company_id: ProjectId;
  readonly employee_id: string;
  readonly title: string;
  readonly state: EmployeeWorkState;
  readonly note: string | null;
  readonly due_at: string | null;
  readonly origin: EmployeeWorkItem["from"];
  readonly asked_by: number | null;
  readonly connector_id: ConnectorId | null;
  readonly conversation_id: string | null;
  readonly message_id: string | null;
  readonly people_json: string;
  readonly outside: number;
  readonly number: string | null;
  readonly check_state: "due" | "passed" | null;
  readonly experiment: number;
  readonly updated_at: string;
}

interface RoundRow {
  readonly message_id: string;
  readonly kind: RoundKind;
  readonly item_id: number | null;
  readonly failed: number;
}

interface SettingsRow {
  readonly company_id: ProjectId;
  readonly employee_id: string;
  readonly kpis_json: string;
  readonly workday_json: string;
}

const Kpis = Schema.fromJsonString(EmployeeKpis);
const Workday = Schema.fromJsonString(EmployeeWorkday);
const People = Schema.fromJsonString(Schema.Array(Schema.String));
const Selection = Schema.fromJsonString(ModelSelection);
const encodeSelection = Schema.encodeEffect(Selection);
const decodeSelection = Schema.decodeEffect(Selection);
const encodeKpis = Schema.encodeEffect(Kpis);
const encodeWorkday = Schema.encodeEffect(Workday);
const encodePeople = Schema.encodeEffect(People);
const decodeKpis = Schema.decodeEffect(Kpis);
const decodeWorkday = Schema.decodeEffect(Workday);
const decodePeople = Schema.decodeEffect(People);

const invalid = (message: string) => new TeamError({ reason: "invalid_input", message });

const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

const periodStart = (now: DateTime.Zoned, per: EmployeeKpi["per"]) =>
  DateTime.formatIso(DateTime.toUtc(DateTime.startOf(now, per, { weekStartsOn: 1 })));

const SHOWN_BOOKINGS = 5;
const CALENDAR_IS_OLD_AFTER_MS = 60 * 60_000;

/** What is said about focus and source counts, and what is left out stays. One keeps the focus. */
const settled = (kpis: ReadonlyArray<EmployeeKpi>, before: ReadonlyArray<EmployeeKpi>) => {
  const isFocus = ({ name, focus }: EmployeeKpi) =>
    focus ?? before.some((old) => old.name === name && old.focus === true);
  const chosen = kpis.find(({ focus }) => focus === true) ?? kpis.find(isFocus);
  return kpis.map((kpi): EmployeeKpi => {
    const {
      focus: _,
      source = before.find(({ name }) => name === kpi.name)?.source,
      ...rest
    } = kpi;
    return {
      ...rest,
      ...(source === undefined || source === "reports" ? {} : { source }),
      ...(kpi === chosen ? { focus: true } : {}),
    };
  });
};

const refOf = (row: { readonly company_id: ProjectId; readonly employee_id: string }) => ({
  companyId: row.company_id,
  id: CompanyBrainRecordId.make(row.employee_id),
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const stored = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("t4.team-work-failed", { cause }).pipe(
          Effect.andThen(
            Effect.fail(
              new TeamError({ reason: "storage", message: "Could not read or save their work." }),
            ),
          ),
        ),
      ),
    );
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
  const dayStart = Effect.map(localNow, (now) => periodStart(now, "day"));
  const sending = yield* Semaphore.make(1);
  const whose = ({ companyId, id }: EmployeeRef) =>
    sql`company_id = ${companyId} AND employee_id = ${id}`;

  const itemOf = Effect.fnUntraced(function* (row: WorkRow) {
    return {
      id: EmployeeWorkItemId.make(row.id),
      title: row.title,
      state: row.state,
      note: row.note,
      dueAt: row.due_at,
      from: row.origin,
      ...(row.number === null ? {} : { number: row.number }),
      ...(row.check_state === null ? {} : { check: row.check_state }),
      ...(row.experiment === 1 ? { experiment: true } : {}),
      updatedAt: row.updated_at,
      employee: refOf(row),
      askedBy: row.asked_by === null ? null : EmployeeWorkItemId.make(row.asked_by),
      conversation:
        row.connector_id === null || row.conversation_id === null
          ? null
          : {
              connectorId: row.connector_id,
              conversationId: row.conversation_id,
              messageId: row.message_id,
              people: yield* decodePeople(row.people_json),
            },
      outside: row.outside === 1,
    } satisfies WorkItem;
  });

  const roundOf = Effect.fnUntraced(function* (round: RoundRow) {
    const [row] =
      round.item_id === null
        ? []
        : yield* sql<WorkRow>`SELECT * FROM t4_employee_work WHERE id = ${round.item_id}`;
    return {
      messageId: round.message_id,
      kind: round.kind,
      item: row === undefined ? null : yield* itemOf(row),
      failed: round.failed === 1,
    } satisfies Round;
  });

  const settingsOf = Effect.fn("TeamWork.settingsOf")(function* (employee: EmployeeRef) {
    const [row] = yield* sql<SettingsRow>`
      SELECT * FROM t4_employee_settings WHERE ${whose(employee)}
    `;
    return row === undefined
      ? { kpis: [], workday: DEFAULT_WORKDAY }
      : {
          kpis: yield* decodeKpis(row.kpis_json),
          workday: yield* decodeWorkday(row.workday_json),
        };
  });

  const changeSettings = Effect.fn("TeamWork.changeSettings")(function* (
    employee: EmployeeRef,
    change: {
      readonly kpis?: ReadonlyArray<EmployeeKpi> | undefined;
      readonly workday?: EmployeeWorkday | undefined;
      readonly instructionsChanged?: boolean;
    },
  ) {
    if (!change.instructionsChanged && change.kpis === undefined && change.workday === undefined)
      return;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const before = yield* settingsOf(employee);
        if (change.instructionsChanged) {
          yield* sql`
            INSERT INTO t4_instruction_changes (company_id, employee_id, changed_at, kpis_json)
            VALUES (${employee.companyId}, ${employee.id}, ${yield* nowIso}, ${yield* encodeKpis(before.kpis)})
          `;
          if (change.kpis === undefined && change.workday === undefined) return;
        }
        const kpis = settled(change.kpis ?? before.kpis, before.kpis);
        const workday = change.workday ?? before.workday;
        yield* sql`
          INSERT INTO t4_employee_settings (company_id, employee_id, kpis_json, workday_json)
          VALUES (${employee.companyId}, ${employee.id}, ${yield* encodeKpis(kpis)}, ${yield* encodeWorkday(workday)})
          ON CONFLICT (company_id, employee_id)
          DO UPDATE SET kpis_json = excluded.kpis_json, workday_json = excluded.workday_json
        `;
        if (change.kpis === undefined || !kpis.some(({ focus }) => focus)) return;
        const others = yield* sql<SettingsRow>`
          SELECT * FROM t4_employee_settings
          WHERE company_id = ${employee.companyId} AND employee_id <> ${employee.id}
        `;
        for (const row of others) {
          const theirs = yield* decodeKpis(row.kpis_json);
          if (!theirs.some(({ focus }) => focus)) continue;
          yield* sql`
            UPDATE t4_employee_settings
            SET kpis_json = ${yield* encodeKpis(theirs.map(({ focus: _, ...kpi }) => kpi))}
            WHERE ${whose(refOf(row))}
          `;
        }
      }),
    );
  }, stored);

  /**
   * Calls booked since then that are the first with somebody, newest first. Later calls with the
   * same company are none, and one call with two new companies is one.
   */
  const bookingsSince = Effect.fnUntraced(function* (companyId: ProjectId, since: string) {
    // SQLite takes the uid from the row that has the MIN.
    const firsts = yield* sql<{
      readonly guest: string;
      readonly uid: string;
      readonly booked_at: string;
    }>`
      SELECT guest.value AS guest, uid, MIN(booked_at) AS booked_at
      FROM t4_bookings, json_each(guests_json) AS guest
      WHERE company_id = ${companyId} AND counts = 1
      GROUP BY guest.value HAVING MIN(booked_at) >= ${since} ORDER BY 3 DESC, 1
    `;
    const calls = new Map<string, { readonly guests: Array<string>; readonly booked_at: string }>();
    for (const { guest, uid, booked_at } of firsts) {
      const call = calls.get(uid);
      if (call === undefined) calls.set(uid, { guests: [guest], booked_at });
      else call.guests.push(guest);
    }
    return [...calls.values()];
  });

  const bookedOf = Effect.fnUntraced(function* (
    companyId: ProjectId,
    kpi: EmployeeKpi,
    now: DateTime.Zoned,
  ) {
    const [calendar] = yield* sql<{ readonly read_at: string | null }>`
      SELECT MIN(read_at) AS read_at FROM t4_booking_calendars WHERE company_id = ${companyId}
    `;
    const readAt = calendar?.read_at ?? null;
    if (readAt === null) {
      return {
        ...kpi,
        value: null,
        note: "T4 has not read a Google Calendar yet. Connect Google under Tools & connectors.",
      } satisfies EmployeeKpiStanding;
    }
    const booked = yield* bookingsSince(companyId, periodStart(now, kpi.per));
    const day = (iso: string) =>
      new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(Date.parse(iso));
    const notes = [
      ...(DateTime.toEpochMillis(now) - Date.parse(readAt) > CALENDAR_IS_OLD_AFTER_MS
        ? [`T4 could not read Google Calendar since ${day(readAt)}, so calls may be missing.`]
        : []),
      ...(booked.length === 0
        ? []
        : [
            `First calls with ${booked
              .slice(0, SHOWN_BOOKINGS)
              .map(({ guests, booked_at }) => `${guests.join(" and ")} (${day(booked_at)})`)
              .join(", ")}${booked.length > SHOWN_BOOKINGS ? " and others" : ""}.`,
          ]),
    ];
    return {
      ...kpi,
      value: booked.length,
      note: notes.length === 0 ? null : notes.join(" "),
    } satisfies EmployeeKpiStanding;
  });

  /**
   * Pull requests linked to their own chats that were merged since. Looked up by id, because the
   * list is read every few seconds.
   */
  const mergedSince = ({ companyId, id }: EmployeeRef, since: string) => {
    const chats = [1, 2, 3].flatMap((generation) => {
      const chat = employeeChatId(companyId, id, generation);
      return [chat, employeeWorkChatId(chat)];
    });
    return sql<{ readonly count: number }>`
      SELECT COUNT(DISTINCT json_extract(link.value, '$.url')) AS count
      FROM orchestration_v2_projection_threads AS thread,
        json_each(thread.payload_json, '$.pullRequests') AS link
      WHERE thread.thread_id IN ${sql.in(chats)}
        AND json_extract(link.value, '$.snapshot.state') = 'merged'
        AND julianday(json_extract(link.value, '$.snapshot.mergedAt')) >= julianday(${since})
    `;
  };

  const standingOf = Effect.fnUntraced(function* (
    employee: EmployeeRef,
    kpi: EmployeeKpi,
    now: DateTime.Zoned,
  ) {
    if (kpi.source === "calendar") return yield* bookedOf(employee.companyId, kpi, now);
    if (kpi.source === "pull_requests" || kpi.source === "email_answers") {
      const since = periodStart(now, kpi.per);
      const [row] = yield* kpi.source === "pull_requests"
        ? mergedSince(employee, since)
        : sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM t4_employee_mail
            WHERE ${whose(employee)} AND answered_at >= ${since}
          `;
      return { ...kpi, value: row?.count ?? 0, note: null } satisfies EmployeeKpiStanding;
    }
    const reports = yield* sql<{ readonly value: number; readonly note: string }>`
      SELECT value, note FROM t4_employee_reports
      WHERE ${whose(employee)} AND kpi = ${kpi.name} AND reported_at >= ${periodStart(now, kpi.per)}
      ORDER BY id DESC
    `;
    const [latest] = reports;
    return {
      ...kpi,
      value:
        latest === undefined
          ? null
          : kpi.counts === "latest"
            ? latest.value
            : reports.reduce((sum, { value }) => sum + value, 0),
      note: latest?.note ?? null,
    } satisfies EmployeeKpiStanding;
  });

  const focus = Effect.fn("TeamWork.focus")(function* (companyId: ProjectId) {
    const rows = yield* sql<SettingsRow>`
      SELECT * FROM t4_employee_settings WHERE company_id = ${companyId}
    `;
    for (const row of rows) {
      const kpi = (yield* decodeKpis(row.kpis_json)).find((one) => one.focus);
      if (kpi === undefined) continue;
      const employee = refOf(row);
      return { employee, kpi: yield* standingOf(employee, kpi, yield* localNow) };
    }
    return null;
  }, stored);

  // Compare equal spans, bounded by neighboring edits so another version never contributes.
  const changesOf = Effect.fnUntraced(function* (
    employee: EmployeeRef,
    kpis: readonly EmployeeKpi[],
    now: DateTime.Zoned,
  ) {
    const edits = yield* sql<{ readonly changed_at: string; readonly kpis_json: string }>`
      SELECT changed_at,kpis_json FROM t4_instruction_changes WHERE ${whose(employee)} ORDER BY id DESC LIMIT 4
    `;
    return yield* Effect.forEach(edits.slice(0, 3), (edit, index) =>
      Effect.gen(function* () {
        const at = edit.changed_at;
        const time = Date.parse(at);
        const next = edits[index - 1]?.changed_at;
        const previous = edits[index + 1]?.changed_at;
        const span = Math.min(
          7 * 86_400_000,
          (next ? Date.parse(next) : DateTime.toEpochMillis(now)) - time,
          previous ? time - Date.parse(previous) : Infinity,
        );
        const original = yield* decodeKpis(edit.kpis_json);
        if (span <= 0 || original.length === 0) return { at, readings: [] };
        const since = DateTime.formatIso(DateTime.makeUnsafe(time - span));
        const until = DateTime.formatIso(DateTime.makeUnsafe(time + span));
        const counted = original.filter(({ source }) => source === "calendar");
        const compared = original.filter(
          ({ source }) => source !== "pull_requests" && source !== "email_answers",
        );
        const booked = counted.length === 0 ? [] : yield* bookingsSince(employee.companyId, since);
        const reported = yield* sql<{
          readonly kpi: string;
          readonly value: number;
          readonly reported_at: string;
        }>`
        SELECT kpi,value,reported_at FROM t4_employee_reports
        WHERE ${whose(employee)} AND reported_at >= ${since}
          AND reported_at < ${until} ORDER BY id DESC
      `;
        const rows = [
          ...reported.filter(({ kpi }) => !counted.some(({ name }) => name === kpi)),
          ...counted.flatMap(({ name }) =>
            booked
              .filter(({ booked_at }) => booked_at < until)
              .map(({ booked_at }) => ({ kpi: name, value: 1, reported_at: booked_at })),
          ),
        ];
        const readings = compared.flatMap((kpi) => {
          if (
            !kpis.some(
              (current) =>
                current.name === kpi.name &&
                current.unit === kpi.unit &&
                current.counts === kpi.counts &&
                current.source === kpi.source &&
                current.how === kpi.how &&
                current.better === kpi.better &&
                current.per === kpi.per,
            )
          )
            return [];
          const value = (after: boolean) => {
            const matches = rows.filter(
              (row) => row.kpi === kpi.name && row.reported_at >= at === after,
            );
            if (!matches.length) return null;
            return kpi.counts === "latest"
              ? matches[0]!.value
              : matches.reduce((sum, row) => sum + row.value, 0);
          };
          const before = value(false),
            after = value(true);
          return before === null || after === null
            ? []
            : [
                {
                  name: kpi.name,
                  ...(kpi.unit ? { unit: kpi.unit } : {}),
                  lower: kpi.better === "lower",
                  before,
                  after,
                },
              ];
        });
        return { at, readings };
      }),
    );
  });
  const board = Effect.fn("TeamWork.board")(function* (employee: EmployeeRef) {
    const now = yield* localNow;
    const { kpis, workday } = yield* settingsOf(employee);
    const shownSince = DateTime.formatIso(
      DateTime.toUtc(DateTime.subtract(now, { milliseconds: FINISHED_SHOWN_MS })),
    );
    const rows = yield* sql<WorkRow>`
      SELECT * FROM t4_employee_work
      WHERE ${whose(employee)}
        AND (state NOT IN ('done', 'dropped') OR (state = 'done' AND asked_by IS NULL AND updated_at >= ${shownSince}))
      ORDER BY id
    `;
    const [rounds] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM t4_employee_rounds
      WHERE ${whose(employee)} AND failed = 0 AND kind <> 'check'
        AND started_at >= ${periodStart(now, "day")}
    `;
    return {
      employeeId: employee.id,
      kpis: yield* Effect.forEach(kpis, (kpi) => standingOf(employee, kpi, now)),
      work: (yield* Effect.forEach(rows, itemOf)).map(
        ({ employee: _, askedBy: __, conversation: ___, outside: ____, ...item }) => item,
      ),
      workday,
      roundsToday: rounds?.count ?? 0,
      instructionChanges: yield* changesOf(employee, kpis, now),
    } satisfies EmployeeBoard;
  }, stored);

  const find = Effect.fn("TeamWork.find")(function* (companyId: ProjectId, id: EmployeeWorkItemId) {
    const [row] = yield* sql<WorkRow>`
      SELECT * FROM t4_employee_work WHERE company_id = ${companyId} AND id = ${id}
    `.pipe(stored);
    if (row === undefined) return yield* invalid(`Nothing on the list has the number ${id}.`);
    return yield* itemOf(row).pipe(stored);
  });

  const add = Effect.fn("TeamWork.add")(function* (employee: EmployeeRef, work: NewWork) {
    const [open] = yield* sql<{ readonly count: number; readonly own: number | null }>`
      SELECT COUNT(*) AS count, SUM(origin = 'self') AS own FROM t4_employee_work
      WHERE ${whose(employee)} AND state NOT IN ('done', 'dropped')
    `.pipe(stored);
    // Mail keeps coming whatever is on the list, and losing it would be worse than a long one.
    if ((open?.count ?? 0) >= MAX_OPEN && work.from !== "email") {
      return yield* invalid(
        `The list is full (${MAX_OPEN} open items). Finish, join or drop some first.`,
      );
    }
    if (work.from === "self" && (open?.own ?? 0) >= MAX_OPEN_OWN_IDEAS) {
      return yield* invalid(
        `You have ${open?.own} open items you set yourself, and ${MAX_OPEN_OWN_IDEAS} is the most. Finish, join or drop the least useful first, or add this as a note to one of them.`,
      );
    }
    const at = yield* nowIso;
    const { conversation } = work;
    const [row] = yield* encodePeople(conversation?.people ?? []).pipe(
      Effect.flatMap(
        (people) => sql<WorkRow>`
          INSERT INTO t4_employee_work (
            company_id, employee_id, title, state, note, due_at, origin, asked_by,
            connector_id, conversation_id, message_id, people_json, outside, number, experiment, created_at, updated_at
          ) VALUES (
            ${employee.companyId}, ${employee.id}, ${work.title}, ${work.state ?? "now"},
            ${work.note ?? null}, ${work.dueAt ?? null}, ${work.from}, ${work.askedBy ?? null},
            ${conversation?.connectorId ?? null}, ${conversation?.conversationId ?? null},
            ${conversation?.messageId ?? null}, ${people}, ${work.outside === true ? 1 : 0},
            ${work.number ?? null}, ${work.experiment === true ? 1 : 0}, ${at}, ${at}
          ) RETURNING *
        `,
      ),
      stored,
    );
    return yield* itemOf(row!).pipe(stored);
  });

  const change = Effect.fn("TeamWork.change")(function* (item: WorkItem, next: WorkChange) {
    const { title = item.title, note = item.note, state = item.state } = next;
    const number = next.number ?? item.number ?? null;
    const dueAt =
      next.dueAt !== undefined
        ? next.dueAt
        : state === "later" || state === "waiting"
          ? item.dueAt
          : null;
    const getsOn =
      title !== item.title ||
      note !== item.note ||
      state !== item.state ||
      (dueAt !== item.dueAt && state !== "now");
    yield* sql`
      UPDATE t4_employee_work
      SET title = ${title}, state = ${state}, note = ${note}, due_at = ${dueAt},
        updated_at = ${getsOn ? yield* nowIso : item.updatedAt},
        number = ${number},
        check_state = ${state === "done" ? (next.check ?? item.check ?? null) : null},
        outside = MAX(outside, ${next.outside === true ? 1 : 0})
      WHERE id = ${item.id}
    `.pipe(stored);
    return yield* find(item.employee.companyId, item.id);
  });

  const ready = Effect.fn("TeamWork.ready")(function* (employee: EmployeeRef) {
    const rows = yield* sql<WorkRow>`
      SELECT * FROM t4_employee_work WHERE ${whose(employee)} AND state = 'now'
    `;
    if (rows.length === 0) return [];
    const now = yield* localNow;
    const { kpis } = yield* settingsOf(employee);
    const standings = yield* Effect.forEach(kpis, (kpi) => standingOf(employee, kpi, now));
    const team = yield* focus(employee.companyId);
    return (yield* Effect.forEach(rows, itemOf)).toSorted(
      byImportance({
        focus: team === null || isMet(team.kpi) ? null : team.kpi.name,
        behind: standings.filter((kpi) => !isMet(kpi)).map(({ name }) => name),
      }),
    );
  }, stored);

  const next = (employee: EmployeeRef) =>
    ready(employee).pipe(Effect.map(([first]) => first ?? null));

  const numberCalled = Effect.fn("TeamWork.numberCalled")(function* (
    employee: EmployeeRef,
    name: string,
  ) {
    const { kpis } = yield* settingsOf(employee).pipe(stored);
    const team = yield* focus(employee.companyId);
    const names = [
      ...new Set([...(team === null ? [] : [team.kpi.name]), ...kpis.map((kpi) => kpi.name)]),
    ];
    return (
      names.find((known) => known.toLowerCase() === name.toLowerCase()) ??
      (yield* invalid(
        `No number is called "${name}". ${names.length === 0 ? "The owner has not set any." : `There is: ${names.join("; ")}.`}`,
      ))
    );
  });

  const mailArrived = Effect.fn("TeamWork.mailArrived")(function* (
    employee: EmployeeRef,
    { title, note, from }: Parameters<TeamWork["Service"]["mailArrived"]>[1],
  ) {
    // A look at the mailbox that broke off halfway is done again.
    const known = yield* sql`
      SELECT 1 FROM t4_employee_work
      WHERE connector_id = ${from.connectorId} AND message_id = ${from.messageId}
    `.pipe(stored);
    if (known.length > 0) return;
    const now = yield* nowIso;
    yield* sql`
      UPDATE t4_employee_mail SET answered_at = COALESCE(answered_at, ${now})
      WHERE connector_id = ${from.connectorId} AND conversation_id = ${from.conversationId}
        AND ${whose(employee)}
    `.pipe(stored);
    // One that waits for the owner's answer goes on waiting. One about another conversation stays
    // apart, or whoever is in that one could be written to in this one.
    const [row] = yield* sql<WorkRow>`
      SELECT * FROM t4_employee_work
      WHERE ${whose(employee)} AND state NOT IN ('done', 'dropped', 'needs_owner') AND (
        (connector_id = ${from.connectorId} AND conversation_id = ${from.conversationId})
        OR (conversation_id IS NULL AND id = (
          SELECT item_id FROM t4_employee_mail
          WHERE connector_id = ${from.connectorId} AND conversation_id = ${from.conversationId}
        ))
      )
      ORDER BY id DESC LIMIT 1
    `.pipe(stored);
    if (row === undefined) {
      yield* add(employee, {
        title,
        note,
        from: "email",
        conversation: from,
        outside: true,
      });
      return;
    }
    const open = yield* itemOf(row).pipe(stored);
    const at = yield* nowIso;
    const people = [...new Set([...(open.conversation?.people ?? []), ...from.people])];
    const about = open.note === null ? note : `${note}\nBefore that: ${open.note}`.slice(0, 1_000);
    yield* encodePeople(people).pipe(
      Effect.flatMap(
        (addresses) => sql`
          UPDATE t4_employee_work
          SET state = 'now', due_at = NULL, note = ${about}, origin = 'email', outside = 1,
            connector_id = ${from.connectorId}, conversation_id = ${from.conversationId},
            message_id = ${from.messageId}, people_json = ${addresses}, updated_at = ${at}
          WHERE id = ${row.id}
        `,
      ),
      stored,
    );
  });

  return TeamWork.of({
    board,
    changeSettings,
    report: Effect.fn("TeamWork.report")(function* (employee, reports) {
      if (reports.length === 0) return;
      const { kpis } = yield* settingsOf(employee).pipe(stored);
      const rows = yield* Effect.forEach(reports, ({ kpi, value, note }) => {
        const known = kpis.find(({ name }) => name.toLowerCase() === kpi.toLowerCase());
        return known === undefined
          ? invalid(
              `No number is called "${kpi}". ${kpis.length === 0 ? "The owner has not set any." : `There is: ${kpis.map(({ name }) => name).join("; ")}.`}`,
            )
          : (known.source ?? "reports") !== "reports"
            ? invalid(`T4 counts "${known.name}" itself. Leave it out of your report.`)
            : Effect.succeed({ kpi: known.name, value, note });
      });
      const at = yield* nowIso;
      yield* sql
        .withTransaction(
          Effect.forEach(
            rows,
            ({ kpi, value, note }) => sql`
              INSERT INTO t4_employee_reports (company_id, employee_id, kpi, value, note, reported_at)
              VALUES (${employee.companyId}, ${employee.id}, ${kpi}, ${value}, ${note}, ${at})
            `,
            { discard: true },
          ),
        )
        .pipe(stored);
    }),
    add,
    find,
    change,
    questionAbout: Effect.fn("TeamWork.questionAbout")(function* (item) {
      const [row] = yield* sql<WorkRow>`
        SELECT * FROM t4_employee_work WHERE asked_by = ${item.id} ORDER BY id DESC LIMIT 1
      `;
      return row === undefined ? null : yield* itemOf(row);
    }, stored),
    wake: Effect.fn("TeamWork.wake")(function* (now) {
      const at = DateTime.formatIso(DateTime.toUtc(now));
      yield* sql`
        UPDATE t4_employee_work SET state = 'now', due_at = NULL
        WHERE state IN ('later', 'waiting') AND due_at IS NOT NULL AND due_at <= ${at}
      `;
    }, stored),
    atWork: sql<{ readonly company_id: ProjectId; readonly employee_id: string }>`
      SELECT company_id, employee_id FROM t4_employee_work WHERE state = 'now'
      UNION
      SELECT company_id, employee_id FROM t4_employee_settings WHERE kpis_json <> '[]'
    `.pipe(
      Effect.map((rows) => rows.map(refOf)),
      stored,
    ),
    focus,
    numberCalled,
    ready,
    next,
    isStuck: Effect.fn("TeamWork.isStuck")(function* (item) {
      const [rounds] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM t4_employee_rounds
        WHERE item_id = ${item.id} AND kind = 'work' AND failed = 0
          AND started_at >= ${item.updatedAt}
      `;
      return (rounds?.count ?? 0) >= IDLE_ROUNDS;
    }, stored),
    beginRound: Effect.fn("TeamWork.beginRound")(function* (employee, { messageId, itemId, kind }) {
      yield* sql`
        INSERT INTO t4_employee_rounds (
          message_id, company_id, employee_id, item_id, kind, started_at
        ) VALUES (
          ${messageId}, ${employee.companyId}, ${employee.id}, ${itemId}, ${kind}, ${yield* nowIso}
        )
      `;
    }, stored),
    forgetRound: Effect.fn("TeamWork.forgetRound")(function* (messageId) {
      yield* sql`DELETE FROM t4_employee_rounds WHERE message_id = ${messageId}`;
    }, stored),
    failRound: Effect.fn("TeamWork.failRound")(function* (messageId) {
      yield* sql`UPDATE t4_employee_rounds SET failed = 1 WHERE message_id = ${messageId}`;
    }, stored),
    round: Effect.fn("TeamWork.round")(function* (messageId) {
      const [round] = yield* sql<RoundRow>`
        SELECT * FROM t4_employee_rounds WHERE message_id = ${messageId}
      `;
      return round === undefined ? null : yield* roundOf(round);
    }, stored),
    lastRound: Effect.fn("TeamWork.lastRound")(function* (employee) {
      const [round] = yield* sql<RoundRow>`
        SELECT * FROM t4_employee_rounds WHERE ${whose(employee)}
        ORDER BY started_at DESC, rowid DESC LIMIT 1
      `;
      return round === undefined ? null : yield* roundOf(round);
    }, stored),
    roundsSince: Effect.fn("TeamWork.roundsSince")(function* (employee, at) {
      const rounds = yield* sql<RoundRow>`
        SELECT * FROM t4_employee_rounds
        WHERE ${whose(employee)} AND started_at >= COALESCE((
          SELECT MAX(started_at) FROM t4_employee_rounds
          WHERE ${whose(employee)} AND started_at <= ${DateTime.formatIso(at)}
        ), '')
        ORDER BY started_at DESC, rowid DESC LIMIT ${LATER_ROUNDS}
      `;
      return yield* Effect.forEach(rounds, roundOf);
    }, stored),
    lastRoundAt: Effect.fn("TeamWork.lastRoundAt")(function* (employee, kind) {
      const [round] = yield* sql<{ readonly started_at: string }>`
        SELECT started_at FROM t4_employee_rounds
        WHERE ${whose(employee)} AND kind = ${kind} AND failed = 0
        ORDER BY started_at DESC LIMIT 1
      `;
      return round?.started_at ?? null;
    }, stored),
    toCheck: Effect.fn("TeamWork.toCheck")(function* (employee) {
      // One that gave no verdict twice stays as it is, and shows as not checked.
      const [row] = yield* sql<WorkRow>`
        SELECT * FROM t4_employee_work AS item
        WHERE ${whose(employee)} AND state = 'done' AND check_state = 'due' AND (
          SELECT COUNT(*) FROM t4_employee_rounds
          WHERE item_id = item.id AND kind = 'check' AND failed = 0
            AND started_at >= item.updated_at
        ) < ${IDLE_ROUNDS}
        ORDER BY updated_at LIMIT 1
      `;
      return row === undefined ? null : yield* itemOf(row);
    }, stored),
    wasCorrectedToday: Effect.fn("TeamWork.wasCorrectedToday")(function* (employee) {
      const rows = yield* sql`
        SELECT 1 FROM t4_employee_rounds AS round
        JOIN t4_employee_work AS item ON item.id = round.item_id
        WHERE round.company_id = ${employee.companyId} AND round.employee_id = ${employee.id}
          AND round.kind = 'check' AND round.failed = 0
          AND round.started_at >= ${yield* dayStart} AND item.check_state IS NULL
        LIMIT 1
      `;
      return rows.length > 0;
    }, stored),
    mayExperiment: Effect.fn("TeamWork.mayExperiment")(function* (employee) {
      if ((yield* settingsOf(employee)).kpis.length === 0) return false;
      const lastWeek = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 7 }));
      const rows = yield* sql`
        SELECT 1 FROM t4_employee_work
        WHERE ${whose(employee)} AND experiment = 1
          AND (state NOT IN ('done', 'dropped') OR created_at >= ${lastWeek})
        LIMIT 1
      `;
      return rows.length === 0;
    }, stored),
    roundsToday: Effect.fn("TeamWork.roundsToday")(function* (companyId) {
      const [row] = yield* sql<{ readonly count: number; readonly failed: number | null }>`
        SELECT COUNT(*) AS count, SUM(failed) AS failed FROM t4_employee_rounds
        WHERE company_id = ${companyId} AND started_at >= ${yield* dayStart}
      `;
      const failed = row?.failed ?? 0;
      return { done: (row?.count ?? 0) - failed, failed };
    }, stored),
    closeDay: Effect.fn("TeamWork.closeDay")(function* (companyId) {
      const rows = yield* sql`
        INSERT OR IGNORE INTO t4_team_days (company_id, day)
        VALUES (${companyId}, ${DateTime.formatIsoDate(yield* localNow)}) RETURNING day
      `;
      return rows.length > 0;
    }, stored),
    standIn: Effect.fn("TeamWork.standIn")(function* (employee) {
      const [row] = yield* sql<{ readonly own_json: string; readonly stand_in_json: string }>`
        SELECT own_json, stand_in_json FROM t4_employee_stand_ins WHERE ${whose(employee)}
      `;
      return row === undefined
        ? null
        : {
            own: yield* decodeSelection(row.own_json),
            standIn: yield* decodeSelection(row.stand_in_json),
          };
    }, stored),
    setStandIn: Effect.fn("TeamWork.setStandIn")(function* (employee, change) {
      if (change === null) {
        yield* sql`DELETE FROM t4_employee_stand_ins WHERE ${whose(employee)}`;
        return;
      }
      yield* sql`
        INSERT INTO t4_employee_stand_ins (company_id, employee_id, own_json, stand_in_json)
        VALUES (
          ${employee.companyId}, ${employee.id}, ${yield* encodeSelection(change.own)},
          ${yield* encodeSelection(change.standIn)}
        )
        ON CONFLICT (company_id, employee_id)
        DO UPDATE SET own_json = excluded.own_json, stand_in_json = excluded.stand_in_json
      `;
    }, stored),
    noteMail: Effect.fn("TeamWork.noteMail")(function* (employee, mail) {
      yield* sql`
        INSERT INTO t4_employee_mail (
          connector_id, conversation_id, company_id, employee_id, item_id, started_by, sent_at
        ) VALUES (
          ${mail.connectorId}, ${mail.conversationId}, ${employee.companyId}, ${employee.id},
          ${mail.itemId}, ${mail.started ? employee.id : null}, ${yield* nowIso}
        )
        ON CONFLICT (connector_id, conversation_id)
        DO UPDATE SET company_id = excluded.company_id, employee_id = excluded.employee_id,
          item_id = COALESCE(excluded.item_id, item_id)
      `;
    }, stored),
    whoWroteIn: Effect.fn("TeamWork.whoWroteIn")(function* (connectorId, conversationId) {
      const [row] = yield* sql<{ readonly company_id: ProjectId; readonly employee_id: string }>`
        SELECT company_id, employee_id FROM t4_employee_mail
        WHERE connector_id = ${connectorId} AND conversation_id = ${conversationId}
      `;
      return row === undefined ? null : refOf(row);
    }, stored),
    startedToday: Effect.fn("TeamWork.startedToday")(function* (employee) {
      const [row] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM t4_employee_mail
        WHERE company_id = ${employee.companyId} AND started_by = ${employee.id}
          AND sent_at >= ${yield* dayStart}
      `;
      return row?.count ?? 0;
    }, stored),
    oneMailAtATime: sending.withPermit,
    mailArrived,
    mailSearches: sql<SettingsRow>`SELECT * FROM t4_employee_settings`.pipe(
      Effect.flatMap(
        Effect.forEach((row) =>
          decodeWorkday(row.workday_json).pipe(
            Effect.map(({ mailSearch }) => ({ employee: refOf(row), search: mailSearch })),
          ),
        ),
      ),
      Effect.map((all) =>
        all.flatMap(({ employee, search }) => (search === null ? [] : [{ employee, search }])),
      ),
      stored,
    ),
    expectsMail: sql`
      SELECT 1 WHERE EXISTS (SELECT 1 FROM t4_employee_rounds)
        OR EXISTS (SELECT 1 FROM t4_employee_mail)
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      stored,
    ),
    mailCursor: Effect.fn("TeamWork.mailCursor")(function* (connectorId) {
      const [row] = yield* sql<{ readonly history_id: string }>`
        SELECT history_id FROM t4_mail_cursors WHERE connector_id = ${connectorId}
      `;
      return row?.history_id ?? null;
    }, stored),
    setMailCursor: Effect.fn("TeamWork.setMailCursor")(function* (connectorId, historyId) {
      yield* sql`
        INSERT INTO t4_mail_cursors (connector_id, history_id) VALUES (${connectorId}, ${historyId})
        ON CONFLICT (connector_id) DO UPDATE SET history_id = excluded.history_id
      `;
    }, stored),
    countsBookings: sql<SettingsRow>`SELECT * FROM t4_employee_settings`.pipe(
      Effect.flatMap(
        Effect.forEach((row) =>
          decodeKpis(row.kpis_json).pipe(
            Effect.map((kpis) =>
              kpis.some(({ source }) => source === "calendar") ? [refOf(row)] : [],
            ),
          ),
        ),
      ),
      Effect.map((all) => [
        ...new Map(all.flat().map((employee) => [employee.companyId, employee])).values(),
      ]),
      stored,
    ),
    bookingCursor: Effect.fn("TeamWork.bookingCursor")(function* (companyId, connectorId) {
      const [row] = yield* sql<{ readonly sync_token: string }>`
        SELECT sync_token FROM t4_booking_calendars
        WHERE company_id = ${companyId} AND connector_id = ${connectorId}
      `;
      return row?.sync_token ?? null;
    }, stored),
    saveBookings: Effect.fn("TeamWork.saveBookings")(function* (companyId, connectorId, found) {
      const at = yield* nowIso;
      const here = sql`company_id = ${companyId} AND connector_id = ${connectorId}`;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO t4_booking_calendars (company_id, connector_id, sync_token, started_at, read_at)
            VALUES (${companyId}, ${connectorId}, ${found.syncToken}, ${at}, ${at})
            ON CONFLICT (company_id, connector_id)
            DO UPDATE SET sync_token = excluded.sync_token, read_at = excluded.read_at
          `;
          const [calendar] = yield* sql<{ readonly started_at: string }>`
            SELECT started_at FROM t4_booking_calendars WHERE ${here}
          `;
          const known = new Map(
            (yield* sql<{
              readonly event_id: string;
              readonly booked_at: string | null;
              readonly ends_at: string | null;
            }>`SELECT event_id, booked_at, ends_at FROM t4_bookings WHERE ${here}`).map((row) => [
              row.event_id,
              row,
            ]),
          );
          // A call that took place was booked, whatever happens to its event later.
          const isOver = (endsAt: string | null | undefined) => endsAt != null && endsAt <= at;
          const turnOff = (eventId: string) =>
            sql`UPDATE t4_bookings SET counts = 0 WHERE ${here} AND event_id = ${eventId}`;
          for (const change of found.changes) {
            const before = known.get(change.eventId);
            if (change.state === "left_out") {
              if (before !== undefined) yield* turnOff(change.eventId);
              continue;
            }
            if (change.state === "off" && isOver(before?.ends_at)) continue;
            const { details } = change;
            if (details === undefined) {
              if (before !== undefined) yield* turnOff(change.eventId);
              continue;
            }
            const isBooked = change.state === "booked";
            // Google does not say when a guest accepted. For an event T4 already follows, or one
            // made since, that is this change. For an older one it is unknown, so the day it was
            // made has to do.
            const bookedNow =
              before !== undefined || details.createdAt >= calendar!.started_at
                ? details.updatedAt
                : details.createdAt;
            const bookedAt = before?.booked_at ?? (isBooked ? bookedNow : null);
            yield* sql`
              INSERT INTO t4_bookings (
                company_id, connector_id, event_id, uid, guests_json, counts, booked_at, ends_at
              ) VALUES (
                ${companyId}, ${connectorId}, ${change.eventId}, ${details.uid},
                ${yield* encodePeople(details.guests)},
                ${isBooked ? 1 : 0}, ${bookedAt}, ${details.endsAt}
              )
              ON CONFLICT (company_id, connector_id, event_id)
              DO UPDATE SET guests_json = excluded.guests_json, counts = excluded.counts,
                booked_at = excluded.booked_at, ends_at = excluded.ends_at
            `;
          }
          if (!found.isAll) return;
          // Deleted while Google no longer kept track for T4.
          const listed = new Set(found.changes.map(({ eventId }) => eventId));
          for (const [eventId, { ends_at }] of known) {
            if (!listed.has(eventId) && !isOver(ends_at)) yield* turnOff(eventId);
          }
        }),
      );
    }, stored),
    keepBookingsOf: Effect.fn("TeamWork.keepBookingsOf")(function* (companyId, connectorIds) {
      const calendars = yield* sql<{ readonly connector_id: ConnectorId }>`
        SELECT connector_id FROM t4_booking_calendars WHERE company_id = ${companyId}
      `;
      for (const { connector_id: id } of calendars) {
        if (connectorIds.includes(id)) continue;
        yield* sql`DELETE FROM t4_bookings WHERE company_id = ${companyId} AND connector_id = ${id}`;
        yield* sql`
          DELETE FROM t4_booking_calendars WHERE company_id = ${companyId} AND connector_id = ${id}
        `;
      }
    }, stored),
    remove: Effect.fn("TeamWork.remove")(function* (employee) {
      yield* sql.withTransaction(
        Effect.gen(function* () {
          // A teammate who waits for an answer from someone who left goes on without it.
          yield* sql`
            UPDATE t4_employee_work SET state = 'now', due_at = NULL
            WHERE state = 'waiting' AND id IN (
              SELECT asked_by FROM t4_employee_work
              WHERE ${whose(employee)} AND asked_by IS NOT NULL AND state NOT IN ('done', 'dropped')
            )
          `;
          // And nobody has to answer what only they wanted to know.
          yield* sql`
            UPDATE t4_employee_work SET state = 'dropped', updated_at = ${yield* nowIso}
            WHERE state NOT IN ('done', 'dropped') AND asked_by IN (
              SELECT id FROM t4_employee_work WHERE ${whose(employee)}
            )
          `;
          yield* sql`DELETE FROM t4_employee_work WHERE ${whose(employee)}`;
          yield* sql`DELETE FROM t4_instruction_changes WHERE ${whose(employee)}`;
          yield* sql`DELETE FROM t4_employee_settings WHERE ${whose(employee)}`;
          yield* sql`DELETE FROM t4_employee_reports WHERE ${whose(employee)}`;
          yield* sql`DELETE FROM t4_employee_rounds WHERE ${whose(employee)}`;
          yield* sql`DELETE FROM t4_employee_mail WHERE ${whose(employee)}`;
          yield* sql`DELETE FROM t4_employee_stand_ins WHERE ${whose(employee)}`;
        }),
      );
    }, stored),
  });
});

export const layer = Layer.effect(TeamWork, make);
