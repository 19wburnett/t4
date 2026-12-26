import { createDecisionQueueEnvironmentAtoms } from "@t3tools/client-runtime/state/decisionQueue";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentThreadShells } from "./threads.ts";

export const decisionQueueEnvironment = createDecisionQueueEnvironmentAtoms(
  connectionAtomRuntime,
  environmentThreadShells.environmentThreadsAtom,
);
