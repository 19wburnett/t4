import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_employee_settings (
      company_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      kpis_json TEXT NOT NULL,
      workday_json TEXT NOT NULL,
      PRIMARY KEY (company_id, employee_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_employee_reports (
      id INTEGER PRIMARY KEY,
      company_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      kpi TEXT NOT NULL,
      value REAL NOT NULL,
      note TEXT NOT NULL,
      reported_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_employee_reports
    ON t4_employee_reports (company_id, employee_id, kpi, reported_at)
  `;

  // asked_by is the item of a teammate whose question this one is. outside is set on work that an
  // email from a stranger led to, however many items ago: its rounds may reach nobody else unasked.
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_employee_work (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      title TEXT NOT NULL,
      state TEXT NOT NULL,
      note TEXT,
      due_at TEXT,
      origin TEXT NOT NULL,
      asked_by INTEGER,
      connector_id TEXT,
      conversation_id TEXT,
      message_id TEXT,
      people_json TEXT NOT NULL DEFAULT '[]',
      outside INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_employee_work
    ON t4_employee_work (company_id, employee_id, state)
  `;

  // One row per turn T4 started for an employee, named by the message that started it. One that
  // failed did no work, so it counts neither for the day nor against its item.
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_employee_rounds (
      message_id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      item_id INTEGER,
      failed INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_employee_rounds
    ON t4_employee_rounds (company_id, employee_id, started_at)
  `;

  // Who an answer in an email conversation goes to: whoever wrote in it last, and what it was for.
  // started_by is whose limit for a day it counts for, which stays so when someone else goes on.
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_employee_mail (
      connector_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      item_id INTEGER,
      started_by TEXT,
      sent_at TEXT NOT NULL,
      PRIMARY KEY (connector_id, conversation_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_mail_cursors (
      connector_id TEXT PRIMARY KEY,
      history_id TEXT NOT NULL
    )
  `;
});
