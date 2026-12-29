import { createTeamRoster } from "@t3tools/client-runtime/state/team";
import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentThreadShells } from "./threads.ts";
import { environmentSession } from "./session.ts";
import { serverEnvironment } from "./server.ts";
export const {
  teamEnvironment,
  hasEmployeeWorkAtom,
  placeTeamAtom,
  coverageAtom,
  companyBrainEnvironment,
} = createTeamRoster(
  connectionAtomRuntime,
  environmentThreadShells,
  environmentSession,
  serverEnvironment,
);
