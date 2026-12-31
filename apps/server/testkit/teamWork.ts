import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import EmployeeWork from "../src/persistence/T4Migrations/006_EmployeeWork.ts";
import InstructionChanges from "../src/persistence/T4Migrations/007_InstructionChanges.ts";
import WorkNumber from "../src/persistence/T4Migrations/008_WorkNumber.ts";
import Bookings from "../src/persistence/T4Migrations/009_Bookings.ts";
import SteadyWork from "../src/persistence/T4Migrations/010_SteadyWork.ts";
import * as TeamWork from "../src/t4/team/TeamWork.ts";

/** The real lists and numbers of AI employees, in a database of their own. */
export const layerTeamWork = TeamWork.layer.pipe(
  Layer.provide(
    Layer.effectDiscard(
      Effect.all([EmployeeWork, InstructionChanges, WorkNumber, Bookings, SteadyWork], {
        discard: true,
      }),
    ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
  ),
);
