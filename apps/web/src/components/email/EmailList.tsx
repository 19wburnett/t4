import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { emailPersonName } from "@t3tools/client-runtime/email";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type {
  EmailConversationId,
  EmailConversationSummary,
  EmailListInput,
} from "@t3tools/contracts/email";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import { PaperclipIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { type EmailAccount, emailEnvironment } from "~/state/email";

import { RelativeTime } from "../RelativeTime";
import { useConnectorSignIn } from "../settings/useConnectorSignIn";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

export type EmailMailbox = EmailListInput["mailbox"];

/**
 * What was just done to conversations here, before Gmail's list shows it: each with when its
 * newest message had come. A newer one makes the mark void, as someone answered since.
 */
export type EmailMarks = ReadonlyMap<EmailConversationId, string>;

interface EmailListProps {
  readonly account: EmailAccount;
  readonly mailbox: EmailMailbox;
  /** Blank for the inbox. */
  readonly query: string;
  readonly openId?: EmailConversationId | null;
  /** Conversations just archived or moved to the trash. */
  readonly hidden?: EmailMarks;
  /** Conversations just opened. */
  readonly seen?: EmailMarks;
  readonly onOpen: (conversation: EmailConversationSummary) => void;
  /** Stands in for an empty first page. */
  readonly empty: ReactNode;
}

/** Conversations of one account, newest first, a page at a time. */
export function EmailList(props: EmailListProps) {
  // Each page is its own request, named by where the one before it ended.
  const [cursors, setCursors] = useState<ReadonlyArray<string | null>>([null]);
  return (
    <div className="flex flex-col gap-0.5">
      {cursors.map((cursor, index) => (
        <EmailPageOf
          key={cursor ?? "first"}
          {...props}
          cursor={cursor}
          onMore={
            index === cursors.length - 1 ? (next) => setCursors([...cursors, next]) : undefined
          }
        />
      ))}
    </div>
  );
}

function EmailPageOf(
  props: EmailListProps & {
    readonly cursor: string | null;
    readonly onMore: ((cursor: string) => void) | undefined;
  },
) {
  const { account, cursor, query, hidden, seen } = props;
  const messages = useMessages();
  const listAtom = emailEnvironment.list({
    environmentId: account.environmentId,
    input: {
      connectorId: account.connectorId,
      mailbox: props.mailbox,
      ...(query === "" ? {} : { query }),
      ...(cursor === null ? {} : { cursor }),
    },
  });
  const result = useAtomValue(listAtom);
  const refresh = useAtomRefresh(listAtom);
  const page = AsyncResult.getOrElse(result, () => null);
  const failure = result.waiting ? null : Option.getOrNull(AsyncResult.error(result));
  if (page === null && failure === null) {
    return (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    );
  }
  const shown = page?.conversations.filter(({ id, at }) => hidden?.get(id) !== at) ?? [];
  const nextCursor = page?.nextCursor ?? null;
  return (
    <>
      {failure === null ? null : (
        <EmailFailure
          account={account}
          message={thrownErrorMessage(failure, messages)}
          signedOut={"reason" in failure && (failure.reason as string) === "auth_failed"}
          onRetry={refresh}
        />
      )}
      {shown.map((conversation) => (
        <EmailRow
          key={conversation.id}
          conversation={conversation}
          unread={conversation.unread && seen?.get(conversation.id) !== conversation.at}
          selected={conversation.id === props.openId}
          onOpen={() => props.onOpen(conversation)}
        />
      ))}
      {page !== null && shown.length === 0 && cursor === null && nextCursor === null
        ? props.empty
        : null}
      {nextCursor !== null && props.onMore ? (
        <Button
          size="sm"
          variant="ghost-muted"
          className="self-center"
          onClick={() => props.onMore?.(nextCursor)}
        >
          <T context="button, loads older emails">Show older</T>
        </Button>
      ) : null}
    </>
  );
}

/** Why the list is not up to date. Google can sign T4 out, after a password change for example. */
function EmailFailure(props: {
  readonly account: EmailAccount;
  readonly message: string | null;
  readonly signedOut: boolean;
  readonly onRetry: () => void;
}) {
  const signIn = useConnectorSignIn(props.account.environmentId, props.onRetry);
  return (
    <Alert variant="warning">
      <AlertDescription>
        {props.signedOut ? (
          <T>
            Google signed T4 out of <Var>{props.account.address}</Var>.
          </T>
        ) : (
          props.message
        )}
      </AlertDescription>
      <AlertAction>
        {props.signedOut ? (
          <Button
            size="xs"
            disabled={signIn.status !== "idle"}
            onClick={() => void signIn.start("google")}
          >
            <T>Sign in again</T>
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={props.onRetry}>
            <RefreshCwIcon aria-hidden />
            <T>Try again</T>
          </Button>
        )}
      </AlertAction>
    </Alert>
  );
}

function EmailRow(props: {
  readonly conversation: EmailConversationSummary;
  readonly unread: boolean;
  readonly selected: boolean;
  readonly onOpen: () => void;
}) {
  const { conversation, unread } = props;
  const gt = useGT();
  return (
    <button
      type="button"
      aria-current={props.selected ? "true" : undefined}
      onClick={props.onOpen}
      className={cn(
        "flex w-full cursor-pointer gap-2 rounded-lg px-2 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.selected && "bg-accent",
      )}
    >
      <span
        role={unread ? "img" : undefined}
        aria-label={unread ? gt`Unread` : undefined}
        className={cn("mt-1.5 size-2 shrink-0 rounded-full", unread && "bg-primary")}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-baseline gap-2">
          <span
            dir="auto"
            className={cn("min-w-0 flex-1 truncate text-sm", unread && "font-semibold")}
          >
            {conversation.people.length === 0 ? (
              <T context="who wrote an email: the person reading this">You</T>
            ) : (
              conversation.people.map(emailPersonName).join(", ")
            )}
            {conversation.messageCount > 1 ? (
              <span className="font-normal text-muted-foreground">
                {" "}
                {conversation.messageCount}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            <RelativeTime timestamp={conversation.at} />
          </span>
        </span>
        <span className="flex items-center gap-1.5">
          <span
            dir="auto"
            className={cn("min-w-0 flex-1 truncate text-sm", unread && "font-medium")}
          >
            {conversation.subject === "" ? <T>No subject</T> : conversation.subject}
          </span>
          {conversation.hasAttachments ? (
            <PaperclipIcon
              role="img"
              aria-label={gt`Has attached files`}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
        </span>
        <span dir="auto" className="truncate text-xs text-muted-foreground">
          {conversation.snippet}
        </span>
      </span>
    </button>
  );
}
