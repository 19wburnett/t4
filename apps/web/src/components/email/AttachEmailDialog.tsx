import { useAtomValue } from "@effect/atom-react";
import type { EmailConversationId } from "@t3tools/contracts/email";
import { T, useGT, Var } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { type EmailAccount, emailAccountsAtom, emailEnvironment } from "~/state/email";
import { useDebouncedValue } from "~/state/queries";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { EmailList } from "./EmailList";
import { reportEmailFailure } from "./reportEmailFailure";
import { useEmailAsFiles } from "./useEmailFiles";
import { useStillOpen } from "./useStillOpen";

const SEARCH_DELAY_MS = 350;

/** Picks an email for the message being written, with everything that is attached to it. */
export function AttachEmailDialog(props: {
  readonly onPick: (files: Array<File>) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { accounts } = useAtomValue(emailAccountsAtom);
  const [address, setAddress] = useState<string | null>(null);
  const [text, setText] = useState("");
  const query = useDebouncedValue(text.trim(), SEARCH_DELAY_MS);
  const account = accounts.find((candidate) => candidate.address === address) ?? accounts[0];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="h-[min(85dvh,40rem)] max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Attach an email</T>
          </DialogTitle>
          <DialogDescription>
            <T>The agent gets the whole conversation and the files in it.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="min-h-0 flex-1">
          <div className="flex h-full flex-col gap-3">
            {accounts.length > 1 && account !== undefined ? (
              <Select value={account.address} onValueChange={setAddress}>
                <SelectTrigger size="sm" aria-label={gt`Email account`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {accounts.map((candidate) => (
                    <SelectItem key={candidate.address} value={candidate.address}>
                      {candidate.address}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            <InputGroup>
              <InputGroupAddon>
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                autoFocus
                type="search"
                value={text}
                maxLength={500}
                onChange={(event) => setText(event.currentTarget.value)}
                placeholder={gt`Search all mail`}
                aria-label={gt`Search all mail`}
              />
            </InputGroup>
            {account === undefined ? null : (
              <EmailPicker
                key={`${account.address}:${query}`}
                account={account}
                query={query}
                onPick={(files) => {
                  props.onPick(files);
                  props.onClose();
                }}
              />
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function EmailPicker(props: {
  readonly account: EmailAccount;
  readonly query: string;
  readonly onPick: (files: Array<File>) => void;
}) {
  const { account, query } = props;
  const gt = useGT();
  const [picked, setPicked] = useState<EmailConversationId | null>(null);
  // The list can know of a newer message than what was read the last time.
  const read = useAtomQueryRunner(emailEnvironment.conversation, {
    reportFailure: false,
    refresh: true,
  });
  const asFiles = useEmailAsFiles(account);
  const stillOpen = useStillOpen();
  const pick = async (id: EmailConversationId) => {
    if (picked !== null) return;
    setPicked(id);
    const conversation = await read({
      environmentId: account.environmentId,
      input: { connectorId: account.connectorId, conversationId: id },
    });
    if (!stillOpen.current) return;
    if (conversation._tag === "Failure") {
      setPicked(null);
      reportEmailFailure(gt`Could not attach this email`, conversation);
      return;
    }
    const files = await asFiles(conversation.value);
    if (stillOpen.current) props.onPick([...files]);
  };
  return (
    <div
      className="relative -mx-2 min-h-0 flex-1 overflow-y-auto"
      aria-busy={picked !== null}
      inert={picked !== null}
    >
      <EmailList
        account={account}
        mailbox="inbox"
        query={query}
        openId={picked}
        onOpen={({ id }) => void pick(id)}
        empty={
          <p className="px-2 py-4 text-sm text-muted-foreground">
            {query === "" ? (
              <T>Your inbox is empty</T>
            ) : (
              <T>
                Nothing matches “<Var>{query}</Var>”.
              </T>
            )}
          </p>
        }
      />
      {picked === null ? null : (
        <div className="sticky bottom-4 flex justify-center">
          <span className="flex items-center gap-2 rounded-full border bg-popover px-3 py-1.5 text-sm shadow-sm">
            <Spinner />
            <T>Getting the email and its files…</T>
          </span>
        </div>
      )}
    </div>
  );
}
