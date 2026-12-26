import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";

import { toastManager } from "../ui/toast";

/** Tells the user when a change to the team did not work. */
export function reportTeamFailure(
  title: string,
  result: Parameters<typeof squashAtomCommandFailure>[0],
) {
  const error = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}
