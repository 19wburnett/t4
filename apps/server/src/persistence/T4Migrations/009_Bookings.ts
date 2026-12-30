import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_booking_calendars (
      company_id TEXT NOT NULL,
      connector_id TEXT NOT NULL,
      sync_token TEXT NOT NULL,
      started_at TEXT NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (company_id, connector_id)
    )
  `;
  // Events with someone from outside. booked_at stays when a call is cancelled, so one that is on
  // again counts for the day it was first booked. guests_json lists who accepted. uid is the same on every guest's calendar.
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_bookings (
      company_id TEXT NOT NULL,
      connector_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      uid TEXT NOT NULL,
      guests_json TEXT NOT NULL,
      counts INTEGER NOT NULL,
      booked_at TEXT,
      ends_at TEXT,
      PRIMARY KEY (company_id, connector_id, event_id)
    )
  `;
});
