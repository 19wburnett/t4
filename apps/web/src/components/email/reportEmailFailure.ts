import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { m } from "~/t4/messages";

import { toastManager } from "../ui/toast";

/** Tells the owner when something they did with an email did not work. */
export function reportEmailFailure(
  title: string,
  result: Parameters<typeof squashAtomCommandFailure>[0] &
    Parameters<typeof isAtomCommandInterrupted>[0],
) {
  if (isAtomCommandInterrupted(result)) return;
  toastManager.add({
    type: "error",
    title,
    description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
  });
}
