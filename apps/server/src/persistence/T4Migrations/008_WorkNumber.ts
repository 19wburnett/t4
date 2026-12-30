import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_employee_work)`;
  if (columns.some(({ name }) => name === "number")) return;
  yield* sql`ALTER TABLE t4_employee_work ADD COLUMN number TEXT`;
});
