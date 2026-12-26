import { useAtomValue } from "@effect/atom-react";
import { lazy, type ReactNode, Suspense, useState } from "react";

import { emailAccountsAtom } from "~/state/email";

const AttachEmailDialog = lazy(async () => ({
  default: (await import("./AttachEmailDialog")).AttachEmailDialog,
}));

/** For the message box's attach menu. `open` is missing while no mailbox is connected. */
export function useAttachEmail(onPickFiles: (files: Array<File>) => void): {
  readonly open: (() => void) | undefined;
  readonly dialog: ReactNode;
} {
  const { accounts } = useAtomValue(emailAccountsAtom);
  const [picking, setPicking] = useState(false);
  return {
    open: accounts.length === 0 ? undefined : () => setPicking(true),
    dialog: picking ? (
      <Suspense fallback={null}>
        <AttachEmailDialog onPick={onPickFiles} onClose={() => setPicking(false)} />
      </Suspense>
    ) : null,
  };
}
