import { createDecisionQueueEnvironmentAtoms } from "@t3tools/client-runtime/state/decisionQueue";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";

export const decisionQueueEnvironment = createDecisionQueueEnvironmentAtoms(
  connectionAtomRuntime,
  environmentThreadShells.environmentThreadsAtom,
);
