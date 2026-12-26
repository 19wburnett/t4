import { createCompanyBrainEnvironmentAtoms } from "@t3tools/client-runtime/state/companyBrain";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";

export const companyBrainEnvironment = createCompanyBrainEnvironmentAtoms(
  connectionAtomRuntime,
  environmentThreadShells.environmentThreadsAtom,
);
