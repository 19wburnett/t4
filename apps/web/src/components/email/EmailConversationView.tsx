import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EmailChange, EmailConversation, EmailConversationId } from "@t3tools/contracts/email";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  InboxIcon,
  MailIcon,
  Trash2Icon,
} from "lucide-react";
import type { ReactNode } from "react";

import { ensureLocalApi } from "~/localApi";
import { type EmailAccount, emailEnvironment } from "~/state/email";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { EmailMessageCard } from "./EmailMessageCard";
import { EmailReply } from "./EmailReply";
import { EmailWorkActions } from "./EmailWorkActions";

/** `at` is when the newest message of the conversation came. */
type OnEmailChange = (id: EmailConversationId, at: string, change: EmailChange) => void;

/** One conversation, with everything the owner can do to it. */
export function EmailConversationView(props: {
  readonly account: EmailAccount;
  readonly conversationId: EmailConversationId;
  readonly onBack: () => void;
  readonly onChange: OnEmailChange;
}) {
  const { account, conversationId } = props;
  const messages = useMessages();
  const conversationAtom = emailEnvironment.conversation({
    environmentId: account.environmentId,
    input: { connectorId: account.connectorId, conversationId },
  });
  const result = useAtomValue(conversationAtom);
  const refresh = useAtomRefresh(conversationAtom);
  const conversation = AsyncResult.getOrElse(result, () => null);
  if (conversation === null) {
    if (!AsyncResult.isFailure(result) || result.waiting) {
      return (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      );
    }
    const failure = Option.getOrNull(AsyncResult.error(result));
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>
            <T>Could not load this email</T>
          </EmptyTitle>
          <EmptyDescription>{thrownErrorMessage(failure, messages)}</EmptyDescription>
        </EmptyHeader>
        <span className="flex gap-2">
          <Button size="sm" variant="outline" onClick={props.onBack}>
            <T context="button, goes back to the list of emails">Back</T>
          </Button>
          <Button size="sm" onClick={refresh}>
            <T>Try again</T>
          </Button>
        </span>
      </Empty>
    );
  }
  return <LoadedConversation {...props} conversation={conversation} />;
}

function LoadedConversation(props: {
  readonly account: EmailAccount;
  readonly conversation: EmailConversation;
  readonly onBack: () => void;
  readonly onChange: OnEmailChange;
}) {
  const { account, conversation, onChange } = props;
  const gt = useGT();
  const newest = conversation.messages.length - 1;
  const change = (next: EmailChange) =>
    onChange(conversation.id, conversation.messages[newest]?.at ?? "", next);
  return (
    <>
      <header className="flex flex-col gap-3 border-b border-border/60 px-4 py-3">
        <div className="flex items-start gap-1">
          <span className="-ms-2 lg:hidden">
            <Button size="icon-sm" variant="ghost" aria-label={gt`Back`} onClick={props.onBack}>
              <ArrowLeftIcon />
            </Button>
          </span>
          <h2 dir="auto" className="min-w-0 flex-1 py-1 text-base font-semibold wrap-anywhere">
            {conversation.subject === "" ? <T>No subject</T> : conversation.subject}
          </h2>
          {conversation.inTrash ? (
            <IconAction
              label={gt`Take out of the trash`}
              icon={<InboxIcon />}
              onClick={() => change("untrash")}
            />
          ) : conversation.inInbox ? (
            <IconAction
              label={gt({ context: "verb, takes an email out of the inbox" })`Archive`}
              icon={<ArchiveIcon />}
              onClick={() => change("archive")}
            />
          ) : (
            <IconAction
              label={gt`Move to inbox`}
              icon={<InboxIcon />}
              onClick={() => change("unarchive")}
            />
          )}
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label={gt`More actions`} />}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => change("unread")}>
                <MailIcon />
                <T>Mark as unread</T>
              </MenuItem>
              <MenuItem onClick={() => void ensureLocalApi().shell.openExternal(conversation.url)}>
                <ExternalLinkIcon />
                <T>Open in Gmail</T>
              </MenuItem>
              {conversation.inTrash ? null : (
                <MenuItem variant="destructive" onClick={() => change("trash")}>
                  <Trash2Icon />
                  <T>Move to trash</T>
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        </div>
        <EmailWorkActions account={account} conversation={conversation} />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-4">
        {conversation.messages.map((message, index) => (
          <EmailMessageCard
            key={message.id}
            account={account}
            message={message}
            startsOpen={index === newest || message.unread}
            isFirst={index === 0}
          />
        ))}
        <div className="pt-1">
          <EmailReply key={conversation.id} account={account} conversation={conversation} />
        </div>
      </div>
    </>
  );
}

function IconAction(props: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button size="icon-sm" variant="ghost" aria-label={props.label} onClick={props.onClick} />
      }
      label={props.label}
    >
      {props.icon}
    </SharedTooltipTrigger>
  );
}
