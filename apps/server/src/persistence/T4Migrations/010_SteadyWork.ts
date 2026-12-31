import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const add = Effect.fnUntraced(function* (table: string, column: string, type: string) {
    const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(${sql(table)})`;
    if (columns.some(({ name }) => name === column)) return;
    yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN ${sql(column)} ${sql.literal(type)}`;
  });
  yield* add("t4_employee_work", "check_state", "TEXT");
  yield* add("t4_employee_work", "experiment", "INTEGER NOT NULL DEFAULT 0");
  yield* add("t4_employee_rounds", "kind", "TEXT NOT NULL DEFAULT 'work'");
  yield* sql`UPDATE t4_employee_rounds SET kind = 'plan' WHERE item_id IS NULL`;
  yield* add("t4_employee_mail", "answered_at", "TEXT");

  // The model an employee goes back to once its provider works again, and the one standing in.
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_employee_stand_ins (
      company_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      own_json TEXT NOT NULL,
      stand_in_json TEXT NOT NULL,
      PRIMARY KEY (company_id, employee_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_team_days (
      company_id TEXT NOT NULL,
      day TEXT NOT NULL,
      PRIMARY KEY (company_id, day)
    )
  `;
});
